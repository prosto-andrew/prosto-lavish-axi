// LAVISH-FORK: upstream prints the artifact path unquoted in every command it tells the agent to run,
// so a pasted command fails for any Windows path in Git Bash and for a path with a space everywhere.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AxiError } from "axi-sdk-js";

import {
  createHomeOutput,
  createOpenOutput,
  createPollOutput,
  createUserEndedOpenOutput,
  getCommandHelp,
  pollInterruptedText,
  pollWaitBannerText,
  resolveAgentReply,
} from "../src/cli.js";
import { shellPath } from "../src/shell-path.js";

const SPACED = "D:\\Skills setup\\report.html";

test("shellPath leaves a path alone when no shell would touch it", () => {
  for (const file of [
    "/tmp/report.html",
    "/home/user/.lavish/plan-v1.2_final.html",
    "C:/work/report.html",
    "/srv/a@b+c/report.html",
    "/home/андрей/отчёт.html",
  ]) {
    assert.equal(shellPath(file), file);
  }
});

test("shellPath single-quotes a path with a space, a backslash or a special character", () => {
  for (const file of [
    SPACED,
    "C:\\work\\report.html",
    "/tmp/my report.html",
    "/tmp/a$HOME.html",
    "/tmp/a`b.html",
    "/tmp/a&b.html",
    "/tmp/a;b.html",
    "/tmp/a,b.html",
    "/tmp/a(1).html",
    "/tmp/a*b.html",
    '/tmp/a"b.html',
    "/tmp/a“b”.html",
  ]) {
    assert.equal(shellPath(file), `'${file}'`);
  }
});

test("shellPath double-quotes a path with an apostrophe, which PowerShell reads in every spelling", () => {
  for (const mark of ["'", "\u2018", "\u2019", "\u201a", "\u201b"]) {
    const file = `D:\\Andrew${mark}s files\\report.html`;
    assert.equal(shellPath(file), `"${file}"`);
  }
});

test("shellPath keeps a path right for POSIX shells when double quotes would change it", () => {
  assert.equal(shellPath("/tmp/it's $HOME.html"), "'/tmp/it'\\''s $HOME.html'");
  assert.equal(shellPath("/tmp/it's `id`.html"), "'/tmp/it'\\''s `id`.html'");
  assert.equal(shellPath('/tmp/it\'s "a".html'), "'/tmp/it'\\''s \"a\".html'");
  assert.equal(shellPath("/tmp/it's “a”.html"), "'/tmp/it'\\''s “a”.html'");
  assert.equal(shellPath("\\\\server\\Andrew's\\a.html"), "'\\\\server\\Andrew'\\''s\\a.html'");
});

