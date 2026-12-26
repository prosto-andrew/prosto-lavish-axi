import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import WebSocket from "ws";

import { BUILD_ID } from "../src/build-id.js";
import { fetchHealth, run, stopCommand, VERSION } from "../src/cli.js";
import { serve } from "../src/server.js";

const SERVER_ENTRY = fileURLToPath(new URL("../bin/lavish-axi-server.js", import.meta.url));

// 192.0.2.0/24 is TEST-NET-1: routable nowhere and assigned to no interface, so binding it fails
// with EADDRNOTAVAIL exactly the way a pinned Tailscale address does once Tailscale goes down.
const UNBINDABLE_HOST = "192.0.2.1";

async function withTempDir(run) {
  const dir = await mkdtemp(path.join(tmpdir(), "lavish-bind-durability-"));
  try {
    return await run(dir);
  } finally {
    // The spawned server runs with the state dir as its cwd, and Windows refuses to remove a
    // directory that a still-exiting process is in.
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

// LAVISH-HARDENED: `run()` in this process spawns a real detached server into the test's state dir.
// A server that reaches `ensureStateDir` after the dir is removed creates it again and leaves it
// behind, empty. Watch what the CLI spawns (named imports of a builtin follow its exports after
// syncBuiltinESMExports) and stop each server before the dir goes.
async function withCliTempDir(t, body) {
  const spawnSpy = t.mock.method(childProcess, "spawn");
  syncBuiltinESMExports();
  try {
    return await withTempDir(async (dir) => {
      try {
        return await body(dir);
      } finally {
        const servers = spawnSpy.mock.calls
          .map((call) => call.result)
          .filter((child) => child?.spawnargs.includes("server"));
        await Promise.all(
          servers.map(async (child) => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const exited = once(child, "exit");
            // The CLI unrefs its detached server; without this the wait would not hold the event loop.
            child.ref();
            child.kill();
            await exited;
          }),
        );
      }
    });
  } finally {
    spawnSpy.mock.restore();
    syncBuiltinESMExports();
  }
}

async function writeArtifact(dir) {
  const artifact = path.join(dir, "artifact.html");
  await writeFile(artifact, "<!doctype html><html><body>review</body></html>");
  return artifact;
}

async function withEnv(overrides, fn) {
  const previous = {};
  for (const key of Object.keys(overrides)) previous[key] = process.env[key];
  const previousExitCode = process.exitCode;
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await fn();
  } finally {
    process.exitCode = previousExitCode;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// Rejects on a listen error. A bare `server.listen(options, callback)` turns that error into an
// uncaughtException and never settles, so the test never reaches the finally that closes what it
// opened earlier, and the leaked server keeps the whole file from exiting.
function listen(server, options) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, () => {
      server.off("error", reject);
      resolve(undefined);
    });
  });
}

// Closes a server serve() was expected to refuse, so a regression that starts it fails the test
// instead of leaving a listener with no idle timeout holding the file open.
async function assertServeRejects(options, validate) {
  /** @type {Awaited<ReturnType<typeof serve>> | undefined} */
  let started;
  try {
    await assert.rejects(async () => {
      started = await serve(options);
    }, validate);
  } finally {
    await started?.close();
  }
}

// Hosts without IPv6 (some containers and CI sandboxes) cannot bind ::1: the kernel answers
// EAFNOSUPPORT, or EADDRNOTAVAIL when IPv6 is enabled but loopback carries no ::1. Only those two
// codes mean "absent"; any other error fails the file rather than silently skipping coverage.
async function canBindIpv6Loopback() {
  const server = createServer();
  try {
    await listen(server, { host: "::1", port: 0 });
  } catch (error) {
    if (error.code === "EAFNOSUPPORT" || error.code === "EADDRNOTAVAIL") return false;
    throw error;
  }
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  return true;
}

// Cases that need a listener on ::1 skip where IPv6 loopback is missing and run everywhere else.
const ipv6LoopbackOnly = {
  skip: (await canBindIpv6Loopback()) ? false : "IPv6 loopback (::1) cannot be bound on this host",
};

function healthServer(body) {
  return createHttpServer((req, res) => {
    if (req.url?.startsWith("/health")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404);
    res.end();
  });
}

