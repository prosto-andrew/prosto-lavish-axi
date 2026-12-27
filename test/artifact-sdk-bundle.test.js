import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { createSdkJs } from "../src/server.js";

// The SDK the browser actually runs is a serialized bundle, not the module: `createSdkJs` has to
// declare every helper `createArtifactSdk` reaches for. A helper left out compiles fine and only
// ReferenceErrors on the first click, so these tests boot the served bundle and drive the real
// annotation path through a DOM stub instead of inspecting the module directly.

function createElement(tag) {
  const attributes = new Map();
  const queried = new Map();
  const element = {
    tagName: String(tag).toUpperCase(),
    nodeName: String(tag).toUpperCase(),
    nodeType: 1,
    parentElement: null,
    children: [],
    style: {},
    value: "",
    innerHTML: "",
    textContent: "",
    offsetWidth: 100,
    offsetHeight: 100,
    hidden: false,
    listeners: [],
    classList: {
      add() {},
      remove() {},
      contains() {
        return false;
      },
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    matches(selectorList) {
      return String(selectorList)
        .split(",")
        .some((part) => {
          const selector = part.trim();
          // `tag`, `[attr]`, or `tag[attr]` (e.g. `a[href]`): enough selector for what the SDK asks.
          const bracket = selector.indexOf("[");
          const tag = bracket >= 0 ? selector.slice(0, bracket) : selector;
          if (tag && tag !== element.tagName.toLowerCase()) return false;
          return bracket < 0 || attributes.has(selector.slice(bracket + 1, selector.indexOf("]")).split("=")[0]);
        });
    },
    closest(selectorList) {
      let current = element;
      while (current) {
        if (current.matches(selectorList)) return current;
        current = current.parentElement;
      }
      return null;
    },
    appendChild(child) {
      child.parentElement = element;
      element.children.push(child);
      return child;
    },
    remove() {
      const index = element.parentElement?.children.indexOf(element) ?? -1;
      if (index >= 0) element.parentElement.children.splice(index, 1);
    },
    // Card internals are looked up by class after innerHTML is assigned, so hand back a stable
    // stub per selector: the test drives the very buttons the SDK wired up.
    querySelector(selector) {
      if (!queried.has(selector)) queried.set(selector, createElement(selector.replace(/^[.#]/, "")));
      return queried.get(selector);
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 };
    },
    addEventListener(type, handler) {
      element.listeners.push({ type, handler });
    },
    removeEventListener() {},
    focus() {},
    click() {},
    scrollIntoView() {},
    attachShadow() {
      const shadowRoot = createElement("shadow-root");
      // A new Reveal drops the previous marker by querying the shadow root for its class, so that
      // query answers with the markers actually appended there.
      shadowRoot.querySelectorAll = (selector) =>
        selector === ".lavish-reveal-marker"
          ? shadowRoot.children.filter((child) => child.className === "lavish-reveal-marker")
          : [];
      element.shadowRoot = shadowRoot;
      return shadowRoot;
    },
  };
  return element;
}

function appendTo(parent, child) {
  child.parentElement = parent;
  parent.children.push(child);
  return child;
}

function cell(tag, text) {
  const element = createElement(tag);
  element.textContent = text;
  return element;
}

// Resolves the `tag#id:nth-of-type(n) > ...` chains `selector()` emits against the stub tree, so a
// test can ask the SDK how many elements its own selector matches.
function queryChildChain(root, selectorText) {
  const parts = String(selectorText)
    .split(">")
    .map((part) => part.trim());
  const parsed = parts.map((part) => {
    const match = /^([a-z0-9-]+)(?:#([^:]+))?(?::nth-of-type\((\d+)\))?$/i.exec(part);
    return match ? { tag: match[1].toUpperCase(), id: match[2], nth: match[3] ? Number(match[3]) : null } : null;
  });
  if (parsed.some((part) => !part)) return [];
  const matchesPart = (node, part) => {
    if (!node || node.tagName !== part.tag) return false;
    if (part.id !== undefined && node.id !== part.id) return false;
    if (part.nth !== null) {
      const same = (node.parentElement?.children || []).filter((x) => x.tagName === node.tagName);
      if (same.indexOf(node) + 1 !== part.nth) return false;
    }
    return true;
  };
  const results = [];
  const visit = (node) => {
    let current = node;
    let ok = true;
    for (let index = parsed.length - 1; index >= 0; index -= 1) {
      if (!matchesPart(current, parsed[index])) {
        ok = false;
        break;
      }
      current = current.parentElement;
    }
    if (ok) results.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return results;
}

function bootSdk({
  runAnimationFrames = false,
  revisionsScript = null,
  revisionMarkElements = [],
  mermaidSvgs = [],
  mermaidContainers = [],
  baseURI = "http://127.0.0.1/artifact/abc/index.html",
  htmlAnnotate = null,
  platform = "Linux",
  structuralQueries = false,
  computedStyle = (_element) => ({}),
} = {}) {
  const posted = [];
  const documentListeners = [];
  // Deferred work the SDK schedules, run only when a test asks for it: the draft-anchor settle
  // re-query is a real timer, and asserting on it means running it rather than assuming it.
  const timers = [];
  const scheduleTimer = (fn, ms) => timers.push({ fn, ms }) && timers.length;
  const cancelTimer = (id) => {
    if (timers[id - 1]) timers[id - 1].cancelled = true;
  };
  /** @type {(selector: string) => any} */
  let documentQuery = () => null;
  /** @type {any} */
  let selection = null;
  const documentElement = createElement("html");
  const head = createElement("head");
  const body = createElement("body");
  if (htmlAnnotate !== null) documentElement.setAttribute("data-lavish-annotate", htmlAnnotate);
  appendTo(documentElement, head);
  appendTo(documentElement, body);
  for (const element of revisionMarkElements) appendTo(body, element);

  const sandbox = {
    parent: { postMessage: (message) => posted.push(message) },
    navigator: { platform },
    CSS: { escape: (value) => String(value) },
    Element: class Element {},
    MutationObserver: class MutationObserver {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class ResizeObserver {
      observe() {}
      disconnect() {}
    },
    // The real constructor (the SDK resolves asset URLs against document.baseURI), with the object
    // URL statics stubbed.
    URL: Object.assign(class extends URL {}, {
      createObjectURL() {
        return "blob:lavish-test";
      },
      revokeObjectURL() {},
    }),
    getComputedStyle: computedStyle,
    URLSearchParams,
    setTimeout: scheduleTimer,
    clearTimeout: cancelTimer,
    requestAnimationFrame: (fn) => (runAnimationFrames ? scheduleTimer(fn, 0) : 0),
    document: {
      readyState: "complete",
      documentElement,
      head,
      body,
      activeElement: body,
      baseURI,
      addEventListener: (type, handler) => documentListeners.push({ type, handler }),
      removeEventListener() {},
      createElement,
      getElementById: () => null,
      querySelector: (selector) =>
        selector === "script[data-lavish-revisions]" ? revisionsScript : documentQuery(selector),
      querySelectorAll: (selector) => {
        if (selector === "[data-lavish-revision]") return revisionMarkElements;
        if (selector === "svg") return mermaidSvgs;
        if (selector === ".mermaid") return mermaidContainers;
        return structuralQueries ? queryChildChain(documentElement, selector) : [];
      },
      getElementsByTagName: (tag) => queryChildChain(documentElement, tag),
      getSelection: () => selection,
    },
  };
  const windowListeners = [];
  sandbox.window = {
    addEventListener: (type, handler) => windowListeners.push({ type, handler }),
    removeEventListener() {},
    setTimeout: scheduleTimer,
    clearTimeout: cancelTimer,
    requestAnimationFrame: (fn) => (runAnimationFrames ? scheduleTimer(fn, 0) : 0),
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    location: { origin: "http://127.0.0.1" },
    URL: sandbox.URL,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(createSdkJs("abc", 3, "load-token"), sandbox);

  return {
    document: sandbox.document,
    window: sandbox.window,
    Element: sandbox.Element,
    posted,
    body,
    api: sandbox.window.lavish,
    // The SDK checks `instanceof Element`, so a stub that must pass that check takes this prototype.
    asElement(stub) {
      return Object.setPrototypeOf(stub, sandbox.Element.prototype);
    },
    // Returns the dispatched event so a test can tell whether the SDK swallowed the click.
    click(target, modifiers = {}) {
      const listener = documentListeners.find((entry) => entry.type === "click");
      assert.ok(listener, "the SDK registers a document click listener");
      const event = {
        target,
        ctrlKey: false,
        metaKey: false,
        ...modifiers,
        defaultPrevented: false,
        preventDefault() {
          event.defaultPrevented = true;
        },
        stopPropagation() {},
      };
      listener.handler(event);
      return event;
    },
    // Releases the mouse over `target` with `text` selected inside it, as a drag-select would.
    selectText(target, text) {
      const textNode = { nodeType: 3, parentElement: target, parentNode: { childNodes: [] } };
      textNode.parentNode.childNodes.push(textNode);
      const range = {
        collapsed: false,
        commonAncestorContainer: textNode,
        startContainer: textNode,
        startOffset: 0,
        endContainer: textNode,
        endOffset: text.length,
        cloneRange: () => range,
        getClientRects: () => [],
        getBoundingClientRect: () => target.getBoundingClientRect(),
      };
      selection = { rangeCount: 1, getRangeAt: () => range, toString: () => text };
      const listener = documentListeners.find((entry) => entry.type === "mouseup");
      assert.ok(listener, "the SDK registers a document mouseup listener");
      listener.handler({ target });
      selection = null;
    },
    setDocumentQuery(query) {
      documentQuery = query;
    },
    runTimers() {
      const pending = timers.splice(0, timers.length);
      for (const timer of pending) {
        if (!timer.cancelled) timer.fn();
      }
    },
    async runAllTimers() {
      for (let round = 0; round < 100; round += 1) {
        await Promise.resolve();
        await Promise.resolve();
        const pending = timers.splice(0, timers.length);
        if (pending.length === 0) {
          await Promise.resolve();
          if (timers.length === 0) return;
          continue;
        }
        for (const timer of pending) {
          if (!timer.cancelled) timer.fn();
        }
      }
      assert.fail("the SDK timer queue did not settle");
    },
    // A subresource of the artifact failing to load, as the window's capture-phase `error` sees it.
    assetError({ tag = "img", src }) {
      const element = Object.create(sandbox.Element.prototype);
      Object.assign(element, {
        tagName: tag.toUpperCase(),
        getAttribute: (name) => (name === "src" ? src : null),
        closest: () => null,
      });
      for (const listener of windowListeners.filter((entry) => entry.type === "error")) {
        listener.handler({ target: element });
      }
    },
    // Runs only the queued animation frames (the harness schedules them as 0 ms timers), leaving
    // longer timers such as the reveal marker's removal queued.
    runFrames() {
      const pending = timers.filter((timer) => timer.ms === 0 && !timer.ran && !timer.cancelled);
      for (const timer of pending) {
        timer.ran = true;
        timer.fn();
      }
    },
    // Runs the queued timers of exactly `ms` milliseconds.
    runTimersOf(ms) {
      for (const timer of timers.filter((entry) => entry.ms === ms && !entry.ran && !entry.cancelled)) {
        timer.ran = true;
        timer.fn();
      }
    },
    revealMarkers() {
      return documentElement.children
        .flatMap((child) => child.shadowRoot?.children || [])
        .filter((child) => child.className === "lavish-reveal-marker");
    },
    // The chrome is the only legitimate sender, so its messages arrive with `source: parent`.
    sendChromeMessage(data) {
      const listeners = windowListeners.filter((entry) => entry.type === "message");
      assert.ok(listeners.length > 0, "the SDK registers a window message listener");
      for (const listener of listeners) listener.handler({ source: sandbox.parent, data });
    },
    cards() {
      return documentElement.children
        .flatMap((child) => child.shadowRoot?.children || [])
        .filter((child) => child.className === "lavish-annotation-card");
    },
    card() {
      const card = this.cards().at(-1);
      assert.ok(card, "clicking an element opens an annotation card");
      return card;
    },
    queue(text) {
      const card = this.card();
      card.querySelector("textarea").value = text;
      card.querySelector(".lavish-send").onclick();
      return posted.at(-1);
    },
  };
}

for (const { label, attributes, enabled } of [
  { label: "default", attributes: {}, enabled: true },
  { label: "html off", attributes: { htmlAnnotate: "off" }, enabled: false },
  { label: "html on", attributes: { htmlAnnotate: "on" }, enabled: true },
  { label: "unknown html value", attributes: { htmlAnnotate: "no" }, enabled: true },
  { label: "empty html value", attributes: { htmlAnnotate: "" }, enabled: true },
]) {
  test(`annotation declaration honours ${label} and reports its initial mode`, () => {
    const sdk = bootSdk(attributes);
    const target = appendTo(sdk.body, cell("p", "Decision board"));
    assert.equal(sdk.click(target).defaultPrevented, enabled);
    assert.equal(sdk.cards().length, enabled ? 1 : 0);
    const mode = sdk.posted.find((message) => message.type === "lavish:annotationMode");
    assert.ok(mode, "the SDK reports the initial mode to the chrome");
    assert.equal(mode.enabled, enabled);
    assert.equal(mode.artifact_load_token, "load-token");
  });
}

// Applying the page's "off" default closes no card, so it must not report one gone: the chrome
// saves every `card: null` report over the stored draft, and the frame's load event that replays
// that draft can arrive after a slow image, later than the report.
test("a page that declares off reports no review state at boot", () => {
  const sdk = bootSdk({ htmlAnnotate: "off" });
  sdk.runTimers();
  assert.equal(
    sdk.posted.some((message) => message.type === "lavish:reviewState"),
    false,
    "nothing was open, so there is no card state to retire",
  );
  const target = appendTo(sdk.body, cell("h1", "Headline"));
  sdk.sendChromeMessage({
    type: "lavish:restoreReviewState",
    state: { card: { selector: "h1", text: "needs a shorter headline" }, fields: [] },
  });
  sdk.setDocumentQuery((selector) => (selector === "h1" ? target : null));
  sdk.runTimers();
  assert.equal(sdk.card().querySelector("textarea").value, "needs a shorter headline");
});

test("the chrome can turn annotation on and off after a page declares off", () => {
  const sdk = bootSdk({ htmlAnnotate: "off" });
  const target = appendTo(sdk.body, cell("p", "Decision board"));
  assert.equal(sdk.click(target).defaultPrevented, false);
  sdk.sendChromeMessage({ type: "lavish:setAnnotationMode", enabled: true });
  assert.equal(sdk.click(target).defaultPrevented, true);
  assert.equal(sdk.cards().length, 1);
  sdk.sendChromeMessage({ type: "lavish:setAnnotationMode", enabled: false });
  assert.equal(sdk.click(target).defaultPrevented, false);
  // This harness retains closed cards; no new card should appear while disabled.
  assert.equal(sdk.cards().length, 1);
  sdk.runTimers();
  const state = sdk.posted.filter((message) => message.type === "lavish:reviewState").at(-1);
  assert.equal(state.state.card, null, "turning annotation off closes the active card");
});

// Reveal scrolls smoothly, so the target's rect only reaches its final place once the scroll
// settles. This target reports its pre-scroll rect until the test says the scroll has settled.
function bootRevealTarget() {
  const sdk = bootSdk({ runAnimationFrames: true });
  const scroll = { settled: false, reads: 0 };
  const target = sdk.asElement(appendTo(sdk.body, cell("section", "Revised block")));
  const calls = [];
  target.scrollIntoView = (options) => calls.push(options);
  target.getBoundingClientRect = () =>
    ++scroll.reads && scroll.settled
      ? { left: 40, top: 300, right: 640, bottom: 420, width: 600, height: 120 }
      : { left: 40, top: 2200, right: 640, bottom: 2320, width: 600, height: 120 };
  sdk.setDocumentQuery((selector) => (selector === "#revised" ? target : null));
  return { sdk, scroll, calls };
}

function assertMarkerAtSettledRect(sdk) {
  const markers = sdk.revealMarkers();
  assert.equal(markers.length, 1);
  assert.deepEqual(
    { left: markers[0].style.left, top: markers[0].style.top, width: markers[0].style.width },
    { left: "40px", top: "300px", width: "600px" },
    "the marker sits on the settled rect, not the pre-scroll one",
  );
}

test("reveal keeps the smooth scroll and moves the marker to the settled rect frame by frame", () => {
  const { sdk, scroll, calls } = bootRevealTarget();
  sdk.sendChromeMessage({ type: "lavish:revealElement", selector: "#revised" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].behavior, "smooth");
  scroll.settled = true;
  sdk.runFrames();
  assertMarkerAtSettledRect(sdk);
});

test("a reveal marker stops tracking once it is removed or replaced", () => {
  const { sdk, scroll } = bootRevealTarget();
  sdk.sendChromeMessage({ type: "lavish:revealElement", selector: "#revised" });
  sdk.sendChromeMessage({ type: "lavish:revealElement", selector: "#revised" });
  assert.equal(sdk.revealMarkers().length, 1, "a new reveal replaces the previous marker at once");
  const readsBeforeFrame = scroll.reads;
  sdk.runFrames();
  assert.equal(scroll.reads - readsBeforeFrame, 1, "a new reveal stops the previous one's frame loop");
  sdk.runTimersOf(2400);
  assert.equal(sdk.revealMarkers().length, 0);
  const readsAtRemoval = scroll.reads;
  sdk.runFrames();
  sdk.runFrames();
  assert.equal(scroll.reads, readsAtRemoval, "no frame re-reads the target after the marker is gone");
});

function buildTable(sdk) {
  const table = appendTo(sdk.body, createElement("table"));
  const thead = appendTo(table, createElement("thead"));
  const headerRow = appendTo(thead, createElement("tr"));
  for (const label of ["Permission / setting", "Visible state", "Database evidence"]) {
    appendTo(headerRow, cell("th", label));
  }
  const tbody = appendTo(table, createElement("tbody"));
  const dataRow = appendTo(tbody, createElement("tr"));
  appendTo(dataRow, cell("td", "Media & Apple Music"));
  appendTo(dataRow, cell("td", "4 apps"));
  const evidence = appendTo(dataRow, cell("td", "Drive, Neovide, Cursor"));
  const badge = appendTo(evidence, cell("code", "Drive"));
  return { evidence, badge };
}

test("a requested layout diagnostic publishes even when the result is unchanged", async () => {
  const sdk = bootSdk({ runAnimationFrames: true });

  await sdk.runAllTimers();
  const first = sdk.posted.filter((message) => message.type === "lavish:layoutDiagnostics");
  assert.equal(first.length, 1);

  sdk.sendChromeMessage({ type: "lavish:requestLayoutDiagnostics" });
  await sdk.runAllTimers();
  const diagnostics = sdk.posted.filter((message) => message.type === "lavish:layoutDiagnostics");
  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[1].artifact_pass_sequence, diagnostics[0].artifact_pass_sequence + 1);
  assert.deepEqual(diagnostics[1].findings, diagnostics[0].findings);
});

// Chrome gives a cross-origin artifact frame that runs only an infinite CSS animation about one
// animation frame a second for its first seconds, and the review gate waited on that. Here the frame
// gets none at all: the audit still has to finish and report.
test("a layout diagnostic still publishes when the frame gets no animation frames", async () => {
  const sdk = bootSdk({ runAnimationFrames: false });

  await sdk.runAllTimers();
  const diagnostics = sdk.posted.filter((message) => message.type === "lavish:layoutDiagnostics");
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].complete, true);
});

// Runs the layout audit over one control in a 1280x800 window. `chain` lists the boxes around the
// control from the outside in, the control last; each box is `{ css, top, height, ... }` in window
// coordinates, as getBoundingClientRect() would give them for the current scroll positions.
// `laid` is where layout put the box before a transform moved it. `contained: true` marks a fixed box
// whose containing block is its parent rather than the window, and `skipped: true` a control the browser
// does not render, though it still has a rect.
async function auditControl({
  pageHeight = 3000,
  scrollY = 0,
  scrollbar = 0,
  quirks = false,
  rootCss = {},
  bodyCss = {},
  bodyScroll = {},
  chain,
}) {
  const styles = new Map();
  const sdk = bootSdk({
    runAnimationFrames: true,
    structuralQueries: true,
    computedStyle: (element) => styles.get(element) || {},
  });
  const { documentElement, body } = sdk.document;
  sdk.window.scrollY = scrollY;
  Object.assign(documentElement, {
    scrollHeight: pageHeight,
    scrollWidth: 1280,
    clientHeight: 800,
    clientWidth: 1280 - scrollbar,
  });
  // In quirks mode the window's size is the body's clientWidth and clientHeight, not the root's.
  if (quirks) {
    sdk.document.compatMode = "BackCompat";
    Object.assign(documentElement, { clientHeight: pageHeight });
    bodyScroll = { clientHeight: 800, clientWidth: 1280 };
  }
  styles.set(documentElement, { overflowY: "visible", ...rootCss });
  styles.set(body, { overflowY: "visible", ...bodyCss });
  Object.assign(body, { scrollTop: 0, scrollHeight: pageHeight, clientHeight: pageHeight }, bodyScroll);
  body.offsetHeight = body.clientHeight;
  body.getBoundingClientRect = () => ({
    left: 0,
    top: -scrollY,
    right: 1280,
    bottom: body.clientHeight - scrollY,
    width: 1280,
    height: body.clientHeight,
  });
  const elements = [];
  let parent = body;
  chain.forEach((box, index) => {
    const { css = {}, top, height, left = 0, width = 200, laid = {}, ...rest } = box;
    const { contained = false, skipped = false, text = "", ...scroll } = rest;
    const element = sdk.asElement(createElement(index === chain.length - 1 ? "button" : "div"));
    styles.set(element, css);
    const rect = { left, top, width, height, right: left + width, bottom: top + height };
    Object.assign(element, { scrollTop: 0, scrollLeft: 0, scrollHeight: height, clientHeight: height });
    Object.assign(element, { offsetHeight: height, offsetWidth: width, clientTop: 0, clientLeft: 0 }, scroll);
    element.getBoundingClientRect = () => rect;
    element.checkVisibility = () => !skipped;
    element.contains = (other) => elements.indexOf(other) >= elements.indexOf(element);
    element.offsetParent = css.position === "fixed" && !contained ? null : parent;
    const from = element.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 };
    element.offsetTop = scroll.offsetTop ?? (laid.top ?? top) - from.top + (element.offsetParent?.scrollTop || 0);
    element.offsetLeft = (laid.left ?? left) - from.left;
    if (text) {
      element.textContent = text;
      element.childNodes = [{ nodeType: 3, textContent: text, rects: [rect] }];
    }
    appendTo(parent, element);
    elements.push(element);
    parent = element;
  });
  body.querySelectorAll = () => elements;
  sdk.document.elementFromPoint = () => null;
  sdk.document.createRange = () => {
    let rects = [];
    return { selectNodeContents: (node) => (rects = node.rects), getClientRects: () => rects };
  };

  await sdk.runAllTimers();
  const report = sdk.posted.filter((message) => message.type === "lavish:layoutDiagnostics").at(-1);
  assert.equal(report?.complete, true, "the audit completed");
  // A copy: an array made inside the VM never deep-equals one made here.
  return [...report.findings].map(({ kind, axis, overflowPx }) => `${kind} ${axis} ${overflowPx}`);
}

const fixed = { position: "fixed" };
const scrolls = { overflowY: "auto" };
const button = { height: 40 };

// LAVISH-FORK: what a control scrolls with is decided by the boxes around it, not by its own
// `position` alone (upstream reads only that).
for (const { label, overflowPx, ...page } of [
  {
    label: "a fixed button below the window",
    chain: [{ ...button, css: fixed, top: 812 }],
    overflowPx: 52,
  },
  {
    label: "a button in a fixed panel cut by the window's edge",
    chain: [
      { css: fixed, top: 100, height: 900 },
      { ...button, top: 950 },
    ],
    overflowPx: 190,
  },
  {
    label: "the same panel with the page scrolled to its end",
    scrollY: 2200,
    chain: [
      { css: fixed, top: 100, height: 900 },
      { ...button, top: 950 },
    ],
    overflowPx: 190,
  },
  {
    label: "a button in the footer of a fixed panel, the whole footer below the window",
    chain: [
      { css: fixed, top: 100, height: 900 },
      { css: { position: "absolute" }, top: 940, height: 60 },
      { ...button, top: 950 },
    ],
    overflowPx: 190,
  },
  {
    label: "a button at the end of a fixed scroller whose own end is below the window",
    chain: [
      { css: { ...fixed, ...scrolls }, top: 500, height: 800, scrollHeight: 1000 },
      { ...button, top: 1460 },
    ],
    overflowPx: 500,
  },
  {
    label: "the same button with that scroller scrolled to its end",
    chain: [
      { css: { ...fixed, ...scrolls }, top: 500, height: 800, scrollHeight: 1000, scrollTop: 200 },
      { ...button, top: 1260 },
    ],
    overflowPx: 500,
  },
  {
    label: "a control cut off in a fixed panel even when its own text scrolls",
    chain: [
      { css: fixed, top: 100, height: 900 },
      { ...button, css: scrolls, top: 950, scrollHeight: 600 },
    ],
    overflowPx: 190,
  },
  {
    label: "a button in a scroller below the window on a page that cannot scroll",
    rootCss: { overflowY: "hidden" },
    chain: [
      { css: scrolls, top: 850, height: 300, scrollHeight: 1500 },
      { ...button, top: 900 },
    ],
    overflowPx: 140,
  },
  {
    label: "a button in a scroller below the window in a fixed panel",
    chain: [
      { css: fixed, top: 100, height: 1000 },
      { css: scrolls, top: 850, height: 200, scrollHeight: 950 },
      { ...button, top: 860 },
    ],
    overflowPx: 100,
  },
  {
    label: "a button at the cut end of a dialog in a fixed wrapper with no size",
    chain: [
      { css: fixed, top: 0, height: 0, width: 0 },
      { css: { position: "absolute" }, top: 100, height: 800 },
      { ...button, top: 850 },
    ],
    overflowPx: 90,
  },
  {
    label: "a button at the end of a centred dialog taller than the window",
    chain: [
      { css: fixed, top: -100, height: 1000, left: 540, laid: { top: 400, left: 640 } },
      { ...button, top: 850, left: 540 },
    ],
    overflowPx: 90,
  },
  {
    label: "a button at the start of a centred dialog taller than the window",
    chain: [
      { css: fixed, top: -100, height: 1000, left: 540, laid: { top: 400, left: 640 } },
      { ...button, top: -90, left: 540 },
    ],
    overflowPx: 90,
  },
  {
    label: "a button in content too long for a fixed overlay that does not scroll",
    chain: [
      { css: fixed, top: 0, height: 800, width: 1280, scrollHeight: 1600 },
      { top: 1500, height: 100 },
      { ...button, top: 1500 },
    ],
    overflowPx: 740,
  },
  {
    label: "a button below the window in a fixed wrapper with no size",
    chain: [
      { css: fixed, top: 0, height: 0, width: 0 },
      { ...button, top: 850 },
    ],
    overflowPx: 90,
  },
  {
    label: "a button in a cut fixed panel that a transform only centres",
    chain: [
      {
        css: { ...fixed, transform: "matrix(1, 0, 0, 1, -100, 0)" },
        top: 300,
        height: 600,
        left: 540,
        laid: { left: 640 },
      },
      { ...button, top: 850, left: 540 },
    ],
    overflowPx: 90,
  },
  {
    label: "a button in a box inside a cut fixed panel",
    chain: [
      { css: fixed, top: 200, height: 700 },
      { css: { position: "absolute" }, top: 300, height: 600 },
      { ...button, top: 850 },
    ],
    overflowPx: 90,
  },
  {
    label: "a button in a cut box in a fixed stage scaled up by half",
    chain: [
      { css: fixed, top: 0, height: 600, offsetHeight: 400 },
      { css: { position: "absolute" }, top: 150, height: 750, offsetHeight: 500, offsetTop: 100 },
      { top: 840, height: 60 },
    ],
    overflowPx: 100,
  },
  {
    label: "a button on a card nudged up to the edge inside a cut fixed panel",
    chain: [
      { css: fixed, top: 100, height: 900 },
      { top: 798, height: 200, laid: { top: 800 } },
      { ...button, top: 950 },
    ],
    overflowPx: 190,
  },
  {
    label: "a button in the footer of a dialog too long for its fixed overlay",
    chain: [
      { css: fixed, top: 0, height: 800, width: 1280 },
      { css: { position: "relative" }, top: 0, height: 1000 },
      { css: { position: "absolute" }, top: 940, height: 60 },
      { ...button, top: 950 },
    ],
    overflowPx: 190,
  },
  {
    label: "a fixed button below the window once, whatever clips the boxes around it",
    chain: [
      { css: { overflowX: "hidden", overflowY: "hidden" }, top: 0, height: 800, width: 1280 },
      { ...button, css: fixed, top: 812 },
    ],
    overflowPx: 52,
  },
  {
    label: "a button in a cut fixed panel once, whatever clips the boxes around the panel",
    chain: [
      { css: { overflowX: "hidden", overflowY: "hidden" }, top: 0, height: 800, width: 1280 },
      { css: fixed, top: 300, height: 600 },
      { ...button, top: 850 },
    ],
    overflowPx: 90,
  },
  {
    // No real page gives this: its scrollHeight would grow. It pins the sum for the page itself.
    label: "a button past the end of a page scrolled all the way down",
    scrollY: 2200,
    chain: [{ ...button, top: 860 }],
    overflowPx: 100,
  },
  {
    label: "a fixed button declared inside a scroller, which does not scroll it",
    chain: [
      { css: scrolls, top: 0, height: 800, scrollHeight: 2000 },
      { ...button, css: fixed, top: 812 },
    ],
    overflowPx: 52,
  },
  {
    label: "a button below the window on a page that cannot scroll",
    rootCss: { overflowY: "hidden" },
    chain: [{ ...button, top: 900 }],
    overflowPx: 140,
  },
]) {
  test(`the layout audit reports ${label}`, async () => {
    assert.deepEqual(await auditControl(page), [`viewport-unreachable-control vertical ${overflowPx}`]);
  });
}

for (const { label, ...page } of [
  {
    label: "a button far down a scrolling page",
    chain: [{ ...button, top: 2900 }],
  },
  {
    label: "a button left above the window by scrolling the page",
    scrollY: 2200,
    chain: [{ ...button, top: -1500 }],
  },
  {
    label: "a button far down a scroller that fills a short page",
    pageHeight: 800,
    chain: [
      { css: scrolls, top: 0, height: 800, scrollHeight: 2040 },
      { ...button, top: 2000 },
    ],
  },
  {
    label: "a button scrolled out above the top of such a scroller",
    pageHeight: 800,
    chain: [
      { css: scrolls, top: 0, height: 800, scrollHeight: 2040, scrollTop: 900 },
      { ...button, top: -850 },
    ],
  },
  {
    label: "a button at the end of a scroller near the end of a long page",
    chain: [
      { css: scrolls, top: 2500, height: 400, scrollHeight: 2000 },
      { ...button, top: 4400 },
    ],
  },
  {
    label: "a button at the end of a scroller left above the window by scrolling the page",
    scrollY: 2200,
    chain: [
      { css: scrolls, top: -1500, height: 400, scrollHeight: 3000 },
      { ...button, top: 1400 },
    ],
  },
  {
    label: "a button scrolled out above the top of such a scroller further up the page",
    scrollY: 2200,
    chain: [
      { css: scrolls, top: -1500, height: 400, scrollHeight: 3000, scrollTop: 900 },
      { ...button, top: -2300 },
    ],
  },
  {
    label: "a button up in a chat log that starts at its end",
    pageHeight: 800,
    chain: [
      {
        css: { ...scrolls, display: "flex", flexDirection: "column-reverse" },
        top: 0,
        height: 800,
        scrollHeight: 2040,
      },
      { ...button, top: -1200 },
    ],
  },
  {
    label: "a button at the end of such a log after scrolling up",
    pageHeight: 800,
    chain: [
      {
        css: { ...scrolls, display: "flex", flexDirection: "column-reverse" },
        top: 0,
        height: 800,
        scrollHeight: 2040,
        scrollTop: -900,
      },
      { ...button, top: 1600 },
    ],
  },
  {
    label: "a button far down a block scroller with a column-reverse it does not use",
    chain: [
      {
        css: { ...fixed, ...scrolls, display: "block", flexDirection: "column-reverse" },
        top: 0,
        height: 800,
        scrollHeight: 2040,
      },
      { ...button, top: 2000 },
    ],
  },
  {
    label: "a button far down a scroller in a fixed stage scaled up by half",
    chain: [
      { css: fixed, top: 0, height: 675, offsetHeight: 450 },
      { css: scrolls, top: 0, height: 675, offsetHeight: 450, clientHeight: 450, scrollHeight: 1540 },
      { top: 2250, height: 60 },
    ],
  },
  {
    label: "a button at the end of a long log whose height is not a whole number",
    chain: [
      {
        css: { ...fixed, ...scrolls },
        top: 599.5,
        height: 200.5,
        offsetHeight: 201,
        clientHeight: 201,
        scrollHeight: 5000,
      },
      { ...button, top: 5559.5 },
    ],
  },
  {
    label: "a button in a closed details group of a fixed sidebar",
    chain: [
      { css: { ...fixed, ...scrolls }, top: 0, height: 800 },
      { ...button, top: 980, skipped: true },
    ],
  },
  {
    label: "a button far down a body that scrolls instead of the page",
    pageHeight: 800,
    rootCss: { overflowY: "hidden" },
    bodyCss: scrolls,
    bodyScroll: { scrollHeight: 2040, clientHeight: 800 },
    chain: [{ ...button, top: 2000 }],
  },
  {
    label: "a button far down a fixed window with its own scroll",
    pageHeight: 800,
    chain: [
      { css: { ...fixed, ...scrolls }, top: 0, height: 800, scrollHeight: 2040 },
      { ...button, top: 2000 },
    ],
  },
  {
    label: "a sticky button further down the page",
    chain: [{ ...button, css: { position: "sticky" }, top: 1500 }],
  },
  {
    label: "a fixed button held by a transformed block further down the page",
    chain: [
      { top: 1500, height: 600 },
      { ...button, css: fixed, contained: true, top: 1500 },
    ],
  },
  {
    label: "a fixed block that is wholly below the window, like a closed bottom sheet",
    pageHeight: 800,
    chain: [
      { css: fixed, top: 800, height: 300 },
      { ...button, top: 900 },
    ],
  },
  {
    label: "a fixed block that is wholly above the window, like a hidden banner",
    chain: [
      { css: fixed, top: -60, height: 60 },
      { ...button, top: -50 },
    ],
  },
  {
    label: "the button and text of a fixed block wholly left of the window, like a closed drawer",
    chain: [
      { css: fixed, top: 0, height: 800, left: -300, width: 300 },
      { ...button, top: 20, left: -280, text: "Open the settings" },
    ],
  },
  {
    label: "a long fixed block wholly right of the window",
    chain: [
      { css: fixed, top: 0, height: 1200, left: 1280, width: 300 },
      { ...button, top: 1100, left: 1300 },
    ],
  },
  {
    label: "a long drawer placed right of the window, under its scrollbar",
    scrollbar: 15,
    chain: [
      { css: fixed, top: 0, height: 1100, left: 1265, width: 300 },
      { ...button, top: 1000, left: 1275 },
    ],
  },
  {
    label: "a fixed sheet moved down until only its handle shows",
    chain: [
      { css: fixed, top: 740, height: 400, laid: { top: 400 } },
      { ...button, top: 1040 },
    ],
  },
  {
    label: "a fixed sheet laid out below the window and moved up until its handle shows",
    chain: [
      { css: fixed, top: 740, height: 400, laid: { top: 800 } },
      { ...button, top: 1040 },
    ],
  },
  {
    label: "a sheet longer than the window with only its handle showing",
    chain: [
      { css: fixed, top: 740, height: 900, laid: { top: -100 } },
      { ...button, top: 1540 },
    ],
  },
  {
    label: "a closed bottom sheet on a page in quirks mode",
    quirks: true,
    chain: [
      { css: fixed, top: 800, height: 300 },
      { ...button, top: 900 },
    ],
  },
  {
    label: "such a sheet inside a fixed overlay",
    chain: [
      { css: fixed, top: 0, height: 800, width: 1280 },
      { css: { position: "absolute" }, top: 740, height: 400, laid: { top: 400 } },
      { ...button, top: 1040 },
    ],
  },
  {
    label: "such a sheet inside a fixed overlay that has been scrolled",
    chain: [
      { css: { ...fixed, ...scrolls }, top: 0, height: 800, width: 1280, scrollHeight: 1000, scrollTop: 200 },
      { css: { position: "absolute" }, top: 740, height: 400, laid: { top: 400 } },
      { ...button, top: 1040 },
    ],
  },
  {
    label: "a long drawer moved right out of its fixed overlay",
    chain: [
      { css: fixed, top: 0, height: 800, width: 1280 },
      { top: 0, height: 1100, left: 1280, width: 300, laid: { left: 980 } },
      { ...button, top: 1000, left: 1290 },
    ],
  },
  {
    label: "a sheet placed wholly below its fixed overlay",
    chain: [
      { css: fixed, top: 0, height: 800, width: 1280 },
      { css: { position: "absolute" }, top: 800, height: 300 },
      { ...button, top: 900 },
    ],
  },
  {
    label: "a panel moved wholly out of a fixed overlay that covers the window",
    pageHeight: 800,
    chain: [
      { css: fixed, top: 0, height: 800, width: 1280 },
      { top: 800, height: 300, laid: { top: 500 } },
      { ...button, top: 900 },
    ],
  },
]) {
  test(`the layout audit accepts ${label}`, async () => {
    assert.deepEqual(await auditControl(page), []);
  });
}

test("the layout audit accepts a panel moved out of a fixed overlay that hides its overflow", async () => {
  const findings = await auditControl({
    chain: [
      { css: { ...fixed, overflowX: "hidden", overflowY: "hidden" }, top: 0, height: 800, width: 1280 },
      { top: 800, height: 300, laid: { top: 500 } },
      { ...button, top: 900, text: "Confirm the order" },
    ],
  });
  assert.deepEqual(findings, []);
});

// The track of a slider is as wide as one slide and moved left by the slides before the current one.
for (const { label, moved } of [
  { label: "wholly", moved: 1280 },
  { label: "half", moved: 640 },
]) {
  test(`the layout audit reports a cut button once on a slide whose track is moved ${label} out of the window`, async () => {
    const findings = await auditControl({
      chain: [
        { css: { ...fixed, overflowX: "hidden", overflowY: "hidden" }, top: 0, height: 800, width: 1280 },
        { top: 0, height: 800, left: -moved, width: 1280, laid: { left: 0 } },
        { top: 0, height: 800, width: 640 },
        { ...button, top: 810 },
      ],
    });
    assert.deepEqual(findings, ["clipped-control vertical 50"]);
  });
}

test("the layout audit reports the left button and its text in a centred dialog wider than the window", async () => {
  const findings = await auditControl({
    chain: [
      { css: fixed, top: 100, height: 400, left: -100, width: 1480, laid: { left: 640 } },
      { ...button, top: 120, left: -90, text: "Close the dialog" },
    ],
  });
  assert.deepEqual(findings, [
    "viewport-unreachable-control horizontal 90",
    "viewport-unreachable-content horizontal 90",
  ]);
});

test("the layout audit still reports a visible button cut off by a fixed panel that was moved into place", async () => {
  const findings = await auditControl({
    chain: [
      {
        css: { ...fixed, overflowX: "hidden", overflowY: "hidden" },
        top: -50,
        height: 250,
        laid: { top: 50 },
      },
      { ...button, top: 190 },
    ],
  });
  assert.deepEqual(findings, ["clipped-control vertical 30"]);
});

test("the layout audit still reports a button moved out of the window with no fixed box around it", async () => {
  const findings = await auditControl({
    chain: [
      { top: 0, height: 800, left: -300, width: 300, laid: { left: 0 } },
      { ...button, top: 20, left: -280 },
    ],
  });
  assert.deepEqual(findings, ["viewport-unreachable-control horizontal 280"]);
});

test("the served SDK echoes the snapshot request id", () => {
  const sdk = bootSdk();

  sdk.sendChromeMessage({ type: "lavish:requestSnapshot", snapshot_request_id: "snapshot-17" });

  const response = sdk.posted.at(-1);
  assert.equal(response.type, "lavish:snapshot");
  assert.equal(response.snapshot_request_id, "snapshot-17");
  assert.equal(response.artifact_load_token, "load-token");
});

// The document lives under its load token (/artifact/<key>/<token>/), so a failed relative asset
// resolves under it too. The report reaches the agent and state.json, which have no use for a
// one-load secret: they get the path as it was before the token moved into it.
test("an asset failure report names the file without the load token", () => {
  const sdk = bootSdk({ baseURI: "http://127.0.0.1/artifact/abc/load-token/index.html" });
  sdk.assetError({ src: "assets/x.png" });
  sdk.assetError({ src: "/design/x.png" });
  const details = sdk.posted
    .filter((message) => message.type === "lavish:artifactAssetFailure")
    .map((message) => message.detail);
  assert.deepEqual(details, ["<img> could not load /artifact/abc/assets/x.png", "<img> could not load /design/x.png"]);
});

// readArtifactRevisions calls parseRevisionRegistry and collectRevisionMarks, which in turn call
// the rest of the revision helper chain; a helper left out of the bundle only ReferenceErrors on
// this real read, which a source-grep over the bundle text cannot catch.
test("the served SDK bundle reports the artifact's own revision registry and marks", () => {
  const revisionsScript = createElement("script");
  revisionsScript.textContent = JSON.stringify([
    { id: "r1", label: "Tightened header copy", summary: "Shortened the hero headline" },
  ]);
  const marked = createElement("h1");
  marked.setAttribute("data-lavish-revision", "r1");
  marked.textContent = "Ship faster";

  const sdk = bootSdk({ revisionsScript, revisionMarkElements: [marked] });

  const message = sdk.posted.find((entry) => entry.type === "lavish:revisions");
  assert.ok(message, "the SDK reports the revision registry on load");
  assert.equal(message.revisions.length, 1);
  assert.equal(message.revisions[0].id, "r1");
  assert.equal(message.revisions[0].label, "Tightened header copy");
  assert.equal(message.revisions[0].mark_count, 1);
  assert.equal(message.marks.length, 1);
  assert.equal(message.marks[0].revision_id, "r1");
  assert.equal(message.marks[0].selector, "html > body > h1");
  assert.equal(message.marks[0].excerpt, "Ship faster");
});

test("the served SDK bundle queues a table-cell annotation without a missing-helper ReferenceError", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const { evidence } = buildTable(sdk);

  sdk.click(evidence);
  const message = sdk.queue("Check this permission");

  assert.equal(message.type, "lavish:queuePrompt");
  assert.equal(message.prompt.prompt, "Check this permission");
  assert.deepEqual(
    { ...message.prompt.target },
    {
      type: "table-cell",
      selector: "body > table > tbody > tr > td:nth-of-type(3)",
      rowLabel: "Media & Apple Music",
      columnLabel: "Database evidence",
      text: "Drive, Neovide, Cursor",
    },
  );
});

test("the served SDK bundle keeps the clicked element's own identity inside a table cell", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const { badge } = buildTable(sdk);

  sdk.click(badge);
  const message = sdk.queue("Rename this app");

  assert.equal(message.prompt.tag, "code");
  assert.equal(message.prompt.selector, "table > tbody > tr > td:nth-of-type(3) > code");
  assert.equal(message.prompt.text, "Drive");
  assert.equal(message.prompt.target.selector, "body > table > tbody > tr > td:nth-of-type(3)");
  assert.equal(message.prompt.target.columnLabel, "Database evidence");
});

test("the annotation card names the cell it annotates when the cell itself is clicked", () => {
  const sdk = bootSdk();
  const { evidence } = buildTable(sdk);

  sdk.click(evidence);

  assert.match(sdk.card().innerHTML, /Annotate cell: Media &amp; Apple Music → Database evidence/);
  assert.match(sdk.card().innerHTML, /about this table cell/);
});

test("the annotation card names the clicked element, not the cell, for a nested click", () => {
  const sdk = bootSdk();
  const { badge } = buildTable(sdk);

  sdk.click(badge);

  assert.match(sdk.card().innerHTML, /Annotate &lt;code&gt; in Media &amp; Apple Music → Database evidence/);
  assert.doesNotMatch(sdk.card().innerHTML, /about this table cell/);
});

test("the served SDK bundle resolves table coordinates only for annotation clicks", () => {
  const sdk = bootSdk();
  const { evidence } = buildTable(sdk);

  sdk.api.queuePrompt("Programmatic note", { element: evidence });

  assert.equal(sdk.posted.at(-1).prompt.target, undefined);
});

test("the served SDK bundle annotates elements outside tables with no table target", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  sdk.click(paragraph);
  const message = sdk.queue("Reword this");

  assert.equal(message.prompt.tag, "p");
  assert.equal(message.prompt.target, undefined);
});

// closeCard() clears the element highlight, so that highlight standing or gone is the observable proof of close.
function pressEscape(textarea) {
  const listener = textarea.listeners.find((entry) => entry.type === "keydown");
  assert.ok(listener, "the annotation textarea registers a keydown listener");
  listener.handler({ key: "Escape", preventDefault() {} });
}

test("Escape closes an annotation card with no text and no attachment", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  sdk.click(paragraph);
  const textarea = sdk.card().querySelector("textarea");
  textarea.value = "   "; // whitespace-only counts as empty
  pressEscape(textarea);

  assert.equal(paragraph.style.outline, "", "the highlight is cleared, proving the card closed");
});

