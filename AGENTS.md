# AGENTS.md — MultAI

## Project overview

MultAI is a **Chrome extension** (Manifest V3) that sends one prompt to several AI chat providers (ChatGPT, Claude, Gemini, Grok, Meta AI, DeepSeek, Qwen) and shows their answers side by side. The cockpit tab has two views over the same provider iframes: **Answers** (rounds of one prompt and every model's answer, read live from the pages and typeset by the extension, with judging inside the round and a local history of past questions) and **Sites** (the provider pages, tiled or as tabs). There is **no backend server** — each iframe runs the real provider site under the user's own login, and all data stays in `chrome.storage.local`.

## Tech stack

- **Plain JavaScript** (ES modules for extension pages, IIFE for content scripts). No TypeScript.
- **Plain CSS** with system font stacks (no web fonts: extension pages make no network requests). No preprocessors or CSS frameworks.
- **No build step.** Load the repo folder directly as an unpacked Chrome extension.
- **No npm/yarn dependencies.** No `package.json`, no `node_modules`.
- **No CI/CD, linter, or formatter** configured in the repo.
- **Tests**: `tests/` holds end-to-end tests that run against stub provider pages with a Playwright installed elsewhere (`MULTAI_PLAYWRIGHT_DIR`); see `tests/README.md`. `docs/MANUAL_TEST.md` is the check on the real sites.

## Architecture

```
┌─────────────────────────────────────────────────────┐
│  Extension pages (chrome-extension://...)            │
│  ┌──────────────┐  ┌────────────┐  ┌─────────────┐  │
│  │ cockpit.js   │  │ options.js │  │ service-     │  │
│  │ (main UI)    │  │ (settings) │  │ worker.js    │  │
│  └──────┬───────┘  └─────┬──────┘  └──────┬───────┘  │
│         │                │                │          │
│         │  chrome.storage.local           │ DNR      │
│         │  ◄─────────────┘         rules ─┘          │
│         │                                            │
│         │  postMessage (multai:*)                    │
│         ▼                                            │
│  ┌──────────────────────────────────┐                │
│  │  Provider iframes                │                │
│  │  anti-framebust.js (MAIN world)  │                │
│  │  _runtime.js + content.js (ISOL.)│                │
│  └──────────────────────────────────┘                │
└─────────────────────────────────────────────────────┘
```

**Embedding flow:** Static + dynamic `declarativeNetRequest` rules strip framing headers (X-Frame-Options, CSP, COOP, COEP, CORP, Permissions-Policy). `anti-framebust.js` runs in MAIN world at `document_start` to neutralize JS-based frame-busting.

**Communication:** Cockpit ↔ provider content scripts talk via `window.postMessage` with `multai:*`-prefixed message types. `sendToPane()` in `src/shared/messaging.js` posts a message and awaits a reply matched by `_replyTo`.

**Reading answers:** `src/cockpit/reader.js`. Before sending, a baseline from `multai:peek-reply` (count of reply elements, text of the last one; read-only). Each model's reader starts as soon as that model's own `multai:broadcast` has been acknowledged, with its own send time, so a site that is slow to take the prompt holds back only its own column. After sending, poll `multai:peek-reply` every 700 ms and `multai:probe` every second poll; a reply is new when the count grows or the last text differs from the baseline. Finished = the stop button was seen during this answer, has gone, and the text is unchanged for 1.4 s; if the stop button was never seen, the text must be unchanged for 8 s. Then one `multai:read-last`, which may click the site's copy button once to get Markdown, and a slow read-only watch at 2, 5, 10, 20 and 40 s that reopens the answer if the text changed. No reply within 30 s is shown as failed but watched every 3 s until 5 min. Three failed polls = "cannot read". Every answer has Read again (`readNow()`: one peek, one copy read). A column whose prompt did not reach its site (signed out, not loaded, or a rejected broadcast) is marked `unsent` and, in the latest round only, offers Send again (`resend()` in `cockpit.js`: the round's prompt to that model only, without files). Columns never scroll by themselves. A content script that does not know `multai:peek-reply` answers `multai:error`, and the answer column says it cannot read the page. Sending never depends on reading.