test("a degraded bind stays quiet while the requested address is still unavailable", async () => {
  await withTempDir(async (dir) => {
    const server = await serve({
      port: 0,
      stateFile: path.join(dir, "state.json"),
      version: "9.9.9-test",
      env: { LAVISH_AXI_HOST: UNBINDABLE_HOST },
      log: () => {},
      idleTimeoutMs: null,
    });
    try {
      assert.deepEqual(server.hosts, ["127.0.0.1"]);
      const health = await fetch(`http://127.0.0.1:${server.port}/health?reconcile_network=1`).then((response) =>
        response.json(),
      );
      assert.equal(health.ok, true);
      assert.equal(health.network_stale, undefined);
    } finally {
      await server.close();
    }
  });
});

// LAVISH-HARDENED: on Windows a case that ends with the fake still on the port costs ~6 s (the 2 s
// wait, the PowerShell listener lookup, the 3 s loop), and here the third case takes that path too
// (#416 is not taken): 16.6-19.2 s in full runs left 20 s no margin on a busy machine.
test("a stale control-channel server is replaced only once per CLI invocation", { timeout: 40_000 }, async (t) => {
  await withCliTempDir(t, async (dir) => {
    const artifact = await writeArtifact(dir);

    async function countShutdowns(healthBody) {
      let shutdowns = 0;
      const fake = createHttpServer((req, res) => {
        if (req.url?.startsWith("/health")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(healthBody));
          return;
        }
        if (req.method === "POST" && req.url === "/shutdown") {
          shutdowns += 1;
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await listen(fake, { host: "127.0.0.1", port: 0 });
      const port = /** @type {{ port: number }} */ (fake.address()).port;
      try {
        await withEnv(
          {
            LAVISH_AXI_PORT: String(port),
            LAVISH_AXI_HOST: "127.0.0.1",
            LAVISH_AXI_STATE_DIR: dir,
            LAVISH_AXI_NO_OPEN: "1",
            LAVISH_AXI_TELEMETRY: "0",
            // The real server this spawns can take the port once the fake closes; let it idle out
            // instead of outliving the test.
            LAVISH_AXI_IDLE_TIMEOUT_MS: "1000",
          },
          async () => {
            try {
              await run(["open", artifact, "--no-open"]);
            } catch {
              // The fake control channel has no session route; axi-sdk may print that 404
              // without throwing. The assertion below is the replacement-count contract.
            }
          },
        );
      } finally {
        await new Promise((resolve) => fake.close(() => resolve(undefined)));
      }
      return shutdowns;
    }

    // LAVISH-HARDENED: the one network restart is for a server of this very build.
    assert.equal(
      await countShutdowns({
        ok: true,
        app: "lavish-axi",
        version: VERSION,
        hardened_build: BUILD_ID,
        network_stale: true,
      }),
      1,
    );
    assert.equal(await countShutdowns({ ok: true, app: "lavish-axi", version: "0.0.1", network_stale: true }), 2);
    // LAVISH-HARDENED: #416 is not taken, so a newer stale server is replaced for its version too.
    assert.equal(await countShutdowns({ ok: true, app: "lavish-axi", version: "999.0.0", network_stale: true }), 2);
  });
});

// LAVISH-HARDENED: the network restart keeps only a server of this very build. A stale server of this
// version but another build is replaced like any other build and is never adopted, even once the
// network restart is spent. This fake never frees the port, so the CLI ends with an error after two
// shutdown requests instead of handing it the session. In this process the CLI's own PID is excluded
// from the PID fallback, so nothing is signalled.
test(
  "a stale server of this version but another build is not adopted after the network restart",
  { timeout: 20_000 },
  async (t) => {
    await withCliTempDir(t, async (dir) => {
      const artifact = await writeArtifact(dir);
      const requests = [];
      const reasons = [];
      const fake = createHttpServer((req, res) => {
        requests.push(`${req.method} ${req.url?.split("?")[0]}`);
        if (req.url?.startsWith("/health")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              app: "lavish-axi",
              version: VERSION,
              hardened_build: "an-older-build",
              network_stale: true,
            }),
          );
          return;
        }
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
          const shutdown = req.method === "POST" && req.url === "/shutdown";
          if (shutdown) reasons.push(raw ? JSON.parse(raw).reason : undefined);
          res.writeHead(shutdown ? 200 : 404, { "content-type": "application/json" });
          res.end("{}");
        });
      });
      await listen(fake, { host: "127.0.0.1", port: 0 });
      const port = /** @type {{ port: number }} */ (fake.address()).port;
      try {
        await withEnv(
          {
            LAVISH_AXI_PORT: String(port),
            LAVISH_AXI_HOST: "127.0.0.1",
            LAVISH_AXI_STATE_DIR: dir,
            LAVISH_AXI_NO_OPEN: "1",
            LAVISH_AXI_TELEMETRY: "0",
            LAVISH_AXI_IDLE_TIMEOUT_MS: "1000",
          },
          async () => {
            try {
              await run(["open", artifact, "--no-open"]);
            } catch {
              // The CLI cannot free the port, so it ends with an error; the requests are the contract.
            }
          },
        );
      } finally {
        await new Promise((resolve) => fake.close(() => resolve(undefined)));
      }
      // Both requests replace another build; a network-only restart would name no reason.
      assert.deepEqual(reasons, ["local-build", "local-build"], requests.join(", "));
      assert.ok(!requests.includes("POST /api/sessions"), "the stale server of another build was handed the session");
    });
  },
);