test("Escape during IME composition leaves an empty annotation card open", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  sdk.click(paragraph);
  const textarea = sdk.card().querySelector("textarea");
  const listener = textarea.listeners.find((entry) => entry.type === "keydown");
  listener.handler({ key: "Escape", isComposing: true, preventDefault() {} });

  assert.notEqual(paragraph.style.outline, "", "a composing Escape belongs to the IME, not the card");
});

test("the Enter that confirms an IME conversion in WebKit leaves the annotation card open", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  sdk.click(paragraph);
  const textarea = sdk.card().querySelector("textarea");
  textarea.value = "漢字";
  const listener = textarea.listeners.find((entry) => entry.type === "keydown");
  let prevented = false;
  // WebKit fires compositionend before this keydown, so only keyCode 229 marks it as the IME's.
  listener.handler({ key: "Enter", isComposing: false, keyCode: 229, preventDefault: () => (prevented = true) });

  assert.equal(prevented, false, "the IME keeps its Enter");
  assert.notEqual(paragraph.style.outline, "", "the card stays open");
});

test("Escape leaves an annotation card with typed text open and untouched", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  sdk.click(paragraph);
  const textarea = sdk.card().querySelector("textarea");
  textarea.value = "keep this note";
  pressEscape(textarea);

  assert.notEqual(paragraph.style.outline, "", "the card is still open, so the highlight remains");
  assert.equal(textarea.value, "keep this note", "Escape never discards the typed text");
});

