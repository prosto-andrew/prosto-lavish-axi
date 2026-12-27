> ## Hardened fork - not upstream lavish-axi
>
> This fork is upstream **v0.1.104** with five capabilities removed **at source level**,
> for private use on trusted machines. It is not a drop-in replacement for the published
> package and is not meant to be published to npm.
>
> The hardening lives on `main`, so a plain `git clone` gets the safe build - there is no
> branch to remember and no way to end up on an unhardened checkout by accident.
>
> | Removed                          | Where                                                                                                                     |
> | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
> | Telemetry                        | `src/telemetry.js` - `resolveTelemetryConfig()` always returns disabled; the analytics host is gone.                      |
> | Publishing to a third-party host | The `share` command, `POST /api/:key/share`, the browser "Publish link" action, and the ht-ml.app client.                 |
> | Tailnet / LAN binding            | `resolveListenHosts()` returns `127.0.0.1` only; `detectTailscale()` never runs the binary. `LAVISH_AXI_HOST` is ignored. |
> | `setup hooks` / `setup plugin`   | No persistent SessionStart hooks, no agent-plugin registration.                                                           |
> | CDN asset loading                | Tailwind, DaisyUI and Mermaid are served by the local server; Mermaid is vendored at build time.                          |
>
> Two later upstream additions were not taken when merging 0.1.82: the opt-in Herdr chime
> (0.1.74), which spawned a `herdr` binary from `PATH`, and multi-address serving (0.1.78):
> `server --also-listen` is refused and the CLI looks for a running server on loopback only.
>
> The 0.1.87 merge did not take upstream's adoption of a running server newer than the CLI (#416):
> `lavish-safe` keeps a running server only when it is this very build, so it still replaces a
> running server of any other version or build, newer included.
>
> The 0.1.94 merge did not take upstream's own collapsible conversation sidebar (#462): this build
> keeps its own desktop Conversation button beside Annotate, whose hidden state is kept per tab and
> per artifact and which brings the panel back for a note edit, a send hint, or a banner.
>
> The browser-side policy pins every fetch and frame navigation to the local server but cannot
> stop WebRTC; see [What still touches the network](hardening/SETUP.md#what-still-touches-the-network).
> [Who it protects against](hardening/SETUP.md#who-it-protects-against) says what the hardening
> covers: web pages in your browser and other servers on the port, not other programs or users on
> this machine.
>
> The agent-facing help text (`--help`, `design`, `playbook`) was rewritten to match, so
> nothing instructs an agent to publish, install hooks, or fetch from a CDN.
>
> **Install:** [`hardening/INSTALL-WSL.md`](hardening/INSTALL-WSL.md) -
> [`hardening/INSTALL-WINDOWS.md`](hardening/INSTALL-WINDOWS.md) -
> overview in [`hardening/SETUP.md`](hardening/SETUP.md)
>
> **Verify any checkout:** `npx --yes pnpm@11.1.1 install --frozen-lockfile && node verify-hardening.mjs`
> -> _All 31 checks passed._ The install uses the committed `pnpm-lock.yaml`, so every machine
> gets the exact dependency tree CI tested. The launchers run the same checks before every
> start and refuse to run a build that fails any of them, including one not rebuilt after a `git pull`.
>
> **Newer upstream releases are merged, not re-patched.** A newer upstream is merged into this
> tree and audited; the version pinned in `verify-hardening.mjs` is bumped only once every
> check passes again.
>
> Run it only through `./lavish-safe` (or `lavish-safe.cmd`), never `npx lavish-axi`, which
> would fetch the unhardened package.
>
> **See exactly what was changed** - GitHub's "compare" against the upstream repo shows it,
> or locally:
>
> ```
> git remote add upstream https://github.com/kunchenguid/lavish-axi.git
> git fetch upstream
> git diff upstream/main..main
> ```

---

<h1 align="center">lavish-axi</h1>
<p align="center">
  <a href="https://github.com/prosto-andrew/prosto-lavish-axi/actions/workflows/ci.yml"
    ><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/prosto-andrew/prosto-lavish-axi/ci.yml?branch=main&style=flat-square&label=ci"
  /></a>
  <a href="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square"
    ><img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square"
  /></a>
</p>

<p align="center">A hardened fork of <a href="https://github.com/kunchenguid/lavish-axi">kunchenguid/lavish-axi</a> by Kun Chen.</p>

<h3 align="center">For when a rich editor is not rich enough.</h3>

HTML is the new markdown. Lavish is the new editor for your HTML artifacts.

Agents are good at producing rich HTML artifacts, but the human-agent collaboration loop on such artifacts is lacking and falls back into screenshots and long responses for “tell me what to change.”
That loses the thing HTML is best at: interactivity.

Lavish Editor opens agent-generated HTML files in a local browser, lets you pinpoint elements and selected text, edit diagrams your agent authored as Mermaid whiteboards, and send feedback to the agent to address.

- **Local-first** - Review local HTML artifacts with a local CLI and no cloud dependency. This build has no publishing, telemetry, or CDN path at all.
- **Human-AI collaboration** - Annotate elements and selected text ranges, edit Mermaid whiteboard diagrams, and send messages to the agent without leaving Lavish Editor.
- **Battery included** - Lavish Editor teaches your agent good visualization for common use cases such as product or technical plans, design explorations and more out of the box.

Lavish Editor is an [AXI](https://axi.md), which means -

- Once this build is installed, it's just a CLI any capable agent runs through `lavish-safe`.
- It's optimized for agent ergonomics. TOON output, long polling, and contextual disclosure making it highly token efficient.
- The skill below only handles discovery; agents learn to use the AXI by using it.

## Quick Start

There is no package to install: this build runs from its own checkout. Set it up once by following [`hardening/INSTALL-WINDOWS.md`](hardening/INSTALL-WINDOWS.md) or [`hardening/INSTALL-WSL.md`](hardening/INSTALL-WSL.md) (overview in [`hardening/SETUP.md`](hardening/SETUP.md)):

1. Clone this fork and build it from the committed lockfile: `npx --yes pnpm@11.1.1 install --frozen-lockfile`.
2. Verify it: `node verify-hardening.mjs` must report that every check passed.
3. Put the `lavish-safe` launcher (`lavish-safe.cmd` on Windows) on `PATH`. It runs the same checks before every start and refuses a build that fails any of them.
4. Copy `skills/lavish/SKILL.md` into your agent's skills directory (for Claude Code, `~/.claude/skills/lavish/`), replacing any upstream `lavish` skill.

The skill tells your agent to run Lavish only as `lavish-safe`, and never through a package runner or a global install, either of which would fetch the unhardened upstream package.
It stays a short stub that sends the agent to `lavish-safe --help`, `reply --help`, `design`, and `playbook` for current instructions, so it cannot go stale against this build.
Its frontmatter also includes Hermes Agent metadata, so Hermes-compatible harnesses can categorize and surface it as a first-class productivity skill.

Then, in agents that expose skills as slash commands (Claude Code, for example), invoke it directly:

```
/lavish let's discuss our plan here
```

Or just ask for anything that is easier to grasp visually - a plan, comparison, diagram, table, code view, or report - and the agent loads the skill on its own when it recognizes the task.

## How It Works

```
┌───────────────┐
│ Agent writes  │
│ artifact.html │
└───────┬───────┘
        ▼
┌─────────────────────────┐
│ lavish-safe <file_path> │
│ opens local browser UI  │
└───────┬─────────────────┘
        ▼
┌─────────────────────────┐
│ Human annotates text    │
│ or elements, sends      │
│ chat, or queues layout  │
│ issues from the inbox   │
└───────┬─────────────────┘
        ▼
┌─────────────────────────┐
│ lavish-safe poll waits  │
│ and returns prompts     │
│ the user queued         │
└─────────────────────────┘
```

- **File-path identity** - Sessions are keyed by the canonical HTML file path, so agents do not need opaque IDs.
- **Portable artifacts** - The artifact runs in a sandboxed iframe while Lavish injects a small SDK for annotations, snapshots, feedback controls, and render-time layout checks.
  Author-defined links and popups can open in top-level tabs, while artifact documents remain sandboxed without same-origin access.
  Lavish does not inject any design system: what the iframe shows is the saved file plus the SDK tag.
  The optional local design snippet (Tailwind CSS v4 browser runtime plus DaisyUI v5) and the whiteboard (Mermaid) snippet load from this machine's Lavish server by root paths (`/design/...`), so an artifact that uses them renders fully only inside a Lavish review. Opened directly from disk, it loses that styling and shows each Mermaid diagram as its source text; `lavish-safe export` brings the styling along but not Mermaid (see **Export**). An artifact that uses only its own relative assets renders the same either way.
  Run `lavish-safe design` for the single source of agent-facing design guidance, including both snippets.
- **Self-paint warning** - `lavish-safe <html-file>` and `export` run a render-free check for artifacts missing an explicit page background and return a one-line `self_paint_warning`.
  The check fails open - any stylesheet link, `@import`, Tailwind runtime script, `color-scheme`, or `html`/`body`/`:root` background signal suppresses it - and it never blocks the open.
- **Open-time layout gate** - The browser chrome masks an artifact only while the real in-iframe audit waits for fonts and final geometry.
  The first completed client-side check reveals the artifact, whatever it found and even if reporting that check to the server fails; the gate never holds the review hostage waiting for a repair or a network round-trip.
  The user can click **Show anyway**, and a bounded safety timeout fails open from every gate state.
  If the review cannot load at all - the chrome's own script never runs, or the server does not answer the artifact's load request after several retries - the mask names the problem and offers **Check and reload** without removing the independent **Show anyway** escape.
  A review already loaded in another browser tab is named the same way, with a **Take over here** button that loads the artifact in the current tab, because Lavish loads an artifact in one tab at a time. The takeover warning reads "Unsent answers stay in the tab or window where you entered them; taking over in another window does not bring them along."
- **Layout issues inbox** - Detection is passive. After fonts and finite animations settle, the injected SDK confirms severe failures from direct rendered evidence such as materially escaped meaningful content or required controls, clipped text fragments, viewport reachability, or near-total semantic occlusion.
  Explicit ellipsis and line clamp, standard visually hidden accessibility text, intentional scrollers or masks, parent overhang, generic element scroll geometry, decorative overlap, and uncertain motion do not produce findings by themselves.
  Proven failures are filed in a **Layout issues** button in the top bar, which is hidden while nothing is unresolved and otherwise shows the unresolved count.
  Its drawer lists each issue with severity, a plain-language explanation, the affected viewport, the target/component identity, when it was last seen, and its lifecycle state, plus per-issue **Reveal** (highlight it in the artifact) and **Dismiss** actions.
  Nothing is selected by default. The user picks issues (or **Select all**) and **Queue selected fixes** turns them into one ordinary queued prompt, tagged `layout-warnings`, that reaches the agent through the normal feedback path when they send.
  One prompt takes up to 50 issues. If more are selected, the rest stay selected and the drawer stays open, and each further press queues up to 50 more as another prompt.
  If an issue changes before you send, the whole selection stays in your queue marked **Stale**. Your other comments, annotations, and valid selections still go through. Remove the stale selection and queue any fixes you still want from **Layout issues**. **Send & End** leaves the session open in this case.
  Detection never returns `lavish-safe poll` and never wakes an agent; only the user queueing a fix does. The one exception is a fatal `artifact_failures` response, for failures that make the review itself unusable, such as the artifact document or one of its own local assets failing to load.
- **Layout issue lifecycle** - Each issue is identified by a stable fingerprint of the diagnostic rule, the normalized target identity, and the viewport class, so repeat detections update one record instead of inflating the count.
  `Open` means the latest completed check for its viewport still detects it. `Queued for fix` means the user asked for a repair - it stays unresolved and counted, and cannot be queued again while that request is outstanding.
  `Resolved` requires a newer successful artifact load plus a complete check at the same viewport that no longer detects it; it then leaves the count but keeps a bounded history.
  `Still present` (recurring) means a queued issue survived a newer revision, so it is selectable again with its earlier attempt retained. `Unverified` means a reload or check failed or was incomplete, so the prior issue was preserved rather than cleared. `Returned` means a resolved issue came back on a later revision.
  Dismissal applies only to the current artifact revision; a later revision surfaces the issue again if it is still detected. A check at one viewport never clears an issue found at another, and a viewport removed from the configured diagnostic set (`LAVISH_AXI_DIAGNOSTIC_VIEWPORTS`, default all) is marked obsolete with an explicit reason rather than reading as fixed.
- **Revisions legend** - Opt-in. After a round of feedback the agent regenerates the whole file, and a one-sentence edit is invisible on a long artifact. The agent can declare what it changed in the artifact itself: one `<script type="application/json" data-lavish-revisions>` array of `{ id, label, timestamp, summary }` entries, plus `data-lavish-revision="<id>"` on each block it edited or added. Run `lavish-safe design` for the snippet.
  A **Revisions** button then appears in the top bar with a legend listing each round - colour swatch, label, time, and the agent's summary - and **Reveal** steps through that round's changed blocks, flashing them one at a time.
  Each revision's swatch carries a distinct border style and fill pattern as well as a colour, so the rounds stay distinguishable without colour. Artifacts with no registry show no button and are otherwise unaffected, a malformed registry is ignored rather than surfaced as an error, and at most the 6 newest revisions are listed - one per distinguishable swatch.
  Lavish never marks up the artifact for this: the legend lives in the browser chrome, so the served page stays identical to the saved file, and the registry and marks travel with the file through export.
- **Live tab title and icon** - Opt-in. The browser tab adopts the artifact's `<title>` when it loads, and its first `<link rel="icon">` when that link's `href` is a `data:` URL. A long-lived artifact can keep the tab current afterwards with `window.lavish.setDocumentMeta({ title, icon })`: a string sets the field (a title that is blank after trimming restores the load-time title), `null` restores the load-time value, and an omitted field is left alone. The title is trimmed to 120 characters and shown as `<title> · Lavish`; the icon must be a `data:image/svg+xml` URL of at most 8192 characters. Anything else is ignored. A value stays until the next call or until the tab itself reloads, so call again after each page update. The call is a no-op when the page is not open in Lavish, so feature-detect with `window.lavish?.setDocumentMeta?.(...)`.
- **Local assets** - Copy local images, CSS, fonts, and scripts next to the HTML artifact and reference them with relative paths from that directory; root-prefixed paths such as `/assets/logo.png` will not resolve through Lavish's artifact route.
- **Export** - `lavish-safe export` writes `<name>.export.html` by inlining local assets only, stripping the annotation SDK, and leaving remote CDN/font references as links that still need network access.
  Files the local design snippet loads from `/design/` are inlined too, so an export keeps that styling offline. The vendored Mermaid module is not: module imports stay references, so a Mermaid diagram in an export shows its source text, and export lists that import under `unresolved_local_assets`.
  This build cannot publish an artifact anywhere: upstream's `share` command, its browser action, and the third-party host client are removed. Hand someone the export file instead.
  Bundling never fetches remote URLs, Lavish itself does not set a CSP, local reads stay confined and size-capped, and absolute `file://` paths outside safe inlined asset references are redacted before output.
  Per-asset and per-bundle inline caps default to 10 MB and 25 MB, overridable with `LAVISH_AXI_EXPORT_MAX_ASSET_BYTES` and `LAVISH_AXI_EXPORT_MAX_BUNDLE_BYTES`.
  Unresolved local assets or export notices such as author-set CSP meta tags and redacted file URLs are surfaced in command or browser output.
- **Live reload** - Lavish watches the HTML artifact file by default and preserves review context across reloads: the artifact iframe scroll position, an open annotation card's unsent text, and answers to `data-lavish-question` controls (application-owned form state is left alone). Unsent annotation text, queued notes, and words typed in the composer also survive a full reload of the review page itself, and a browser unloading an idle tab to save memory (Firefox, Zen, and other Firefox-based browsers restore only 2 KB of a tab's session storage): each review page keeps a copy of its unsent writing in the browser's local storage, and the next page that opens the review takes over the copy of a page that is gone - never one still open in another tab - without duplicating notes that were already delivered. While a queued layout-issue batch is outstanding, closely spaced saves coalesce so one batch of fixes costs one refresh. To also reload on sibling asset changes, add `data-lavish-live-reload-root` to the root element or `<meta name="lavish-live-reload" content="root">`.
  If the element an unsent annotation was attached to is gone from the artifact for good, Lavish cannot reopen that card, and if the artifact replaces a queued note while you are editing it, the replacement is kept as the artifact sent it. Either way, Lavish writes your edited text into the conversation panel under **Unsent annotation** - selectable, never written over anything you have typed, and kept there across reloads; no note is ever dropped to make room for a newer one, and a note the browser refuses to store says so where it is shown.
- **Feedback controls** - Native controls (radios, checkboxes, inputs, selects, buttons, labels, disclosure summaries, contenteditable) and custom widgets with an interactive ARIA role (`button`, `checkbox`, `combobox`, `menuitem`, `menuitemcheckbox`, `menuitemradio`, `option`, `radio`, `switch`, `tab`, `treeitem`) are interactive automatically, so they do not need `data-lavish-action`. A link (`<a href>`) stays annotatable when it carries one of these roles or sits inside such a widget.
  Artifacts can start in explore mode with `data-lavish-annotate="off"` on the root `<html>` element so stray clicks do not open annotation cards. Annotation stays on by default (or with `"on"`); unknown values default to on. The toolbar reflects the page default and can override it; the reviewer's choice persists across artifact reloads within that review page. See `lavish-safe playbook input` for author guidance.
  For reversible choices, let option clicks update local state, then queue exactly one final answer from a per-question submit or Queue answer button with `window.lavish.queuePrompt()`.
  If someone may open a decision artifact as a standalone HTML file, `lavish-safe playbook input` provides an optional Copy all answers control they can use to paste their form answers back into chat.
  Mark only custom (non-native) clickable elements with `data-lavish-action` so Lavish does not annotate them, and use `data-lavish-question` or `queueKey` when pre-send updates for the same question should replace each other.
  Everything you send is part of the conversation: a note on an element, a text selection, a table cell, a diagram node, a whiteboard, a layout-issue batch, or a composer message each becomes a bubble on your side of the Conversation panel, with an anchor line naming what it was attached to (the element tag, text selection, table cell, diagram node, whiteboard, or layout issues), a quoted excerpt, and, when available, the selector on hover. A note you have queued but not sent sits at the end of the conversation as a dashed bubble labelled **Queued** with edit and remove controls. Clicking the bubble or its edit control opens its words for editing in place and scrolls the artifact to the element it points at; clicking that element again in annotate mode opens the same note rather than a fresh card. Saving a note with no words and no images removes it, and **Send** delivers an open edit as typed. While its batch is in flight it reads **Sending** and can no longer be edited, and once the server accepts it, it settles in place as a sent bubble in every tab of the session. The panel keeps the newest stored transcript up to 5 MiB; older bubbles drop from view, but an accepted note still settles and is not sent twice. Agent replies render a small Markdown subset - paragraphs, line breaks, headings as bold lead lines, bullet and numbered lists, fenced and inline code, bold, italic, and http(s) links - while tables, images, and raw HTML stay as the text the agent wrote; your own messages keep their line breaks and are never parsed.
  On wider screens, the conversation and the queued notes share one scrollable Conversation panel above a sticky composer, so long feedback queues do not push the text box or send controls off screen.
  The browser chrome keeps editing actions in the overflow menu (copy path, reload artifact, copy DOM snapshot, export standalone HTML, end session), while the composer exposes **Send & End** beside **Send to Agent** to submit queued prompts and user-ended attribution together. Once **Send & End** starts, Lavish pauses new feedback, waits up to 5 seconds for feedback preparation already underway, keeps any open annotation draft intact until delivery succeeds, then holds that exact terminal batch. A completed reservation survives a page reload, including when its prompts were already delivered and only the pending end remains; incomplete preparation is not restored. If preparation times out, Lavish keeps the review open and its existing queue editable with a visible error. A transient delivery failure permits only retrying the same terminal batch through **Send & End** until it succeeds. If a snapshot makes the request too large (HTTP 413), Lavish retries that exact batch once without the optional snapshot. An actionable attachment rejection (HTTP 400), a conflict with no new feedback to send (HTTP 409), or unrecoverable 413 instead cancels the terminal reservation without ending the session, keeps unsent prompts queued, and restores editing, removal, **Send to Agent**, **Send & End**, and **End session** so the reviewer can revise or remove stale feedback before submitting again.
  Unsent queued notes belong to the tab where you entered them while it is open, not to a server-shared draft; once that tab is gone, the next page that opens the review takes them over (see **Live reload**). Empty **Send to Agent** reports "Nothing queued in this tab." followed by the same message: "Unsent answers stay in the tab or window where you entered them; taking over in another window does not bring them along." Annotate mode alone does not queue a note, so use the annotation card's **Queue** action first. Only feedback accepted by **Send** is stored on the server for delivery to the agent.
  Composer feedback is visibly queued before the text box clears and stays queued until acknowledged. Send waits up to 5 seconds for the artifact's DOM snapshot, then delivers without that optional context if the frame no longer answers; a late snapshot cannot submit the batch twice. A failed or still-unacknowledged POST keeps the queue and shows persistent recovery guidance unless a transcript sync proves the server already accepted that feedback.
- **Reviewing on a phone** - Below 860px wide, the artifact takes the whole screen above a **Conversation** dock, and the conversation opens as a bottom sheet over it: tap the dock, swipe it up, or press the chevron to raise it; tap the dimmed artifact, swipe the sheet down, press the chevron, or press Escape to lower it. The dock reports what matters while the sheet is down - how many prompts are queued, a reply that arrived while you were reading, or whether the agent is listening - and the sheet stays open across a reload of the review page. The sheet sizes itself to the visible viewport and respects safe-area insets; if the keyboard or attachments leave little room, conversation content yields or scrolls while the send actions remain pinned above the bottom edge. In landscape the sheet covers the top bar as well. Wider screens keep the side-by-side layout, where the panel can be hidden (see Hiding the conversation).
- **Hiding the conversation** - From 861px wide, the panel button between **Annotate** and the ⋯ menu hides the **Conversation** panel so the artifact takes the full width, and shows it again. While the panel is hidden the button carries the number of queued prompts, or a dot when an agent reply arrived, and pulses when either lands; its tooltip says the rest. The panel comes back by itself when it needs you: editing a queued note from the artifact, a send that failed, stalled, or had nothing to send, or the banner that this review moved to another tab or that the server was updated, restarted, or stopped. Hiding only hides: unsent text, queued prompts, and attachments stay as they were, and the choice survives a reload of that tab (a new tab starts with the panel shown).
- **Keyboard shortcuts** - In the chrome composer, Enter sends queued prompts and Shift+Enter inserts a newline.
  In the annotation card, Enter queues the annotation, Shift+Enter inserts a newline, and Ctrl+Enter (Cmd+Enter on macOS) queues it and sends all queued prompts immediately. Escape closes the card, same as Cancel, but only while it is empty (no text, no attachment); with unsent text or an attachment present, Escape does nothing rather than risk discarding it.
  While editing a queued note, Enter saves it, Shift+Enter inserts a newline, and Escape discards the edit.
  Cmd+I or Ctrl+I toggles between annotate and explore mode from either the browser chrome or the artifact iframe, including while focus is in a textarea or control.
  In annotate mode a plain click on a link annotates it; Ctrl+click (Cmd+click on macOS) follows the link instead, opening it in a new tab as the browser normally would, without leaving annotate mode. Off macOS, Meta+click (the Windows or Super key) annotates like a plain click.
- **Editor theme** - The sun/moon button in the top bar flips the editor between its light and dark side in one click. The **⋯** menu's **Theme** section picks which light theme (Warm, Neutral, Cool) and which dark theme (Black, Ink, Graphite) each side uses, and **Match system theme** lets the operating system choose the side. The default follows the system with Warm and Ink, so on a dark system Lavish looks as it always has. The choice is kept in this browser for this Lavish address (`127.0.0.1:<port>`) across sessions and restarts, and other open Lavish tabs follow it at once. An artifact that styles both themes through `prefers-color-scheme` follows the side without reloading, and so do open whiteboards. `lavish-safe design` gives new artifacts such a pair by default: `luxury` on the dark side and a tuned `caramellatte` on the light side. On a screen narrower than 360px whose bar already shows layout issues or revisions, the button gives way and the **Theme** section switches sides instead.
- **Agent presence** - The browser shows when no agent is listening and keeps human feedback actions available while the agent is working. Feedback accepted by **Send** is queued on the server for the next successful `lavish-safe poll` delivery even across reloads; never-sent notes remain in the originating tab until it is gone (see **Live reload**). An agent reply concludes delivered work and returns presence to waiting (see the CLI Reference for reply and poll commands). A supervisor-owned process listener is shown as an external listener rather than an idle captain turn.
  Closing the last review tab while a poll is active starts a reconnect grace period, 10 seconds by default. A reload or quick reconnect keeps an active poll waiting; if every review stays disconnected, the poll returns `browser_disconnected` without ending the resumable session, and the agent asks whether to reopen or end it instead of acting uninvited.
  A phone that locks its screen or backgrounds the tab drops the connection too, so set `LAVISH_AXI_DISCONNECT_GRACE_MS` on the server to a longer millisecond budget, or to `0` or `off` so a disconnect never ends the poll (it then waits for feedback, an end, or its own timeout). Empty or invalid values keep the 10-second default.
  The no-timeout poll always writes an immediate stderr banner so it is visibly not hung; it adds the periodic stderr wait ticks only in an interactive terminal, so when stderr is piped (as under agent harnesses) the captured output carries no tick noise. Stdout always stays reserved for the final response; if the poll is interrupted or times out before feedback arrives, re-run it because feedback remains queued until delivery. Poll delivery consumes the response, so read the complete response before truncating or filtering it.
  Codex-specific guidance keeps that poll attached to the active turn instead of hiding it in a background task, because completed background tasks may not resume the agent.
- **Delivery receipts** - Every note you have sent carries three emoji under it that light up in turn: 👀 **Seen** when a `lavish-safe poll` takes the note, 🛠️ **Working** when the artifact file changes after that, and ✅ **Done** when the agent replies. A step that has not happened yet is the same emoji greyed out. All three come from what the server observes; the agent does nothing extra. Until 👀 lights, the row says why: no agent is listening, or the agent is busy and the note is delivered on its next poll. A note answered without touching the artifact goes Seen to Done with Working still grey. A reply marks every note the agent has seen as Done, not notes still waiting for a poll. Each emoji names its step and time on hover and to screen readers. Notes sent before receipts existed show no receipt row.
- **Session end etiquette** - Lavish tracks who ended a session: a human clicking **End session** (or **Send & End**) in the browser is a user-initiated end, while `lavish-safe end <html-file>` is agent-initiated.
  When either side ends the session, every open review tab becomes visibly read-only and disables its feedback controls; feedback submitted after the end is refused instead of being accepted without an agent to receive it.
  A plain `lavish-safe <html-file>` after a user-initiated end refuses to reopen the browser and returns guidance instead; pass `--reopen` only when the user asks for further review or something important needs their visual attention.
  Agent-initiated ends keep reopening normally, same as before.
  `lavish-safe poll`'s `ended` response and the `feedback` response for the final batch before an end both carry `next_step` guidance telling the agent to stop polling and deliver remaining updates in chat instead of reopening.
- **Precise targets** - Text annotations include selected text plus range anchors, and text selections carry those anchors only.
  Clicking an element inside a table also carries the cell's visible row and column names alongside the exact CSS locator, so filtered or sorted rows do not make feedback look misdirected.
  When merged cells make either name ambiguous, Lavish leaves that name out rather than guessing; an explicit `<th scope="row">` remains authoritative even when a `rowspan` makes the row's position ambiguous.
  The CSS locator still points at the exact element you clicked, so an annotation with an omitted name is only less descriptive, never mislabelled.
- **Image attachments** - Attach reference images (PNG, JPEG, WebP) in either the Conversation composer or an annotation card by pasting, drag-dropping, or using its image picker; each image shows a thumbnail chip with upload, remove, retry, and error states. If a sent image is later evicted under the attachment storage limits, its transcript-history thumbnail becomes an **Image expired** placeholder.
  A paste containing both text and images preserves the text while attaching the images (a copied file's own name or path is treated as placeholder and not pasted). Conversation messages may contain text and images together or images only.
  Images are stored under the state dir and the queued prompt carries a server-generated absolute `path` and content-hash `id` (plus mime and dimensions) - never the raw bytes - so `lavish-safe poll` hands the agent a local file path to open.
  Limits are `LAVISH_AXI_MAX_ATTACHMENT_BYTES` (default 10 MiB per image), `LAVISH_AXI_MAX_ATTACHMENTS_PER_PROMPT` (default 4), and `LAVISH_AXI_MAX_PROMPT_ATTACHMENT_BYTES` (default 25 MiB per prompt); if any image is missing or any prompt breaches a count or byte cap, the entire send batch is rejected, the queue is preserved, and the reason is surfaced in the composer rather than silently dropping images.
  As a browser-side abuse guard, each chrome page allows 30 upload attempts per rolling minute, 4 uploads in flight at once, and 256 MiB of attempted image bytes over its lifetime; rejected uploads stay visible for retry or removal.
  Unreferenced attachments expire after `LAVISH_AXI_ATTACHMENT_TTL_MS` (default 7 days; `0`/`off` disables); `LAVISH_AXI_MAX_ATTACHMENT_DISK_MB` (default 512 MiB; `0`/`off` disables) caps total attachment disk and may evict older unreferenced images sooner.
  The cap is enforced when an image is uploaded, not just periodically: the upload first reclaims unreferenced files (oldest first, and never one added within the last hour), and if it still would not fit, that upload is refused with a storage-full error on its chip instead of discarding an image the user is about to send.
- **Mermaid diagrams** - Whiteboards are an opt-in: agents author a diagram as Mermaid only when you ask for an editable whiteboard, and hand-authored inline SVG illustrations are the default figure medium otherwise.
  In the Lavish browser, every rendered Mermaid diagram in a `.mermaid` container becomes an embedded editable Excalidraw whiteboard.
  Click a diagram to unlock editing, and use its Fullscreen action to edit it over the whole viewport.
  Whiteboard scenes autosave to the state directory (`~/.lavish-axi/whiteboards/`, or under `LAVISH_AXI_STATE_DIR`).
  If a live reload changes the Mermaid source, an unmodified whiteboard silently re-converts to the new diagram. If the reviewer had edited the scene, reopening it lets them re-convert and discard the saved edits or keep editing the saved scene.
  Use **Queue feedback** to add a bounded edit summary plus local `.excalidraw` scene and PNG preview paths to the Conversation panel, then click **Send to Agent** to deliver it.
  The agent updates the artifact's Mermaid source, which remains authoritative.
  Flowchart, sequence, class, ER, and state diagrams convert to editable shapes; other diagram types are images that reviewers can draw and annotate.
  Lavish changes only the browser view and never writes the whiteboard into the artifact.
  Outside a Lavish review the diagrams do not render: the Mermaid module loads from this machine's Lavish server, so a directly opened or exported copy shows each diagram's Mermaid source as text. Use hand-authored inline SVG for any figure that has to survive export.
- **Whiteboard libraries** - Copy Excalidraw library files (`.excalidrawlib`, for example from [libraries.excalidraw.com](https://libraries.excalidraw.com)) into `~/.lavish-axi/excalidraw-libraries/`, or `LAVISH_AXI_STATE_DIR/excalidraw-libraries/` when set. Every whiteboard's library panel lists their items, and an item you drop on the canvas reaches the agent by name in the edit summary.
  Agents run `lavish-safe libraries` to find item refs and can show a flowchart node as one of those icons by adding a `%% lavish-icon <node-id> <library-id>/<item name>` comment to the Mermaid source. Mermaid ignores the comment, so a whiteboard missing that library or item shows the plain node, and an exported or directly opened copy shows the comment as part of the diagram's source text.
  Lavish only reads that directory and never downloads libraries. A library is a file from the internet, so this build keeps only its plain drawings - rectangles, diamonds, ellipses, arrows, lines, freehand strokes, and text - and drops embedded web content, images, links, and custom data, which Excalidraw could otherwise run or open. Files over 10 MB, more than 25 MB or 5,000 items in total, and unreadable files are skipped; `lavish-safe libraries` lists each skip with its reason.
  Each library carries its author's terms (AWS Architecture Icons, for example, are covered by AWS's own usage terms), so check them before using one.
- **Server cleanup** - The detached server stops after the last session ends when nothing is connected, or after `LAVISH_AXI_IDLE_TIMEOUT_MS` (default 30 minutes) with no browser or poll connections and no request in progress. Every request starts that countdown over.
  Set `LAVISH_AXI_IDLE_TIMEOUT_MS=0` or `off` to disable idle self-shutdown.
- **Server upgrades** - One background server serves every session, and the CLI keeps a running server only when it is this build: its version and the id `scripts/build.js` gives every build, which the server reports. So rebuilding this checkout while reviews are open - at a newer version or not, even with nothing changed - makes the next `lavish-safe` command that reaches the server (opening a file, `poll`, `reply` or `end`) replace that server once. A stock (upstream) Lavish server using the same state directory is replaced the same way, and a server on the port that does not say it is Lavish is an error rather than something to hand your artifact to. When opening a file replaces it, only the review page for that artifact reloads itself once the replacement answers - and not even that one while you have unsent annotation text open, which gets the same banner instead so the reload is yours to make. Every other open review page keeps working and shows a banner reading "Lavish was updated. This page is running the previous version.", with a Check and reload button and a Dismiss button, so no page you are reading reloads on its own. After `lavish-safe stop` those pages say Lavish was stopped and to reload after you start it again, and a restart that only picks up a local build - a rebuild at the same version - says that rather than claiming an update. Once the server is this build, later opens keep it. `LAVISH_AXI_DEV_RESTART=1` replaces it on every open instead, for working on Lavish itself; without that opt-in, opens from the launchers - which always run the checkout's own `dist/cli.mjs` - never interrupt other agents' polls by replacing a server of this build. An open review page whose server simply goes away - idle self-shutdown, a crash, a machine that slept - shows that same banner once reconnecting has failed for a few seconds, rather than retrying a dead server silently while looking fine; it clears itself if the server comes back, and dismissing it keeps it dismissed until then.
  A page still using the legacy event stream reloads once when it reconnects to the replacement server, moving itself onto the current transport without retaining an HTTP connection. If unsent annotation text is open, it shows the neutral server-restarted banner instead and waits for you to reload.
  Every **Check and reload** control asks the server whether it is running before it navigates; while nothing answers, the page stays where it is and says so, and a check that gets no answer at all says that instead of guessing.
  In-flight `lavish-safe poll` commands end with an interrupted-poll error and are safe to re-run; server-accepted feedback remains queued until delivery, while never-sent notes and supported annotation drafts survive a reload as described under **Live reload**.
  A page waits for the replacement rather than reloading into a port nothing is listening on, and tells the user to restart Lavish if it never returns.
- **Local-first state** - Session state stays under `~/.lavish-axi/` by default, or `LAVISH_AXI_STATE_DIR` when set. Unsent review writing is also copied into the browser's local storage for the Lavish origin (`127.0.0.1:<port>`) until it is sent or removed; a copy left by a closed tab is picked up the next time that review opens and is dropped after 30 days. Clearing that site's data in the browser removes it.
  `state.json` is replaced atomically, so a crash or a second process reading it never sees it half-written. A `state.json` that cannot be read is moved to `state.json.corrupt-<time>` - never deleted - and Lavish starts with no saved sessions; the next `lavish-safe <html-file>` returns a one-line `state_warning` naming where the old file went.
  On Linux and macOS everything Lavish keeps there - `state.json`, `server.log`, attachments, and whiteboard scenes - is readable only by your user. A state directory Lavish creates is private too; an existing one, such as a `LAVISH_AXI_STATE_DIR` you share on purpose, keeps its own permissions.
- **Diagnostic viewports** - `LAVISH_AXI_DIAGNOSTIC_VIEWPORTS` sets which viewport classes the layout-issue inbox tracks (`mobile`, `compact`, `desktop`; comma-separated, default all). Warnings whose class leaves the set are marked obsolete with an explicit reason instead of silently reading as fixed.
- **Server port** - Set `LAVISH_AXI_PORT` to choose the server port; it defaults to `4387`.
- **Network binding** - This hardened build listens on loopback (`127.0.0.1`) only. `LAVISH_AXI_HOST` is ignored, Tailscale is never probed, and `lavish-safe server --also-listen <host>` is refused, so no setting binds the server - an unauthenticated server that can read and serve local files - to a LAN, a VPN, or a tailnet address. If loopback cannot be bound, startup fails rather than claiming a reachable server.
- **One server per port** - Every agent on this machine shares one server: before starting one, the CLI looks for a running server on loopback only, never on other local addresses. Another server of the same installation (the same state directory) on that port is reused only when it is this build, and replaced otherwise (see **Server upgrades**); a server there that does not say it is Lavish is an error. A server belonging to another state directory that reports its installation identity is never used, replaced, or stopped: the CLI fails with an error naming its state directory, so pick another `LAVISH_AXI_PORT`.
  A server reads its environment settings, such as `LAVISH_AXI_DISCONNECT_GRACE_MS` and `LAVISH_AXI_IDLE_TIMEOUT_MS`, once at startup from the `lavish-safe` command that started it, and a running server of this build keeps them: to change one, run `lavish-safe stop`, then set it for the next `lavish-safe` command, which starts a new server.
- **Allowed hosts** - To defend against DNS rebinding, the server rejects (`403`) any request whose `Host` header is missing or is not a loopback name it answers to. If you put a reverse proxy or another intentional hostname in front of it, list that name in `LAVISH_AXI_ALLOWED_HOSTS` (whitespace-separated). Behind a reverse proxy, the forwarded `X-Forwarded-Host` is validated against the same list, so add the public hostname there and have the proxy send it together with `X-Forwarded-Proto`. This build ignores a `*` there: nothing turns the check off. Upstream let `*` disable it, which on a loopback-only server admits no one but reopens DNS rebinding, so a web page you visit could reach this server through a hostname it controls. Upstream's `LAVISH_AXI_PUBLIC_URL` is not read here: it neither changes session links nor allows a hostname. Mutating routes also reject a present foreign `Origin` or `Referer` (`403`); header-less CLI POSTs remain allowed, and `/api/poll` requires the `X-Lavish-Client: cli` header that only the CLI sends.
- **Other pages in the browser** - A page open in the same browser - another site, another local server, or an HTML file opened from disk - cannot load the files beside an artifact: the review loads an artifact's files under a secret path issued for each artifact load, and that path stops working at the next load. A page or popup the artifact itself opens keeps loading files only until the review reloads. Attached images are served only to the review page itself, which the server can tell apart in a browser that sends Fetch Metadata headers (current Chrome, Edge and Firefox, Safari 16.4 and later); there, such a page cannot load the images you attached either. The list of your whiteboard libraries is likewise served only to the review page.
- **Browser opening** - Set `LAVISH_AXI_NO_OPEN=1`, equivalent to `--no-open`, to create or resume a session without launching a browser window.

## CLI Reference

| Command                                  | Description                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lavish-safe`                            | Show current sessions and usage guidance.                                                                                                                                                                                                                                                                                    |
| `lavish-safe update`                     | Removed in this hardened build and refuses with an explanation: the AXI SDK self-updater queried the npm registry and installed the unhardened upstream package. Update this build from its git checkout instead.                                                                                                            |
| `lavish-safe <html-file>`                | Open or resume a Lavish Editor session, with the open-time layout gate enabled by default. Unresolved layout issues from earlier in the session are preserved. Refuses to reopen a session the user explicitly ended from the browser unless `--reopen` is passed.                                                           |
| `lavish-safe poll <html-file>`           | Long-poll until the user sends feedback, ends the session, or leaves every review disconnected past the reconnect grace period; detected layout issues arrive only when queued. On `browser_disconnected`, ask before reopening or ending the still-resumable session. On `ended`, stop polling and do not reopen uninvited. |
| `lavish-safe reply <html-file>`          | Post an agent reply and exit 0 only after the server accepts it, so the review page stops showing Working. Exits non-zero if the server does not confirm within 10 seconds. Use this when handing a result back without starting a long-poll. `poll --agent-reply` still posts a reply and then waits.                       |
| `lavish-safe end <html-file>`            | End a session as the agent; unlike a user-initiated end from the browser, this still allows a plain reopen later.                                                                                                                                                                                                            |
| `lavish-safe export <html-file>`         | Write a portable copy of the artifact: one HTML file with its local assets inlined, so it opens with no server and no sibling files. Remote CDN/font references are left as links, and Mermaid diagrams show their source text (see **Export**).                                                                             |
| `lavish-safe stop`                       | Shut down the background server.                                                                                                                                                                                                                                                                                             |
| `lavish-safe playbook [id]`              | List focused artifact guidance or show one playbook; agents must open each matching playbook before writing HTML.                                                                                                                                                                                                            |
| `lavish-safe libraries`                  | List the Excalidraw libraries in the whiteboard library directory; `--search <text>` or `--library <id>` lists item refs for `%% lavish-icon` nodes.                                                                                                                                                                         |
| `lavish-safe design`                     | Show agent-facing design guidance, including the local design snippet, the light/dark theme switch snippet, and the whiteboard (Mermaid) opt-in snippet.                                                                                                                                                                     |
| `lavish-safe share`, `lavish-safe setup` | Removed in this hardened build and refuse with an explanation: `share` published artifacts to a third-party host, and `setup` installed persistent agent hooks and plugin registrations. Use `export` for a local standalone copy.                                                                                           |
| `lavish-safe server`                     | Run the local Lavish Editor server.                                                                                                                                                                                                                                                                                          |

Known playbook IDs: `diagram`, `table`, `comparison`, `plan`, `code`, `input`, `explanation`, `slides`.
One artifact often combines several playbooks, such as a plan that includes a comparison and a diagram, so agents must match against each `use_when` trigger and open every matching playbook before writing HTML.
For flows, architecture, state, or sequence diagrams, open the diagram playbook for the recommended tooling and SVG guidance.

### Flags

| Command                   | Flag                        | Description                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lavish-safe <html-file>` | `--no-open`                 | Ensure the server/session exists without opening another browser window.                                                                                                                                                                                                                                                                                                     |
| `lavish-safe <html-file>` | `--no-gate`                 | Skip the open-time layout curtain for this browser open.                                                                                                                                                                                                                                                                                                                     |
| `lavish-safe <html-file>` | `--reopen`                  | Reopen a session the user explicitly ended from the browser; without it, a plain open refuses and explains why instead of reopening uninvited.                                                                                                                                                                                                                               |
| `lavish-safe export`      | `--out <path>`              | Write the export to a specific path instead of `<name>.export.html` next to the source.                                                                                                                                                                                                                                                                                      |
| `lavish-safe poll`        | `--owner <label>`           | Identify the process listening for this session; the non-empty label appears in the home session listing. `none` is reserved for sessions without a listener. A second concurrent poll is refused instead of silently returning `waiting`.                                                                                                                                   |
| `lavish-safe poll`        | `--takeover`                | Explicitly displace the current poll listener. The displaced poll exits with typed `LISTENER_REPLACED`; without this flag, the new poll fails with typed `LISTENER_ACTIVE`.                                                                                                                                                                                                  |
| `lavish-safe poll`        | `--agent-reply "..."`       | Show a concise agent reply in the existing browser chat, conclude delivered work (every note the agent has seen is marked Done), and return presence to waiting before polling again. Keep replies concise by default.                                                                                                                                                       |
| `lavish-safe poll`        | `--agent-reply-file <path>` | When a longer reply is genuinely necessary, read Markdown from a file (`-` for stdin) so newlines survive quoting. Use blank-line paragraphs, `- ` / `1. ` lists, and `## ` headings so the Conversation panel renders it scannably. The Markdown subset is under Feedback controls. Cannot be combined with `--agent-reply`.                                                |
| `lavish-safe poll`        | `--timeout-ms <ms>`         | Test/debug escape hatch only; agents should normally omit it and leave the long poll running.                                                                                                                                                                                                                                                                                |
| `lavish-safe reply`       | `--agent-reply "..."`       | Concise reply text. Required unless `--agent-reply-file` is set. The command exits 0 only after the server accepts it. Empty text is refused. Prefer this over `poll --agent-reply` when you are not about to long-poll.                                                                                                                                                     |
| `lavish-safe reply`       | `--agent-reply-file <path>` | Read the reply from a file (`-` for stdin) so newlines survive quoting. Cannot be combined with `--agent-reply`. Same Markdown guidance as `poll --agent-reply-file`.                                                                                                                                                                                                        |
| `lavish-safe stop`        | `--port <port>`             | Shut down a server running on a non-default port.                                                                                                                                                                                                                                                                                                                            |
| `lavish-safe server`      | `--verbose`                 | Log session and watcher events to stderr; can also be enabled with `LAVISH_AXI_DEBUG=1`. Detached server output is appended with UTC timestamps to `~/.lavish-axi/server.log` (or `LAVISH_AXI_STATE_DIR/server.log`) for startup, shutdown-cause, and crash diagnostics. Once it passes 1 MiB, the next server start moves it to `server.log.1`, replacing the previous one. |

## Development

```sh
pnpm run check          # Run all verification commands
pnpm run build          # Bundle the CLI, chrome, and design assets
pnpm run build:skill    # Regenerate the installable lavish skill
pnpm test               # Run node:test tests
pnpm run lint           # Run ESLint
pnpm run format:check   # Check Prettier formatting
pnpm run typecheck      # Run TypeScript checkJs validation
```