**Frames under the reading layer:** Chrome throttles rendering in cross-origin frames that are `display: none` or off screen. In the Answers view the selected panes are stacked at full stage size under the opaque `#answers` layer (`#grid[data-mode="stack"]`), never hidden or moved off screen. See the comment above `ensurePanes()` in `cockpit.js`. Never make the frames (or `#sites`) inert: the content scripts focus the site's editor while typing. `applyCover()` sets `tabindex="-1"` on the iframes, `aria-hidden` on `#sites` and `inert` only on pane headers; `reclaimFocus()` takes focus back from a covered frame unless a send to it is in flight (`inFlight`), and `focusComposerAfterSend()` returns focus to the text box after a send.

**Readiness:** After every document load in a pane's iframe, the cockpit sends `multai:wake` (to any origin; it carries no data) every 500 ms until the content script replies `multai:ready`. The cockpit identifies the pane by `event.source`, checks that the origin belongs to the provider's domain, and stores that origin; all later messages to the pane go to that exact origin. A pane that has not answered after 20 s shows a fallback with Retry and Open in new tab. Ready panes are probed every 4 s while they are generating or have no chat input (signed out).

## Directory layout

```
manifest.json              Extension manifest (MV3)
rules/iframe-headers.json  Static DNR rules for header stripping
assets/                    Icons (icon.svg and PNGs in assets/icons/)
src/
  background/
    service-worker.js      DNR setup, action click handler, tab management
  cockpit/
    cockpit.html/css/js    Main UI: views, composer and chips, panes, send, judge, history panel, shortcuts
    reader.js              Reads one answer while it is written (see "Reading answers")
    round-view.js          DOM of a round: answer columns, strip, reading mode, judge editor
    markdown.js            Markdown to DOM nodes (never innerHTML)
    history.js             Past questions in chrome.storage.local (bounded), Markdown export
  options/
    options.html/css/js    Settings page: model toggles, shortcut list, history (keep, clear), reset and clear
  shared/
    providers.js           Provider registry (ids, labels, URLs, origins)
    messaging.js           MSG constants, sendToPane() helper
    attachments.js         File size/name utilities
    anti-framebust.js      MAIN-world frame-busting countermeasure
    design-tokens.css      Shared CSS variables
  providers/
    _runtime.js            Shared content-script framework (register(), DOM helpers)
    chatgpt/content.js     ChatGPT automation
    claude/content.js      Claude automation
    gemini/content.js      Gemini automation
    grok/content.js        Grok automation
    meta/content.js        Meta AI automation
    deepseek/content.js    DeepSeek automation
    qwen/content.js        Qwen automation
```

## Key modules

| Module | Responsibility |
|--------|---------------|
| `src/shared/providers.js` | Single source of truth for provider metadata: id, label, default URL, temporary-chat URL, `postMessage` origin. Exports `DEFAULT_CREW`. |
| `src/shared/messaging.js` | Message protocol constants (`MSG.WAKE`, `MSG.BROADCAST`, etc.) and `sendToPane()` with timeout support. |
| `src/cockpit/cockpit.js` | Main UI controller: the two views, pane lifecycle and Sites layout (tiles, tabs, focus, stack), composer chips, send, rounds and readers, judge, past questions, prompt library, keyboard shortcuts. The first run opens Answers; its empty state (`renderEmpty()`, `renderReadyList()`) shows one numbered column per selected model with its readiness and Open site for sign-in; the Sites view's sign-in bar (`renderSitesIntro()`) shows while a selected model needs sign-in. State persists in `multai.state` (`crew`, `view`, `layoutMode`, `maxPerRow`, `activeTab`, `sitesFocus`) and follows changes made on the settings page. |
| `src/cockpit/history.js` | `multai.history` (rounds, newest 200 and 3 MB at most, answers cut at 60,000 chars) and `multai.prefs.keepHistory`. Temporary-chat rounds are never saved. `splitQuotes(prompt)` separates the question from the quote blocks that Quote writes (`<name> said:` and `>` lines) for the round head; `promptTitle(prompt)` is the one-line title used by the history list, Recent questions and the Markdown export (the question, or "Quote from <name>"). The stored prompt is unchanged. |
| `src/providers/_runtime.js` | Shared content-script framework (isolated world). Provides `setPrompt`, `submit`, `attachFiles`, `readLast`, and `register(config)` which wires up the `postMessage` listener for all standard operations. |
| `src/providers/*/content.js` | Per-provider selectors and overrides. All providers call `__multaiRuntime.register({...})`. |
| `src/background/service-worker.js` | Installs dynamic DNR rules, opens the cockpit on first install, opens/focuses it on action click, handles `multai:open-in-tab` (https URLs only). |