test("Escape leaves an annotation card with an in-flight attachment open, even with no text", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  sdk.click(paragraph);
  const card = sdk.card();
  const attachInput = card.querySelector(".lavish-attach-input");
  // Never resolves - only the synchronous "uploading" status addFiles sets is needed here.
  attachInput.files = [{ name: "shot.png", type: "image/png", size: 10, arrayBuffer: () => new Promise(() => {}) }];
  const changeListener = attachInput.listeners.find((entry) => entry.type === "change");
  assert.ok(changeListener, "the attach input registers a change listener");
  changeListener.handler();

  pressEscape(card.querySelector("textarea"));

  assert.notEqual(
    paragraph.style.outline,
    "",
    "an attachment mid-upload is unsent content, so Escape must not close the card",
  );
});

// The chrome cannot see into this document, so a draft whose anchor is gone is only ever retired
// if the SDK says so. Silence left it to be retried against every later load.
test("the served SDK bundle reports a draft whose anchor the artifact no longer has", () => {
  const sdk = bootSdk();

  sdk.sendChromeMessage({
    type: "lavish:restoreReviewState",
    state: { card: { selector: "#hero", text: "needs a shorter headline" }, fields: [] },
  });

  // The load event proves the document parsed, not that it finished rendering, so nothing is
  // reported until the anchor has had time to appear.
  assert.equal(
    sdk.posted.some((message) => message.type === "lavish:reviewDraftUnrestorable"),
    false,
  );

  sdk.runTimers();
  const report = sdk.posted.at(-1);
  assert.equal(report.type, "lavish:reviewDraftUnrestorable");
  assert.equal(report.selector, "#hero");
  assert.equal(report.artifact_load_token, "load-token");
});