// The real shells decide, not this file's idea of their rules. On Windows the command goes through
// PowerShell and a .cmd file, as `lavish-safe` does there; elsewhere through sh, whose quoting Git Bash shares.
test("a quoted path reaches a program unchanged through the platform's shell", async () => {
  const paths = [
    "/tmp/report.html",
    "C:\\work\\report.html",
    SPACED,
    "D:\\Andrew's files\\report.html",
    "D:\\Andrew’s\\report.html",
    "D:\\cost $HOME `b\\report.html",
    "D:\\R&D files\\report.html",
    "D:\\a,b;c=d (x86)\\report.html",
    "D:\\Документы мои\\отчёт.html",
    // PowerShell has no spelling for these that sh reads too, so only sh is promised.
    ...(process.platform === "win32" ? [] : ["/tmp/it's $HOME `id`.html", "\\\\server\\Andrew's\\a.html"]),
  ];
  const dir = await mkdtemp(path.join(os.tmpdir(), "lavish-shell-path-"));
  try {
    const script = path.join(dir, "print-args.mjs");
    await writeFile(script, "console.log(encodeURIComponent(JSON.stringify(process.argv.slice(2))));\n");
    let result;
    if (process.platform === "win32") {
      await writeFile(path.join(dir, "print-args.cmd"), '@"%PRINT_ARGS_NODE%" "%~dp0print-args.mjs" %*\r\n');
      const command = paths.map((file) => `& "$env:PRINT_ARGS_DIR\\print-args.cmd" ${shellPath(file)}`).join("\n");
      result = spawnSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")],
        { encoding: "utf8", env: { ...process.env, PRINT_ARGS_DIR: dir, PRINT_ARGS_NODE: process.execPath } },
      );
    } else {
      const command = paths.map((file) => `"$PRINT_ARGS_NODE" "$PRINT_ARGS_SCRIPT" ${shellPath(file)}`).join("\n");
      result = spawnSync("sh", ["-c", command], {
        encoding: "utf8",
        env: { ...process.env, PRINT_ARGS_SCRIPT: script, PRINT_ARGS_NODE: process.execPath },
      });
    }
    assert.equal(result.status, 0, result.stderr);
    const received = result.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(decodeURIComponent(line)));
    assert.deepEqual(
      received,
      paths.map((file) => [file]),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function pollNextStep(response) {
  return createPollOutput({ file: SPACED, response }).next_step;
}

test("every command the agent is told to run quotes the artifact path", () => {
  const failure = { artifact_failures: [{ kind: "artifact_unavailable", detail: "gone" }] };
  const feedback = { status: "feedback", dom_snapshot: "", prompts: [] };
  const hints = {
    open: createOpenOutput({ file: SPACED, url: "u", status: "opened", selfPaintWarning: "w" }).next_step,
    "refused reopen": createUserEndedOpenOutput({ file: SPACED, url: "u" }).next_step,
    "poll banner": pollWaitBannerText(SPACED),
    "poll interrupted": pollInterruptedText(SPACED),
    "poll timed out": pollNextStep({ status: "waiting" }),
    feedback: pollNextStep(feedback),
    "feedback with a failure": pollNextStep({ ...feedback, ...failure }),
    "last feedback, user ended": pollNextStep({ ...feedback, session_ended: true, ended_by: "user" }),
    "last feedback, agent ended": pollNextStep({ ...feedback, ...failure, session_ended: true, ended_by: "agent" }),
    "user ended": pollNextStep({ status: "ended", ended_by: "user" }),
    "agent ended": pollNextStep({ status: "ended", ended_by: "agent" }),
  };
  assert.throws(
    () => createPollOutput({ file: SPACED, response: { status: "missing" } }),
    (error) => {
      assert.ok(error instanceof AxiError);
      hints["no session"] = error.suggestions.join(" ");
      return true;
    },
  );
  for (const [name, text] of Object.entries(hints)) {
    assert.match(text, /lavish-safe (?:poll |reply )?'D:\\Skills setup\\report\.html'/, `${name}: quotes the path`);
    assert.doesNotMatch(text, /lavish-safe (?:poll |reply )?D:/, `${name}: prints no bare path in a command`);
  }
  // Outside a command the path is prose, where quotes would only be noise.
  assert.match(hints.feedback, /Apply the requested changes to D:\\Skills setup\\report\.html\. /);
});

// The error hints need a live server to reach, and an upstream merge brings its own bare paths back.
test("no source file prints a command with a path that skips shellPath", async () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  let quoted = 0;
  for (const file of (await readdir(src)).filter((name) => name.endsWith(".js"))) {
    const source = await readFile(path.join(src, file), "utf8");
    const bare = source.match(/lavish-(?:safe|axi)(?: [a-z-]+)* ["']?\$\{(?!shellPath\(|port\})[^}]*\}/g) || [];
    assert.deepEqual(bare, [], `src/${file} prints a bare path in a command`);
    quoted += (source.match(/lavish-safe(?: [a-z-]+)* \$\{shellPath\(/g) || []).length;
  }
  assert.ok(quoted > 0, "the pattern still finds the commands it guards");
});

test("reply guidance sends text that PowerShell or cmd.exe would cut or run through a file", () => {
  const open = createOpenOutput({ file: SPACED, url: "u", status: "opened" });
  const surfaces = {
    open: open.next_step,
    feedback: pollNextStep({ status: "feedback", dom_snapshot: "", prompts: [] }),
    "poll --help": getCommandHelp("poll"),
    "reply --help": getCommandHelp("reply"),
    "--help": createHomeOutput({ bin: "lavish-safe", sessions: [] }).help.join("\n"),
  };
  for (const [name, text] of Object.entries(surfaces)) {
    const rule = text.match(/On Windows, [^.]*--agent-reply-file[^.]*\.exe[^.]*\./)?.[0];
    assert.ok(rule, `${name}: carries the Windows reply rule`);
    assert.match(rule, /double quote/, `${name}: names the double quote`);
    assert.match(rule, /line break/, `${name}: names the line break`);
    const marks = rule.match(/any of `([^`]+)`/)?.[1] ?? "";
    for (const mark of "&|<>^%") assert.ok(marks.includes(mark), `${name}: names ${mark}`);
    // PowerShell 5.1's Set-Content writes the ANSI code page, and such a reply arrives garbled as `sent`.
    // Text piped into stdin goes through its ASCII default, which turns every other letter into `?`.
    assert.match(rule, /UTF-8 file, not stdin/, `${name}: names the encoding`);
  }
});

// PowerShell 5.1 starts every UTF-8 file it writes with a byte order mark, and the chat then shows a
// heading on the first line as plain text.
test("a reply file loses its byte order mark and nothing else", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lavish-reply-bom-"));
  try {
    const file = path.join(dir, "reply.md");
    await writeFile(file, "\ufeff## Done\n\n\ufeffnext\n");
    assert.equal(await resolveAgentReply(["a.html", "--agent-reply-file", file]), "## Done\n\n\ufeffnext\n");
    const stdin = Readable.from([Buffer.from("\ufeff## Done")]);
    assert.equal(
      await resolveAgentReply(["a.html", "--agent-reply-file", "-"], { stdin, stdinIsTTY: false }),
      "## Done",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--help says an exported Mermaid diagram shows its source", () => {
  const help = createHomeOutput({ bin: "lavish-safe", sessions: [] }).help.join("\n");
  assert.match(help, /Standalone and exported copies show the Mermaid source as text/);
  assert.doesNotMatch(help, /still render plain Mermaid/);
});