// LAVISH-HARDENED: after its one race restart the CLI names the server that kept the port - a Lavish
// server of another version or build, most likely another CLI's own start at the same moment -
// instead of saying its own server did not start. The CLI's spawn is replaced here: each server it
// starts is another build's fake taking the port first, which is how losing that race looks. The
// fake either keeps the port after /shutdown, or gives it up and is back at the next start. A server
// of this very build that keeps the port (a network restart it did not take) is not another build,
// so that case keeps the general error.
test(
  "a port that another Lavish build keeps after the race restart is named in the error",
  { timeout: 30_000 },
  async (t) => {
    const realSpawn = childProcess.spawn;
    const otherBuild = { ok: true, app: "lavish-axi", version: VERSION, hardened_build: "another-build" };
    const thisBuildStale = {
      ok: true,
      app: "lavish-axi",
      version: VERSION,
      hardened_build: BUILD_ID,
      network_stale: true,
    };
    for (const { givesUp, started } of [
      { givesUp: false, started: otherBuild },
      { givesUp: true, started: otherBuild },
      { givesUp: false, started: thisBuildStale },
    ]) {
      await withTempDir(async (dir) => {
        const artifact = await writeArtifact(dir);
        const fakes = [];
        const requests = [];
        let port = 0;
        async function listenFake(freesPort, health) {
          const fake = createHttpServer((req, res) => {
            const pathname = req.url?.split("?")[0];
            requests.push(`${req.method} ${pathname}`);
            if (pathname === "/health") {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify(health));
              return;
            }
            req.resume();
            req.on("end", () => {
              const shutdown = req.method === "POST" && pathname === "/shutdown";
              res.writeHead(shutdown ? 200 : 404, { "content-type": "application/json" });
              res.end("{}");
              if (shutdown && freesPort) {
                fake.close();
                fake.closeAllConnections();
              }
            });
          });
          await listen(fake, { host: "127.0.0.1", port });
          port = /** @type {{ port: number }} */ (fake.address()).port;
          fakes.push(fake);
        }
        // The server the CLI finds first steps aside, so the first replacement succeeds.
        await listenFake(true, otherBuild);
        let starts = 0;
        const spawnSpy = t.mock.method(childProcess, "spawn", (command, args, options) => {
          if (!args?.includes("server")) return realSpawn(command, args, options);
          starts += 1;
          void listenFake(givesUp, started);
          return { unref() {} };
        });
        syncBuiltinESMExports();
        let output = "";
        const write = process.stdout.write;
        try {
          process.stdout.write = (chunk) => {
            output += String(chunk);
            return true;
          };
          await withEnv(
            {
              LAVISH_AXI_PORT: String(port),
              LAVISH_AXI_HOST: "127.0.0.1",
              LAVISH_AXI_STATE_DIR: dir,
              LAVISH_AXI_NO_OPEN: "1",
              LAVISH_AXI_TELEMETRY: "0",
            },
            () => run(["open", artifact, "--no-open"]),
          );
        } finally {
          process.stdout.write = write;
          spawnSpy.mock.restore();
          syncBuiltinESMExports();
          for (const fake of fakes) {
            fake.closeAllConnections();
            await new Promise((resolve) => fake.close(() => resolve(undefined)));
          }
        }
        const label = `${started === otherBuild ? "another build" : "this build"} ${givesUp ? "gives the port up" : "keeps the port"}`;
        assert.equal(starts, givesUp ? 2 : 1, label);
        assert.ok(!requests.includes("POST /api/sessions"), label);
        assert.match(output, /code: SERVER_ERROR/, label);
        if (started !== otherBuild) {
          assert.match(output, /error: Lavish Editor server did not start/, `${label}: ${output}`);
          return;
        }
        assert.match(
          output,
          new RegExp(`error: "?Port ${port} is held by another Lavish server \\(version [^,]+, another build\\)`),
          `${label}: ${output}`,
        );
        assert.doesNotMatch(output, /did not start/, label);
      });
    }
  },
);