// A section this page builds in script, or a Mermaid diagram, is not in the document when it
// loads. Reporting that as a missing anchor is how a live draft gets thrown away.
test("the served SDK bundle restores a draft whose anchor arrives after the load", () => {
  const sdk = bootSdk();
  let late = null;
  sdk.setDocumentQuery((selector) => (selector === "#hero" ? late : null));

  sdk.sendChromeMessage({
    type: "lavish:restoreReviewState",
    state: { card: { selector: "#hero", text: "needs a shorter headline" }, fields: [] },
  });
  late = appendTo(sdk.body, cell("h1", "Headline"));
  sdk.runTimers();

  assert.equal(
    sdk.posted.some((message) => message.type === "lavish:reviewDraftUnrestorable"),
    false,
    "an anchor that arrived late is restored, not reported gone",
  );
  assert.equal(sdk.card().querySelector("textarea").value, "needs a shorter headline");
});

test("the served SDK bundle reports nothing when there is no draft to restore", () => {
  const sdk = bootSdk();
  const before = sdk.posted.length;

  sdk.sendChromeMessage({ type: "lavish:restoreReviewState", state: { card: null, fields: [] } });
  sdk.sendChromeMessage({ type: "lavish:restoreReviewState", state: { card: { selector: "#hero", text: "  " } } });
  sdk.runTimers();

  assert.equal(sdk.posted.length, before);
});