## Judge feature

"Ask one model to judge" (round actions) opens an editor inside the round: tick the answers to include, choose a judge model that is ready, edit the composed prompt, send. The prompt is sent with the normal `multai:broadcast` path (submitted), and the verdict is read with the same reader into a "Verdict by <model>" block of that round. The `skipSubmit` flag of `BROADCAST` still exists in the content scripts but the cockpit no longer uses it.

## Conventions

- **Message prefix:** All cross-context message types use the `multai:` prefix (e.g. `multai:wake`, `multai:broadcast`, `multai:ready`).
- **Storage keys:** All `chrome.storage.local` keys are prefixed with `multai.` (`multai.state`, `multai.library`, `multai.history`, `multai.prefs`).
- **Provider text:** never assign text from a provider page to `innerHTML`; use `markdown.js` or `textContent`.
- **Console logging:** Use `[multai]` or `[multai-<provider>]` prefixes for all `console.log`/`console.warn` output.
- **Provider content scripts:** Place selectors at the top of each `content.js` for easy patching when provider sites change their DOM.
- **Error handling:** Wrap brittle DOM queries and `postMessage` paths in try/catch.
- **Privacy:** No data leaves the browser. Never introduce external analytics, telemetry, or proxy servers.

## Adding a new provider

1. Add the provider entry to `src/shared/providers.js` (id, label, url, origin, optionally temporaryUrl).
2. Create `src/providers/<id>/content.js` implementing the provider contract. Use `__multaiRuntime.register({...})` from `_runtime.js` — implement at minimum `selectors`, `probe()`, `broadcast()`, `readLast()`.
3. Register content script injection in `manifest.json` under `content_scripts` (match the provider's URL pattern; inject `_runtime.js` then `content.js`; they run in the default isolated world).
4. Add the provider's domain to `host_permissions` and the DNR header-stripping rules in both `rules/iframe-headers.json` and the dynamic rules in `service-worker.js`.
5. Add the provider's origin to `content_security_policy.extension_pages` `frame-src`.
6. Add an `anti-framebust.js` content script entry if the provider uses JS-based frame-busting.

## Running locally

1. Open Chrome → `chrome://extensions` → enable **Developer mode**.
2. Click **Load unpacked** → select this repository folder.
3. Click the MultAI toolbar icon to open the cockpit.
4. Log into each AI provider in its respective pane.

No build, install, or compile step is required.

## Important constraints

- **No build system.** All JS must be valid for Chrome's V8 without transpilation. Do not introduce JSX, TypeScript, or syntax requiring a build step unless the project explicitly migrates.
- **Manifest V3 restrictions.** No `eval()`, no remote code loading. Service worker is event-driven (no persistent background page).
- **Content script worlds.** `anti-framebust.js` runs in the **MAIN world** (shares the page's JS context, so keep its globals minimal). `_runtime.js` + `content.js` run in the **isolated world**; they share the DOM with the page but not its JS globals. The clipboard capture in `anti-framebust.js` hands copied text to them through the `data-multai-clip` attribute on `<html>`.
- **Provider site fragility.** Provider DOM selectors break frequently. Keep selectors isolated at the top of each content script and document what each one targets.
- **Icon assets.** `manifest.json` references the PNG icons in `assets/icons/` (16 to 128 px), generated from `assets/icon.svg`.
- **Header rules.** The DNR rules strip framing and CSP headers from `sub_frame` responses only, so provider sites opened in a normal tab keep their own security headers.