test("an occupied loopback control address prevents binding another listener", ipv6LoopbackOnly, async () => {
  await withTempDir(async (dir) => {
    // Drops each connection: startup probes an occupied loopback port for a Lavish owner, and a
    // connection nobody reads would hold this server's close() open.
    const squatter = createServer((socket) => socket.destroy());
    await listen(squatter, { port: 0, host: "127.0.0.1" });
    const occupiedPort = /** @type {{ port: number }} */ (squatter.address()).port;
    try {
      await assertServeRejects(
        {
          port: occupiedPort,
          stateFile: path.join(dir, "state.json"),
          version: "9.9.9-test",
          env: {},
          hosts: ["127.0.0.1", "::1"],
          log: () => {},
          idleTimeoutMs: null,
        },
        (error) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /Loopback .* already in use/);
          return true;
        },
      );
      // The refused startup must not have left ::1 bound behind it.
      const probe = createServer();
      await listen(probe, { port: occupiedPort, host: "::1" });
      await new Promise((resolve) => probe.close(() => resolve(undefined)));
    } finally {
      await new Promise((resolve) => squatter.close(() => resolve(undefined)));
    }
  });
});

test(
  "an occupied requested address does not report network_stale after loopback fallback",
  ipv6LoopbackOnly,
  async () => {
    await withTempDir(async (dir) => {
      const occupiedHost = "::1";
      // Drops each connection: startup probes an occupied loopback port for a Lavish owner, and a
      // connection nobody reads would hold this server's close() open.
      const squatter = createServer((socket) => socket.destroy());
      await listen(squatter, { port: 0, host: occupiedHost });
      const occupiedPort = /** @type {{ port: number }} */ (squatter.address()).port;
      try {
        const server = await serve({
          port: occupiedPort,
          stateFile: path.join(dir, "state.json"),
          version: "9.9.9-test",
          env: { LAVISH_AXI_HOST: occupiedHost },
          log: () => {},
          idleTimeoutMs: null,
        });
        try {
          assert.deepEqual(server.hosts, ["127.0.0.1"]);
          assert.equal(server.port, occupiedPort);
          const health = await fetch(`http://127.0.0.1:${server.port}/health?reconcile_network=1`).then((response) =>
            response.json(),
          );
          assert.equal(health.ok, true);
          assert.equal(health.network_stale, undefined);
        } finally {
          await server.close();
        }
      } finally {
        await new Promise((resolve) => squatter.close(() => resolve(undefined)));
      }
    });
  },
);