// `showAnnotationCard` closes whatever card is open before it draws, so a late restore landing on
// a card the user opened inside the settle window would delete text they are still typing - text
// no report has carried to the chrome yet.
test("the served SDK bundle leaves a card the user opened alone when the anchor arrives late", () => {
  const sdk = bootSdk();
  let late = null;
  sdk.setDocumentQuery((selector) => (selector === "#hero" ? late : null));

  sdk.sendChromeMessage({
    type: "lavish:restoreReviewState",
    state: { card: { selector: "#hero", text: "needs a shorter headline" }, fields: [] },
  });

  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.click(paragraph);
  sdk.card().querySelector("textarea").value = "typing something new";
  late = appendTo(sdk.body, cell("h1", "Headline"));
  sdk.runTimers();

  assert.equal(sdk.card().querySelector("textarea").value, "typing something new");
  // The draft is still stored on the chrome side, so a later load can try again; nothing here
  // claims the anchor is gone either.
  assert.equal(
    sdk.posted.some((message) => message.type === "lavish:reviewDraftUnrestorable"),
    false,
  );
});

// Cancelling a card reports `card: null`, which is what retires the stored draft on the chrome
// side. A late restore firing after that cancel would draw text the chrome no longer holds and
// report it back as a live draft, so the card the user dismissed reappears with someone else's
// text in it.
test("the served SDK bundle drops a late restore once the user has opened a card of their own", () => {
  const sdk = bootSdk();
  let late = null;
  sdk.setDocumentQuery((selector) => (selector === "#hero" ? late : null));

  sdk.sendChromeMessage({
    type: "lavish:restoreReviewState",
    state: { card: { selector: "#hero", text: "needs a shorter headline" }, fields: [] },
  });

  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.click(paragraph);
  sdk.card().querySelector(".lavish-cancel").onclick();
  const cardsAfterCancel = sdk.cards().length;

  late = appendTo(sdk.body, cell("h1", "Headline"));
  sdk.runTimers();

  assert.equal(sdk.cards().length, cardsAfterCancel, "the cancelled card is not replaced by a restored one");
  assert.notEqual(sdk.card().querySelector("textarea").value, "needs a shorter headline");
  assert.equal(
    sdk.posted.some((message) => message.type === "lavish:reviewDraftUnrestorable"),
    false,
  );
});

test("clicking an element with a queued note asks the chrome to edit it instead of opening a card", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.click(paragraph);
  const queued = sdk.queue("Reword this");
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  // The stub shadow root keeps closed cards, so a new card shows as a higher count.
  const cardsBefore = sdk.cards().length;

  sdk.click(paragraph);

  assert.equal(sdk.cards().length, cardsBefore);
  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, queued.prompt.selector);
  assert.equal(message.artifact_load_token, "load-token");
});

test("an element whose queued note left the queue opens a fresh card again", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.click(paragraph);
  const queued = sdk.queue("Reword this");
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [] });
  const cardsBefore = sdk.cards().length;

  sdk.click(paragraph);

  assert.equal(sdk.cards().length, cardsBefore + 1);
});

test("the chrome can hand an element click back for a fresh card", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.setDocumentQuery((selector) => (selector === "body > p" ? paragraph : null));

  sdk.sendChromeMessage({ type: "lavish:annotateElement", selector: "body > p" });

  assert.match(sdk.card().innerHTML, /Annotate &lt;p&gt;/);
});

// A Mermaid node as the SDK sees one: a `<g class="node">` inside an SVG Mermaid rendered.
function buildMermaidNode(sdk) {
  const svg = appendTo(sdk.body, createElement("svg"));
  svg.id = "mermaid-1";
  const node = appendTo(svg, createElement("g"));
  node.id = "flowchart-A-0";
  const matchesTag = node.matches;
  node.matches = (selectorList) =>
    String(selectorList)
      .split(",")
      .some((part) => part.trim() === "g.node") || matchesTag(selectorList);
  const label = appendTo(node, cell("span", "Start"));
  const shape = appendTo(node, createElement("rect"));
  return { label, shape };
}

test("a note queued from a diagram node's label opens again from the node's shape", () => {
  const sdk = bootSdk();
  const { label, shape } = buildMermaidNode(sdk);
  sdk.click(label);
  const queued = sdk.queue("Rename this step");
  sdk.sendChromeMessage({
    type: "lavish:queuedAnchors",
    selectors: [queued.prompt.selector, queued.prompt.target.selector],
  });
  const cardsBefore = sdk.cards().length;

  sdk.click(shape);

  assert.equal(sdk.cards().length, cardsBefore);
  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, queued.prompt.target.selector);
});

// The chrome hands a click on a node whose note is already sending back as `annotateElement` with
// the node's own selector, so a note can be queued from the `<g>` itself. A click on any of its
// shapes still finds that note: the node is one target however deep the click lands.
test("a note queued on a diagram node itself opens again from the node's shape", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const { label, shape } = buildMermaidNode(sdk);
  const node = label.parentElement;
  sdk.setDocumentQuery((selector) => (selector === "g#flowchart-A-0" ? node : null));
  sdk.sendChromeMessage({ type: "lavish:annotateElement", selector: "g#flowchart-A-0" });
  const queued = sdk.queue("Rename this step");
  assert.equal(queued.prompt.selector, queued.prompt.target.selector);
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(shape);

  assert.equal(sdk.cards().length, cardsBefore);
  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, queued.prompt.selector);
});

// Every note inside a diagram node also answers to the node's selector, and the chrome opens the
// newest note carrying the selector it is given. A click on an element with its own note must
// name that note's selector, not the node's, or it would open a later note on another shape.
test("a click inside a diagram node reopens the clicked element's own note before the node's", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const { label, shape } = buildMermaidNode(sdk);
  const otherShape = appendTo(label.parentElement, createElement("path"));
  const notes = [];
  for (const [element, text] of [
    [shape, "Recolour this box"],
    [label, "Rename this step"],
    [otherShape, "Thicken this border"],
  ]) {
    sdk.click(element);
    notes.push(sdk.queue(text).prompt);
  }
  sdk.sendChromeMessage({
    type: "lavish:queuedAnchors",
    selectors: [...new Set(notes.flatMap((prompt) => [prompt.selector, prompt.target.selector]))],
  });

  sdk.click(label);

  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, notes[1].selector);
});

test("a click inside a table cell opens only the note on the exact element clicked", () => {
  const sdk = bootSdk();
  const { evidence } = buildTable(sdk);
  const strong = appendTo(evidence, cell("strong", "Drive"));
  const em = appendTo(evidence, cell("em", "Cursor"));
  sdk.click(evidence);
  const cellNote = sdk.queue("Explain this cell");
  sdk.click(strong);
  const strongNote = sdk.queue("Explain this app");
  sdk.sendChromeMessage({
    type: "lavish:queuedAnchors",
    selectors: [cellNote.prompt.selector, strongNote.prompt.selector],
  });
  const cardsBefore = sdk.cards().length;

  sdk.click(em);

  assert.equal(sdk.cards().length, cardsBefore + 1);
  assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor");
});

// A `.mermaid` container holding `svg`, as mermaid.run leaves it mid-layout (`wrapped`), finished, or
// after a failed render (`errored`, an error drawing left in the wrapper). The stubs answer exactly the
// lookups the SDK's whiteboard embedding makes.
function mermaidDiagram({ wrapped = false, errored = false } = {}) {
  const container = createElement("pre");
  container.className = "mermaid";
  const matches = container.matches;
  container.matches = (selectorList) =>
    matches(selectorList) ||
    String(selectorList)
      .split(",")
      .some((part) => part.trim() === ".mermaid");
  container.inserted = [];
  container.insertAdjacentElement = (position, element) => container.inserted.push({ position, element });
  const svg = createElement("svg");
  svg.id = "mermaid-1";
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 });
  const errorIcon = errored ? createElement("path") : null;
  svg.querySelector = (selector) => (selector === ".error-icon" ? errorIcon : null);
  if (wrapped) {
    const wrapper = appendTo(container, createElement("div"));
    wrapper.id = `d${svg.id}`;
    appendTo(wrapper, svg);
  } else {
    appendTo(container, svg);
  }
  return { container, svg };
}

test("the served SDK leaves a Mermaid diagram alone while Mermaid is still laying it out", () => {
  const { container, svg } = mermaidDiagram({ wrapped: true });
  bootSdk({ mermaidSvgs: [svg], mermaidContainers: [container] });
  assert.notEqual(container.style.display, "none", "the container was hidden mid-render");
  assert.equal(container.inserted.length, 0, "a whiteboard was embedded over an unfinished render");
});

test("the served SDK embeds the whiteboard once Mermaid has placed the finished diagram", () => {
  const { container, svg } = mermaidDiagram();
  bootSdk({ mermaidSvgs: [svg], mermaidContainers: [container] });
  assert.equal(container.style.display, "none");
  assert.equal(container.inserted.length, 1);
  assert.equal(container.inserted[0].position, "afterend");
  assert.match(
    container.inserted[0].element.getAttribute("src") || container.inserted[0].element.src,
    /^\/whiteboard-frame\?/,
  );
});

test("the served SDK still embeds the whiteboard over an error drawing a failed render left behind", () => {
  const { container, svg } = mermaidDiagram({ wrapped: true, errored: true });
  bootSdk({ mermaidSvgs: [svg], mermaidContainers: [container] });
  assert.equal(container.style.display, "none");
  assert.equal(container.inserted.length, 1);
});

// In annotate mode a plain click on a link annotates it, so Ctrl-click (Cmd-click on macOS) is the
// way to follow the link without leaving annotate mode: the SDK steps aside and the browser opens it.
function buildLink(sdk) {
  const link = appendTo(sdk.body, cell("a", "Read the spec"));
  link.setAttribute("href", "https://example.com/spec");
  const inner = appendTo(link, cell("span", "spec"));
  return { link, inner };
}

// The follow modifier is the platform's own: Cmd on macOS, Ctrl elsewhere. Meta on Linux/Windows
// is the Super/Windows key, which is not a link-follow gesture there, so it annotates like a plain click.
for (const [platform, modifier] of [
  ["MacIntel", "metaKey"],
  ["Linux x86_64", "ctrlKey"],
  ["Win32", "ctrlKey"],
]) {
  test(`${modifier}-click on a link on ${platform} follows the link instead of annotating`, () => {
    const sdk = bootSdk({ platform });
    const { link, inner } = buildLink(sdk);

    for (const target of [link, inner]) {
      const event = sdk.click(target, { [modifier]: true });
      assert.equal(event.defaultPrevented, false, "the browser's own link handling runs");
    }
    assert.equal(sdk.cards().length, 0);
  });
}

for (const [platform, modifier] of [
  ["Linux x86_64", "metaKey"],
  ["Win32", "metaKey"],
  ["MacIntel", "ctrlKey"],
]) {
  test(`${modifier}-click on a link on ${platform} annotates like a plain click`, () => {
    const sdk = bootSdk({ platform });
    const { link } = buildLink(sdk);

    const event = sdk.click(link, { [modifier]: true });

    assert.equal(event.defaultPrevented, true, "the SDK keeps the frame from navigating");
    assert.match(sdk.card().innerHTML, /Annotate &lt;a&gt;/);
  });
}

test("a plain click on a link in annotate mode still opens an annotation card", () => {
  const sdk = bootSdk();
  const { link } = buildLink(sdk);

  const event = sdk.click(link);

  assert.equal(event.defaultPrevented, true);
  assert.match(sdk.card().innerHTML, /Annotate &lt;a&gt;/);
});

test("a modified click on something that is not a link still annotates", () => {
  const sdk = bootSdk();
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));

  const event = sdk.click(paragraph, { ctrlKey: true });

  assert.equal(event.defaultPrevented, true);
  assert.match(sdk.card().innerHTML, /Annotate &lt;p&gt;/);
});

test("Ctrl-click follows a link even when the link already has a queued note", () => {
  const sdk = bootSdk();
  const { link } = buildLink(sdk);
  sdk.click(link);
  const queued = sdk.queue("Is this the right spec?");
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  const postedBefore = sdk.posted.length;

  const event = sdk.click(link, { ctrlKey: true });

  assert.equal(event.defaultPrevented, false);
  assert.equal(
    sdk.posted.slice(postedBefore).some((message) => message.type === "lavish:editQueuedAnchor"),
    false,
  );
});

test("Ctrl-click on a link after a text selection does not eat the next plain click", () => {
  const sdk = bootSdk();
  const { link } = buildLink(sdk);
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.selectText(paragraph, "prose");
  assert.match(sdk.card().innerHTML, /Annotate text/, "the selection opens a text annotation card");

  const followed = sdk.click(link, { ctrlKey: true });
  assert.equal(followed.defaultPrevented, false);

  sdk.click(paragraph);

  assert.match(sdk.card().innerHTML, /Annotate &lt;p&gt;/);
});

// #445: two structurally identical elements deeper than five levels used to share one selector,
// so clicking the second reopened the first one's queued note.
test("structurally identical deep elements get distinct selectors and their own notes", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const images = [];
  for (let index = 0; index < 2; index += 1) {
    let node = appendTo(sdk.body, createElement("section"));
    for (let depth = 0; depth < 4; depth += 1) node = appendTo(node, createElement("div"));
    images.push(appendTo(node, createElement("img")));
  }

  sdk.click(images[0]);
  const first = sdk.queue("Swap this photo");
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [first.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(images[1]);

  assert.equal(sdk.cards().length, cardsBefore + 1, "the second image opens a fresh card");
  assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor");
  const second = sdk.queue("Crop this one");
  assert.notEqual(second.prompt.selector, first.prompt.selector);
  assert.deepEqual(queryChildChain(sdk.body.parentElement, first.prompt.selector), [images[0]]);
  assert.deepEqual(queryChildChain(sdk.body.parentElement, second.prompt.selector), [images[1]]);
});