test("a sole unbindable host falls back to loopback instead of leaving no listener", async () => {
  await withTempDir(async (dir) => {
    const artifact = await writeArtifact(dir);
    const logs = [];
    // Before the fix this rejected: the "has anything bound yet" guard ran before the retry and
    // before any fallback, so a single pinned host that could not bind exited with no listener at
    // all and the CLI reported "Lavish Editor server did not start".
    const server = await serve({
      port: 0,
      stateFile: path.join(dir, "state.json"),
      version: "9.9.9-test",
      env: {},
      hosts: [UNBINDABLE_HOST],
      log: (line) => logs.push(line),
      idleTimeoutMs: null,
    });
    try {
      assert.deepEqual(server.hosts, ["127.0.0.1"]);

      const health = await fetch(`http://127.0.0.1:${server.port}/health`).then((response) => response.json());
      assert.equal(health.ok, true);
      assert.ok(
        logs.some((line) => line.includes(UNBINDABLE_HOST) && line.includes("fell back to loopback")),
        `expected a loopback-fallback warning, got ${JSON.stringify(logs)}`,
      );

      // A session URL has to name somewhere that is actually listening, so the fallback moves the
      // link host too - otherwise every URL points at the address that just failed to bind.
      const opened = await fetch(`http://127.0.0.1:${server.port}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file: artifact }),
      }).then((response) => response.json());
      assert.match(opened.url, new RegExp(`^http://127\\.0\\.0\\.1:${server.port}/session/`));
      assert.match(opened.network_warning, /fell back to loopback/);
    } finally {
      await server.close();
    }
  });
});

test("a bind that cannot succeed anywhere still fails loudly and names the cause", async () => {
  await withTempDir(async (dir) => {
    // Occupy loopback so even the fallback has nowhere to go: the retry must terminate and the
    // failure must still surface, rather than the loop spinning or swallowing the reason.
    // Drops each connection: startup probes an occupied loopback port for a Lavish owner, and a
    // connection nobody reads would hold this server's close() open.
    const squatter = createServer((socket) => socket.destroy());
    await listen(squatter, { port: 0, host: "127.0.0.1" });
    const occupiedPort = /** @type {{ port: number }} */ (squatter.address()).port;
    try {
      await assertServeRejects(
        {
          port: occupiedPort,
          stateFile: path.join(dir, "state.json"),
          version: "9.9.9-test",
          env: {},
          hosts: ["127.0.0.1"],
          log: () => {},
          idleTimeoutMs: null,
        },
        (error) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /Loopback .* already in use/);
          // The cause has to survive so a caller can diagnose the occupied port.
          assert.ok(error.cause instanceof Error && "code" in error.cause);
          assert.equal(error.cause.code, "EADDRINUSE");
          return true;
        },
      );
    } finally {
      await new Promise((resolve) => squatter.close(() => resolve(undefined)));
    }
  });
});

// A bounded timeout, because the pre-fix behaviour is not a wrong value but an absent event:
// the mute socket simply stays open forever, so without this a regression hangs the suite.
test(
  "an unresponsive live-event client is reaped so the server stops counting a reviewer who is gone",
  { timeout: 5000 },
  async () => {
    await withTempDir(async (dir) => {
      const artifact = await writeArtifact(dir);
      const server = await serve({
        port: 0,
        stateFile: path.join(dir, "state.json"),
        version: "9.9.9-test",
        env: {},
        hosts: ["127.0.0.1"],
        log: () => {},
        idleTimeoutMs: null,
        liveEventHeartbeatMs: 60,
      });
      const base = `http://127.0.0.1:${server.port}`;
      try {
        const opened = await fetch(`${base}/api/sessions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ file: artifact }),
        }).then((response) => response.json());

        // A slept laptop or a dropped tailnet path leaves a socket that answers nothing and never
        // emits `close`. `autoPong: false` reproduces exactly that: the connection is open at the
        // TCP level and silent at the application level.
        const mute = new WebSocket(`${base.replace(/^http/, "ws")}/events/${opened.key}`, {
          origin: base,
          autoPong: false,
        });
        await once(mute, "open");
        await once(mute, "close");
        assert.equal(mute.readyState, WebSocket.CLOSED);
      } finally {
        await server.close();
      }
    });
  },
);

test("a live-event client that answers its pings is left connected", async () => {
  await withTempDir(async (dir) => {
    const artifact = await writeArtifact(dir);
    const server = await serve({
      port: 0,
      stateFile: path.join(dir, "state.json"),
      version: "9.9.9-test",
      env: {},
      hosts: ["127.0.0.1"],
      log: () => {},
      idleTimeoutMs: null,
      liveEventHeartbeatMs: 40,
    });
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const opened = await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file: artifact }),
      }).then((response) => response.json());

      const healthy = new WebSocket(`${base.replace(/^http/, "ws")}/events/${opened.key}`, { origin: base });
      await once(healthy, "open");
      let closed = false;
      healthy.once("close", () => {
        closed = true;
      });
      // Several heartbeat rounds: a reviewer sitting quietly on a board must never be reaped as
      // absent, which is the failure mode a liveness check most easily introduces.
      await new Promise((resolve) => setTimeout(resolve, 260));
      assert.equal(closed, false);
      assert.equal(healthy.readyState, WebSocket.OPEN);
      healthy.close();
    } finally {
      await server.close();
    }
  });
});

test("a module-load failure after the stdio writer is installed is timestamped", async () => {
  await withTempDir(async (dir) => {
    const thrower = path.join(dir, "throw.mjs");
    await writeFile(thrower, "throw new Error('cli-load-failed');\n");
    const boot = path.join(dir, "boot.mjs");
    const serverLog = pathToFileURL(fileURLToPath(new URL("../src/server-log.js", import.meta.url))).href;
    await writeFile(
      boot,
      `import { installServerStdioTimestamps } from ${JSON.stringify(serverLog)};
installServerStdioTimestamps();
try {
  await import(${JSON.stringify(pathToFileURL(thrower).href)});
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
`,
    );
    const logFile = path.join(dir, "out.log");
    const fd = openSync(logFile, "a");
    try {
      const child = spawn(process.execPath, [boot], { stdio: ["ignore", fd, fd] });
      await once(child, "exit");
    } finally {
      closeSync(fd);
    }
    const log = await readFile(logFile, "utf8");
    assert.match(log, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /m);
    assert.match(log, /cli-load-failed/);
  });
});

test("a clean detached-server shutdown exits 0 with no error or bare timestamp in server.log", async () => {
  await withTempDir(async (dir) => {
    const holder = createServer();
    await listen(holder, { port: 0, host: "127.0.0.1" });
    const port = /** @type {{ port: number }} */ (holder.address()).port;
    await new Promise((resolve) => holder.close(() => resolve(undefined)));
    const logFile = path.join(dir, "server.log");
    const fd = openSync(logFile, "a");
    const child = spawn(process.execPath, [SERVER_ENTRY, "server", "--port", String(port)], {
      env: {
        ...process.env,
        LAVISH_AXI_STATE_DIR: dir,
        LAVISH_AXI_HOST: "127.0.0.1",
        LAVISH_AXI_NO_OPEN: "1",
        LAVISH_AXI_TELEMETRY: "0",
        LAVISH_AXI_IDLE_TIMEOUT_MS: "off",
      },
      stdio: ["ignore", fd, fd],
    });
    try {
      const deadline = Date.now() + 5000;
      let ready = false;
      while (Date.now() < deadline) {
        // The node:http probe, not fetch (src/socket-tos-guard.js): this server may still be binding.
        const health = await fetchHealth(`http://127.0.0.1:${port}`);
        if (health?.ok) {
          ready = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(ready, true);
      await fetch(`http://127.0.0.1:${port}/shutdown`, { method: "POST" });
      const [code] = await once(child, "exit");
      assert.equal(code, 0);
    } finally {
      child.kill();
      closeSync(fd);
    }
    const log = await readFile(logFile, "utf8");
    assert.doesNotMatch(log, /TypeError/);
    assert.doesNotMatch(log, /run is not a function/);
    assert.doesNotMatch(log, /\bError:/);
    assert.match(
      log,
      /Z \[lavish\] shutting down: shutdown-request[^\n]*\n$/,
      "the shutdown cause ends the log as its own newline-terminated line",
    );
    // The CLI framework prints the server command's empty result as a lone newline on exit. A
    // stamped empty line dates nothing and reads as a truncated entry.
    assert.doesNotMatch(log, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z [ \t]*$/m, "no line is only a timestamp");
  });
});

test("a detached server crash writes a timestamped line to server.log", async () => {
  await withTempDir(async (dir) => {
    // Drops each connection: startup probes an occupied loopback port for a Lavish owner, and a
    // connection nobody reads would hold this server's close() open.
    const squatter = createServer((socket) => socket.destroy());
    await listen(squatter, { port: 0, host: "127.0.0.1" });
    const occupiedPort = /** @type {{ port: number }} */ (squatter.address()).port;
    const logFile = path.join(dir, "server.log");
    const fd = openSync(logFile, "a");
    try {
      const child = spawn(process.execPath, [SERVER_ENTRY, "server", "--port", String(occupiedPort)], {
        env: {
          ...process.env,
          LAVISH_AXI_STATE_DIR: dir,
          LAVISH_AXI_HOST: "127.0.0.1",
          LAVISH_AXI_NO_OPEN: "1",
          LAVISH_AXI_TELEMETRY: "0",
        },
        stdio: ["ignore", fd, fd],
      });
      await once(child, "exit");
    } finally {
      closeSync(fd);
      await new Promise((resolve) => squatter.close(() => resolve(undefined)));
    }
    const log = await readFile(logFile, "utf8");
    assert.match(log, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /m);
  });
});

test(
  "a post-listen HTTP error is logged while the server remains controllably alive",
  { timeout: 10_000 },
  async () => {
    await withTempDir(async (dir) => {
      const preload = path.join(dir, "post-listen-error.mjs");
      await writeFile(
        preload,
        `import net from "node:net";
const originalEmit = net.Server.prototype.emit;
net.Server.prototype.emit = function (event, ...args) {
  if (event === "listening" && !this.__lavishPostListenRepro) {
    this.__lavishPostListenRepro = true;
    setImmediate(() => this.emit("error", new Error("post-listen-repro")));
  }
  return originalEmit.call(this, event, ...args);
};
`,
      );
      const holder = createServer();
      await listen(holder, { port: 0, host: "127.0.0.1" });
      const port = /** @type {{ port: number }} */ (holder.address()).port;
      await new Promise((resolve) => holder.close(() => resolve(undefined)));
      const logFile = path.join(dir, "server.log");
      const fd = openSync(logFile, "a");
      const child = spawn(process.execPath, [SERVER_ENTRY, "server", "--port", String(port)], {
        env: {
          ...process.env,
          NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
          LAVISH_AXI_STATE_DIR: dir,
          LAVISH_AXI_HOST: "127.0.0.1",
          LAVISH_AXI_NO_OPEN: "1",
          LAVISH_AXI_TELEMETRY: "0",
          LAVISH_AXI_IDLE_TIMEOUT_MS: "off",
        },
        stdio: ["ignore", fd, fd],
      });
      try {
        let ready = false;
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          // The node:http probe, not fetch (src/socket-tos-guard.js): this server may still be binding.
          const health = await fetchHealth(`http://127.0.0.1:${port}`);
          if (health?.ok) {
            ready = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(ready, true, "post-listen error must not take down the server");
        await fetch(`http://127.0.0.1:${port}/shutdown`, { method: "POST" });
        const [code] = await once(child, "exit");
        assert.equal(code, 0);
      } finally {
        child.kill();
        closeSync(fd);
      }
      const log = await readFile(logFile, "utf8");
      assert.match(
        log,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[lavish\] HTTP server error: post-listen-repro$/m,
      );
    });
  },
);

test("an uncaught server exception is timestamped before deterministic exit", { timeout: 10_000 }, async () => {
  await withTempDir(async (dir) => {
    const preload = path.join(dir, "uncaught-error.mjs");
    await writeFile(preload, `setTimeout(() => { throw new Error("uncaught-repro"); }, 200);\n`);
    const logFile = path.join(dir, "server.log");
    const fd = openSync(logFile, "a");
    const child = spawn(process.execPath, [SERVER_ENTRY, "server", "--port", "0"], {
      env: {
        ...process.env,
        NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
        LAVISH_AXI_STATE_DIR: dir,
        LAVISH_AXI_HOST: "127.0.0.1",
        LAVISH_AXI_NO_OPEN: "1",
        LAVISH_AXI_TELEMETRY: "0",
        LAVISH_AXI_IDLE_TIMEOUT_MS: "off",
      },
      stdio: ["ignore", fd, fd],
    });
    try {
      const [code] = await once(child, "exit");
      assert.equal(code, 1);
    } finally {
      child.kill();
      closeSync(fd);
    }
    const log = await readFile(logFile, "utf8");
    assert.match(
      log,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[lavish\] uncaught exception: Error: uncaught-repro$/m,
    );
  });
});

test("a shutdown records why it happened", async () => {
  await withTempDir(async (dir) => {
    const logs = [];
    const server = await serve({
      port: 0,
      stateFile: path.join(dir, "state.json"),
      version: "9.9.9-test",
      env: {},
      hosts: ["127.0.0.1"],
      log: (line) => logs.push(line),
      idleTimeoutMs: null,
    });
    await server.close();
    // server.log previously recorded an exit with no explanation at all, which is what made
    // "was it the idle timeout, a version replacement, or a crash?" unanswerable after the fact.
    assert.ok(
      logs.some((line) => line.includes("shutting down") && line.includes("close() called")),
      `expected a shutdown cause in the log, got ${JSON.stringify(logs)}`,
    );
  });
});

test("the control channel finds a fallen-back server on loopback", async () => {
  await withTempDir(async (dir) => {
    const server = await serve({
      port: 0,
      stateFile: path.join(dir, "state.json"),
      version: "9.9.9-test",
      env: { LAVISH_AXI_HOST: UNBINDABLE_HOST },
      log: () => {},
      idleTimeoutMs: null,
    });
    try {
      assert.deepEqual(server.hosts, ["127.0.0.1"]);
      const output = await withEnv(
        {
          LAVISH_AXI_PORT: String(server.port),
          LAVISH_AXI_HOST: UNBINDABLE_HOST,
          LAVISH_AXI_STATE_DIR: dir,
        },
        () => stopCommand([]),
      );
      assert.equal(output.server.status, "stopped");
    } finally {
      await server.close().catch(() => {});
    }
  });
});

test(
  "discovery prefers Lavish on loopback over a hanging or foreign requested address",
  { ...ipv6LoopbackOnly, timeout: 10_000 },
  async () => {
    await withTempDir(async (dir) => {
      const lavish = await serve({
        port: 0,
        stateFile: path.join(dir, "state.json"),
        version: "9.9.9-test",
        env: { LAVISH_AXI_HOST: "127.0.0.1" },
        hosts: ["127.0.0.1"],
        log: () => {},
        idleTimeoutMs: null,
      });
      const port = lavish.port;
      const hanging = createHttpServer(() => {});
      try {
        await listen(hanging, { host: "::1", port });
        const started = Date.now();
        const output = await withEnv(
          {
            LAVISH_AXI_PORT: String(port),
            LAVISH_AXI_HOST: "::1",
            LAVISH_AXI_STATE_DIR: dir,
          },
          () => stopCommand([]),
        );
        assert.equal(output.server.status, "stopped");
        assert.ok(Date.now() - started < 1500, `discovery stalled for ${Date.now() - started}ms`);
      } finally {
        await new Promise((resolve) => hanging.close(() => resolve(undefined)));
        await lavish.close().catch(() => {});
      }
    });

    await withTempDir(async (dir) => {
      const lavish = await serve({
        port: 0,
        stateFile: path.join(dir, "state.json"),
        version: "9.9.9-test",
        env: { LAVISH_AXI_HOST: "127.0.0.1" },
        hosts: ["127.0.0.1"],
        log: () => {},
        idleTimeoutMs: null,
      });
      const port = lavish.port;
      const foreign = healthServer({ ok: true, app: "other", version: "0.0.0" });
      try {
        await listen(foreign, { host: "::1", port });
        const output = await withEnv(
          {
            LAVISH_AXI_PORT: String(port),
            LAVISH_AXI_HOST: "::1",
            LAVISH_AXI_STATE_DIR: dir,
          },
          () => stopCommand([]),
        );
        assert.equal(output.server.status, "stopped");
      } finally {
        await new Promise((resolve) => foreign.close(() => resolve(undefined)));
        await lavish.close().catch(() => {});
      }
    });

    const foreignOnly = healthServer({ ok: true, app: "other", version: "0.0.0" });
    try {
      await listen(foreignOnly, { host: "::1", port: 0 });
      const foreignPort = /** @type {{ port: number }} */ (foreignOnly.address()).port;
      const output = await withEnv(
        {
          LAVISH_AXI_PORT: String(foreignPort),
          LAVISH_AXI_HOST: "::1",
        },
        () => stopCommand([]),
      );
      // LAVISH-HARDENED: upstream dialed the configured LAVISH_AXI_HOST and reported this foreign
      // server as not-lavish. This build ignores LAVISH_AXI_HOST and dials loopback only.
      assert.equal(output.server.status, "not-running");
    } finally {
      await new Promise((resolve) => foreignOnly.close(() => resolve(undefined)));
    }
  },
);

test("discovery reports not-running when nothing answers on loopback", { timeout: 10_000 }, async () => {
  const none = await withEnv(
    {
      LAVISH_AXI_PORT: "1",
      LAVISH_AXI_HOST: UNBINDABLE_HOST,
    },
    () => stopCommand([]),
  );
  assert.equal(none.server.status, "not-running");
});