// An id only stops the climb when it names one element: generated pages repeat ids.
test("a repeated id does not stop the selector climb", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const images = [];
  for (let index = 0; index < 2; index += 1) {
    const section = appendTo(sdk.body, createElement("section"));
    const card = appendTo(section, createElement("div"));
    card.id = "card";
    images.push(appendTo(card, createElement("img")));
  }

  sdk.click(images[0]);
  const first = sdk.queue("Swap this photo");
  sdk.click(images[1]);
  const second = sdk.queue("Crop this one");

  assert.notEqual(second.prompt.selector, first.prompt.selector);
  assert.deepEqual(queryChildChain(sdk.body.parentElement, first.prompt.selector), [images[0]]);
  assert.deepEqual(queryChildChain(sdk.body.parentElement, second.prompt.selector), [images[1]]);
});

// A chain that matches nothing in the document (here a detached subtree) is not unique either.
test("a selector matching no element keeps climbing", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const detached = createElement("main");
  const images = [];
  for (let index = 0; index < 2; index += 1) {
    let node = appendTo(detached, createElement("section"));
    for (let depth = 0; depth < 4; depth += 1) node = appendTo(node, createElement("div"));
    images.push(appendTo(node, createElement("img")));
  }

  sdk.click(images[0]);
  const first = sdk.queue("Swap this photo");
  sdk.click(images[1]);
  const second = sdk.queue("Crop this one");

  assert.notEqual(second.prompt.selector, first.prompt.selector);
});

// In an HTML document a type selector matches an SVG element only in its own case, so a chain
// through `<foreignObject>` (Mermaid wraps every node label in one) must keep that case to name
// anything. The stubbed query below answers the way a browser does for the lowercased tag.
test("a selector through an SVG foreignObject keeps its case and names the clicked element", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const svg = appendTo(appendTo(sdk.body, createElement("section")), createElement("svg"));
  const foreignObject = appendTo(svg, createElement("foreignObject"));
  foreignObject.localName = "foreignObject";
  const label = appendTo(
    appendTo(appendTo(foreignObject, createElement("div")), createElement("p")),
    createElement("span"),
  );
  const query = sdk.document.querySelectorAll;
  sdk.document.querySelectorAll = (selector) => (String(selector).includes("foreignobject") ? [] : query(selector));

  sdk.click(label);
  const queued = sdk.queue("Rename this step");

  assert.deepEqual(sdk.document.querySelectorAll(queued.prompt.selector), [label]);
});

// A queued note made before a structurally identical branch appeared must still
// reopen when its element is clicked, though that element's fresh selector is now longer.
test("a queued note reopens after an identical branch is added beside it", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const build = () => {
    let node = appendTo(sdk.body, createElement("section"));
    for (let depth = 0; depth < 4; depth += 1) node = appendTo(node, createElement("div"));
    return appendTo(node, createElement("img"));
  };
  const original = build();
  sdk.click(original);
  const queued = sdk.queue("Swap this photo");
  const twin = build();
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(original);

  assert.equal(sdk.cards().length, cardsBefore);
  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, queued.prompt.selector);

  // The new twin is not the element the note resolves to, so it opens a fresh card.
  sdk.click(twin);
  assert.equal(sdk.cards().length, cardsBefore + 1);
});

// `snapshot()` reads only uid/tag/text, so it must not build selectors, whose
// uniqueness checks query the whole document once per element.
test("snapshot does not query the document for selector uniqueness", () => {
  const sdk = bootSdk({ structuralQueries: true });
  for (let index = 0; index < 3; index += 1) {
    let node = appendTo(sdk.body, createElement("section"));
    for (let depth = 0; depth < 4; depth += 1) node = appendTo(node, createElement("div"));
  }
  // The stub Element class matches nothing; let snapshot()'s walk see the stub elements.
  Object.defineProperty(sdk.Element, Symbol.hasInstance, { value: (value) => Boolean(value?.tagName) });
  const queries = [];
  const realQuery = sdk.document.querySelectorAll;
  sdk.document.querySelectorAll = (selector) => {
    queries.push(selector);
    return realQuery(selector);
  };

  sdk.sendChromeMessage({ type: "lavish:requestSnapshot", snapshot_request_id: "s-1" });

  const response = sdk.posted.at(-1);
  assert.equal(response.type, "lavish:snapshot");
  assert.match(response.snapshot, /section/);
  assert.deepEqual(queries, []);
});

// An identical branch inserted *before* the annotated one makes the queued selector's
// first match the new copy. The note must still follow the element it was queued from.
test("a queued note follows its element when an identical branch is inserted before it", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const build = () => {
    const section = appendTo(sdk.body, createElement("section"));
    let node = section;
    for (let depth = 0; depth < 4; depth += 1) node = appendTo(node, createElement("div"));
    return { section, img: appendTo(node, createElement("img")) };
  };
  const original = build().img;
  sdk.click(original);
  const queued = sdk.queue("Swap this photo");
  const copy = build();
  sdk.body.children.splice(sdk.body.children.indexOf(copy.section), 1);
  sdk.body.children.unshift(copy.section);
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(copy.img);
  assert.equal(sdk.cards().length, cardsBefore + 1);
  assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor");

  sdk.click(original);
  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, queued.prompt.selector);
});

// Two notes on one element whose selector changed between them: the chrome lists selectors oldest
// note first and opens the newest note carrying the selector it gets, so a click must name the
// newer note's selector, as it did when the click sent the element's fresh selector.
test("a click reopens the newer of two notes queued on one element whose selector changed", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.api.queuePrompt("Reword this", { element: paragraph, queueKey: "" });
  const older = sdk.posted.at(-1).prompt;
  const inserted = cell("p", "Inserted above");
  inserted.parentElement = sdk.body;
  sdk.body.children.unshift(inserted);
  sdk.api.queuePrompt("Shorten this", { element: paragraph, queueKey: "" });
  const newer = sdk.posted.at(-1).prompt;
  assert.notEqual(newer.selector, older.selector);
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [older.selector, newer.selector] });

  sdk.click(paragraph);

  const message = sdk.posted.at(-1);
  assert.equal(message.type, "lavish:editQueuedAnchor");
  assert.equal(message.selector, newer.selector);
});

// A note the chrome cannot open (it is Sending) answers the reopen click with
// `lavish:annotateElement` and the note's stored selector. The fresh card must open on the
// element the note was queued from, not on the inserted copy that selector now matches first.
test("a fresh card for a note that cannot open lands on its element, not the copy its selector now names first", () => {
  const sdk = bootSdk({ structuralQueries: true });
  sdk.setDocumentQuery((selector) => queryChildChain(sdk.body.parentElement, selector)[0] ?? null);
  const build = () => {
    const section = appendTo(sdk.body, createElement("section"));
    let node = section;
    for (let depth = 0; depth < 4; depth += 1) node = appendTo(node, createElement("div"));
    return { section, img: appendTo(node, createElement("img")) };
  };
  const original = build().img;
  sdk.click(original);
  const queued = sdk.queue("Swap this photo");
  const copy = build();
  sdk.body.children.splice(sdk.body.children.indexOf(copy.section), 1);
  sdk.body.children.unshift(copy.section);
  assert.equal(queryChildChain(sdk.body.parentElement, queued.prompt.selector)[0], copy.img);

  sdk.sendChromeMessage({ type: "lavish:annotateElement", selector: queued.prompt.selector });
  const fresh = sdk.queue("Crop this one");

  assert.deepEqual(queryChildChain(sdk.body.parentElement, fresh.prompt.selector), [original]);
});

// After a reload the frame has no record of which element a note came from, so the note falls
// back to its selector and the element that selector names reopens it.
test("after a reload a queued note reopens on the element its selector names", () => {
  const before = bootSdk({ structuralQueries: true });
  before.click(appendTo(before.body, cell("p", "Just prose")));
  const queued = before.queue("Reword this");
  const sdk = bootSdk({ structuralQueries: true });
  const reloaded = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(reloaded);

  assert.equal(sdk.cards().length, cardsBefore);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
  assert.equal(sdk.posted.at(-1).selector, queued.prompt.selector);
});

// After a reload the stored selector may be written differently from the selector the page now
// builds for the same element. It still reopens the note when it names that one element alone.
test("after a reload a queued selector that names only the clicked element reopens its note", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: ["body > p"] });
  const cardsBefore = sdk.cards().length;

  sdk.click(paragraph);

  assert.equal(sdk.cards().length, cardsBefore);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
  assert.equal(sdk.posted.at(-1).selector, "body > p");
});

// LAVISH-FORK: the chrome also names the tag and text each queued note's element had, so a selector
// that a reload moved onto a neighbour does not hand it the note.
function reloadCards(titles) {
  const sdk = bootSdk({ structuralQueries: true });
  const headings = titles.map((title) => appendTo(appendTo(sdk.body, createElement("section")), cell("h2", title)));
  return { sdk, headings };
}

function announceNote(sdk, selector, { tag = "h2", text = "Beta" } = {}) {
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [selector], elements: [{ selector, tag, text }] });
}

for (const { label, selector } of [
  { label: "the selector the page builds", selector: "html > body > section:nth-of-type(2) > h2" },
  { label: "a selector written differently", selector: "body > section:nth-of-type(2) > h2" },
]) {
  test(`after a reload a card added above does not hand its neighbour the note: ${label}`, () => {
    const { sdk, headings } = reloadCards(["New", "Alpha", "Beta", "Gamma"]);
    announceNote(sdk, selector);
    const cardsBefore = sdk.cards().length;

    sdk.click(headings[1]);

    assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor", "Alpha reopened the note on Beta");
    assert.equal(sdk.cards().length, cardsBefore + 1);
  });
}

test("after a reload a note still reopens on its own element when that was reworded", () => {
  const { sdk, headings } = reloadCards(["Alpha", "Beta, reworded", "Gamma"]);
  // A contents link that kept the old title is not the heading.
  appendTo(sdk.body, cell("a", "Beta"));
  const selector = "html > body > section:nth-of-type(2) > h2";
  announceNote(sdk, selector);
  const cardsBefore = sdk.cards().length;

  sdk.click(headings[1]);

  assert.equal(sdk.cards().length, cardsBefore);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
  assert.equal(sdk.posted.at(-1).selector, selector);
});

// The neighbour's own note takes the same selector string, and the page remembers the neighbour under
// it. With that note removed, the chrome names the older note there again.
test("a note removed from the neighbour does not leave it the older note on the same selector", () => {
  const { sdk, headings } = reloadCards(["New", "Alpha", "Beta", "Gamma"]);
  const selector = "html > body > section:nth-of-type(2) > h2";
  announceNote(sdk, selector);
  sdk.click(headings[1]);
  assert.equal(sdk.queue("about alpha").prompt.selector, selector);
  announceNote(sdk, selector, { text: "Alpha" });
  sdk.click(headings[1]);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor", "its own note reopens");

  announceNote(sdk, selector);
  const cardsBefore = sdk.cards().length;
  sdk.click(headings[1]);

  assert.equal(sdk.cards().length, cardsBefore + 1, "Alpha reopened the note on Beta");
});

// The chrome hands a click back when the note is already Sending. The card then belongs on the element
// that was clicked, not on the neighbour still remembered under its selector.
test("a click handed back opens the card on the note's element, not on a remembered neighbour", () => {
  const { sdk, headings } = reloadCards(["New", "Alpha", "Beta", "Gamma"]);
  const selector = "html > body > section:nth-of-type(2) > h2";
  sdk.setDocumentQuery((query) => queryChildChain(sdk.body.parentElement, query)[0] || null);
  announceNote(sdk, selector);
  sdk.click(headings[1]);
  sdk.queue("about alpha");
  announceNote(sdk, selector);
  headings[0].parentElement.remove();
  sdk.click(headings[2]);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor", "Beta has its selector back");

  sdk.sendChromeMessage({ type: "lavish:annotateElement", selector });

  assert.equal(sdk.queue("one more thing").prompt.text, "Beta");
});

// For an element without text the prompt carries the text of whatever has focus, which can be the page's.
test("an element without text keeps its note in the page that queued it", () => {
  const { sdk, headings } = reloadCards(["Alpha", "", "Gamma"]);
  sdk.click(headings[1]);
  const { selector } = sdk.queue("add a title").prompt;
  const added = createElement("section");
  added.parentElement = sdk.body;
  sdk.body.children.unshift(added);
  announceNote(sdk, selector, { text: "Alpha Gamma" });
  const cardsBefore = sdk.cards().length;

  sdk.click(headings[1]);

  assert.equal(sdk.cards().length, cardsBefore);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
});

// Known limit: with the old text on another element of the same tag, a reworded element looks like a
// neighbour. The click opens a fresh card, and the note stays in the queue.
test("after a reload a reworded element gets a fresh card while another one has its old text", () => {
  const { sdk, headings } = reloadCards(["Beta", "Done", "Beta"]);
  announceNote(sdk, "html > body > section:nth-of-type(2) > h2");
  const cardsBefore = sdk.cards().length;

  sdk.click(headings[1]);

  assert.equal(sdk.cards().length, cardsBefore + 1);
});

// Many cells say "Yes": another element with the note's text is no sign of a move while the
// clicked one still has it too.
test("after a reload a note reopens on its unchanged element though others have the same text", () => {
  const { sdk, headings } = reloadCards(["Beta", "Beta", "Beta"]);
  announceNote(sdk, "html > body > section:nth-of-type(2) > h2");
  const cardsBefore = sdk.cards().length;

  sdk.click(headings[1]);

  assert.equal(sdk.cards().length, cardsBefore);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
});

// An image has no text, and every other image would match that.
test("after a reload a note on an element without text goes by its selector alone", () => {
  const { sdk, headings } = reloadCards(["", "Captioned", ""]);
  announceNote(sdk, "html > body > section:nth-of-type(2) > h2", { text: "" });
  const cardsBefore = sdk.cards().length;

  sdk.click(headings[1]);

  assert.equal(sdk.cards().length, cardsBefore);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
});

// A text note is about the words, so no click reopens it, and it must not take over an element
// note's selector string either. After a reorder hands that string to another element, a text note
// queued inside that element would otherwise make a click there reopen the other element's note.
test("a text note queued inside an element does not make a click there reopen another element's note", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const moved = appendTo(sdk.body, cell("p", "First"));
  const other = appendTo(sdk.body, cell("p", "Second"));
  sdk.click(moved);
  const elementNote = sdk.queue("Reword this");
  sdk.body.children.reverse();
  sdk.selectText(other, "Second");
  // The drag-select's own click, which the SDK swallows.
  sdk.click(other);
  sdk.queue("Fix this wording");
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [elementNote.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(other);

  assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor", "the text note reopened another element's note");
  assert.equal(sdk.cards().length, cardsBefore + 1);
});

// Once a queued note's element is removed from the page, a different element that
// now matches its stored selector must not reopen that note; it opens a fresh card instead.
test("a queued note whose element was removed does not reopen on the element now matching its selector", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const paragraph = appendTo(sdk.body, cell("p", "Just prose"));
  sdk.click(paragraph);
  const queued = sdk.queue("Reword this");
  paragraph.isConnected = false;
  sdk.body.children.splice(sdk.body.children.indexOf(paragraph), 1);
  const other = appendTo(sdk.body, cell("p", "Other text"));
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  const cardsBefore = sdk.cards().length;

  sdk.click(other);

  assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor", "another element reopened the note");
  assert.equal(sdk.cards().length, cardsBefore + 1);
});

// After a reload the page has no record of which element a note came from, so its selector only
// reopens it when that selector names exactly one element, the one clicked.
test("after a reload a queued selector reopens its note only when it names exactly the clicked element", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const first = appendTo(sdk.body, cell("p", "Just prose"));
  appendTo(sdk.body, cell("p", "Just prose"));
  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: ["body > p"] });
  const cardsBefore = sdk.cards().length;

  sdk.click(first);

  assert.notEqual(sdk.posted.at(-1)?.type, "lavish:editQueuedAnchor", "an ambiguous selector reopened the note");
  assert.equal(sdk.cards().length, cardsBefore + 1);
});

// Deep repeated structure can climb past 300 chars. The queued prompt keeps the whole
// selector, it still names only the clicked element, and a click on it reopens the note.
test("a selector longer than 300 chars is queued whole and still reopens its note", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const images = [];
  for (let index = 0; index < 2; index += 1) {
    let node = appendTo(sdk.body, createElement("section"));
    for (let depth = 0; depth < 60; depth += 1) node = appendTo(node, createElement("div"));
    images.push(appendTo(node, createElement("img")));
  }
  sdk.click(images[1]);
  const queued = sdk.queue("Swap this photo");

  assert.ok(queued.prompt.selector.length > 300, `selector is ${queued.prompt.selector.length} chars`);
  assert.deepEqual(queryChildChain(sdk.body.parentElement, queued.prompt.selector), [images[1]]);

  sdk.sendChromeMessage({ type: "lavish:queuedAnchors", selectors: [queued.prompt.selector] });
  sdk.click(images[1]);
  assert.equal(sdk.posted.at(-1).type, "lavish:editQueuedAnchor");
  assert.equal(sdk.posted.at(-1).selector, queued.prompt.selector);
});

// LAVISH-FORK: a table cell's target carries the cell's own selector, which the agent runs like the
// prompt's. Two identical tables a few levels down already pass 240 chars, and a cut selector names
// no element.
test("a deep table cell's target selector still names that cell", () => {
  const sdk = bootSdk({ structuralQueries: true });
  const cells = [];
  for (let copy = 0; copy < 2; copy += 1) {
    let node = appendTo(sdk.body, createElement("section"));
    for (let depth = 0; depth < 8; depth += 1) {
      appendTo(node, createElement("div"));
      node = appendTo(node, createElement("div"));
    }
    const body = appendTo(appendTo(node, createElement("table")), createElement("tbody"));
    for (let index = 0; index < 2; index += 1) {
      const row = appendTo(body, createElement("tr"));
      appendTo(row, cell("td", "Seats"));
      cells.push(appendTo(row, cell("td", "Three")));
    }
  }
  sdk.click(cells[3]);
  const { target } = sdk.queue("Say how many").prompt;

  assert.equal(target.type, "table-cell");
  assert.ok(target.selector.length > 240, `selector is ${target.selector.length} chars`);
  assert.deepEqual(queryChildChain(sdk.body.parentElement, target.selector), [cells[3]]);
});

// A Mermaid node's target carries its own selector, so snapshot() must not build
// that one either; tag and text still come from the node.
test("snapshot does not query the document for a diagram node's selector", () => {
  const sdk = bootSdk({ structuralQueries: true });
  buildMermaidNode(sdk);
  Object.defineProperty(sdk.Element, Symbol.hasInstance, { value: (value) => Boolean(value?.tagName) });
  const queries = [];
  const realQuery = sdk.document.querySelectorAll;
  sdk.document.querySelectorAll = (selector) => {
    queries.push(selector);
    return realQuery(selector);
  };

  sdk.sendChromeMessage({ type: "lavish:requestSnapshot", snapshot_request_id: "s-1" });

  const response = sdk.posted.at(-1);
  assert.equal(response.type, "lavish:snapshot");
  assert.match(response.snapshot, /mermaid-node/);
  assert.match(response.snapshot, /Start/);
  assert.deepEqual(queries, []);
});

test("setDocumentMeta posts the title and icon the page asked for, stamped with the load token", () => {
  const sdk = bootSdk();
  sdk.api.setDocumentMeta({ title: "(1) Board", icon: "data:image/svg+xml,<svg/>" });
  const message = sdk.posted.find((entry) => entry.type === "lavish:documentMeta");
  assert.deepEqual(
    { ...message },
    {
      type: "lavish:documentMeta",
      title: "(1) Board",
      icon: "data:image/svg+xml,<svg/>",
      artifact_load_token: "load-token",
    },
  );
});

test("setDocumentMeta forwards null to restore, omits unset fields and drops non-strings", () => {
  const sdk = bootSdk();
  sdk.api.setDocumentMeta({ title: null });
  sdk.api.setDocumentMeta({ icon: 42, title: { toString: () => "x" } });
  sdk.api.setDocumentMeta();
  const messages = sdk.posted.filter((entry) => entry.type === "lavish:documentMeta");
  assert.deepEqual(
    messages.map((entry) => JSON.parse(JSON.stringify({ title: entry.title, icon: entry.icon }))),
    [{ title: null }, {}, {}],
  );
});

// Element text is cut to a fixed length for the snapshot. Cutting by UTF-16 code units can split an
// emoji, leaving a lone surrogate that strict JSON readers of state.json reject.
test("snapshot truncation never splits a surrogate pair", () => {
  const sdk = bootSdk();
  const heading = appendTo(sdk.body, createElement("h1"));
  heading.textContent = `${"x".repeat(79)}\u{1F327}\uFE0F rain`;
  Object.defineProperty(sdk.Element, Symbol.hasInstance, { value: (value) => Boolean(value?.tagName) });

  sdk.sendChromeMessage({ type: "lavish:requestSnapshot", snapshot_request_id: "s-1" });

  const response = sdk.posted.at(-1);
  assert.equal(response.type, "lavish:snapshot");
  assert.equal(response.snapshot.isWellFormed(), true);
  assert.match(response.snapshot, /"x{79}"/);
});
