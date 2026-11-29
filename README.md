<p align="center">
  <img src="assets/icon.svg" width="120" height="120" alt="MultAI">
</p>

<h1 align="center">MultAI</h1>

<p align="center"><em>One prompt, many minds.</em></p>

MultAI is a Chrome extension that lets you talk to seven AI chat sites at once (ChatGPT, Claude, Gemini, Grok, Meta AI, DeepSeek, and Qwen) from a single cockpit page.

[中文版 README](./README_zh.md)

![MultAI cockpit](figures/mainpage.png)

## Install (unpacked)

1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome (or another Chromium browser such as Edge, Brave or Arc).
3. Toggle **Developer mode** on (top right).
4. Click **Load unpacked** and select the project folder (the one that contains `manifest.json`).
5. Click the MultAI action in the toolbar to open the cockpit. The cockpit also opens once by itself right after the first install.

The first time you open the cockpit, each pane will need you to sign in to that provider in its own iframe. After that, your browser session is reused on every load.

## What it does

- One prompt box broadcasts to every active pane at the same time.
- Each pane is the real provider website in an iframe: same account, same models, same conversations you already have. MultAI does not proxy anything through a server.
- Side-by-side layout makes it trivial to spot which model hallucinated, which was fastest, which handled the nuance you cared about.

## Features

- **Broadcast prompt**: type once and send to every active pane with Cmd/Ctrl + Enter. Enter and Shift + Enter add a new line, and nothing is sent while an input method (IME) is still composing.
- **Attachments**: drag, paste, or click Attach (32 MB per file). Files are forwarded to every pane that accepts uploads.
- **New chat, everywhere**: one button starts a fresh conversation in every active pane.
- **Temporary chat**: a separate button starts temporary (incognito) chats in the providers that support them (ChatGPT, Claude, Gemini, Grok, Qwen) and tells you which panes it skipped.
- **Compare**: a drawer that collects the latest reply from every pane so you can read them side by side, copy one, or export them all, with your prompt, as Markdown.

![Compare drawer](figures/compare.png)

- **Judge**: the Judge button on a pane collects the latest replies from the other panes (you choose which) and types a prompt into that pane asking its model to judge them. The prompt is not sent, so you can edit it first.
- **Quote**: select text in one pane and click Quote to copy it into the prompt box as a quotation.
- **Status per pane**: each pane header shows whether the site is loading, ready, generating, waiting for you to sign in, or not answering. A pane that does not answer within 20 seconds offers Retry and Open in new tab.
- **Tiled or tabbed layout**: Grid shows 1 to 4 panes per row; drag a pane title onto another pane to swap them, and drag the bar between rows to change the row height. Tabs shows one pane at a time. Adding or removing a pane does **not** reset its conversation: iframes stay mounted.
- **Focus**: Focus on a pane shows only that pane; the same button (now "Show all") brings the others back.
- **Bench**: providers you are not using sit in a small panel on the right. Click one to bring it back.
- **Prompt library**: save and reuse frequent prompts locally.
- **Show / hide**: hide the Crew row or the prompt box when you want more room for panes.

## Privacy

- Everything runs locally in your browser. No server of ours sees your prompt or the replies, and the extension pages load no remote fonts or scripts.
- Each pane is the provider's own website, loaded under your own login. Your chats live on each provider's servers exactly as if you had opened their site in a regular tab.
- Storage is limited to `chrome.storage.local`: the crew selection, layout settings (grid or tabs, panes per row, row heights, hidden rows), and the prompt library. The settings page can reset the crew or clear everything.

![Settings page](figures/settings.png)

## Keyboard shortcuts

- **Cmd / Ctrl + Enter**: send the prompt to every active pane.
- **Cmd / Ctrl + K**: focus the prompt box.
- **Cmd / Ctrl + /**: open the prompt library.
- **Cmd / Ctrl + Shift + C**: open or close the Compare drawer.
- **Alt (Option) + 1…9**: show only the nth pane; in the Tabs layout, switch to its tab.
- **Esc**: close the open popup or drawer.

Shortcuts work while the focus is on the cockpit itself; while you type inside a provider pane, that site receives the keys.

## Supported providers

| Provider | Standard chat | Temporary chat |
| --- | --- | --- |
| ChatGPT | yes | yes |
| Claude | yes | yes |
| Gemini | yes | yes |
| Grok | yes | yes |
| Meta AI | yes | no |
| DeepSeek | yes | no |
| Qwen | yes | yes |

Provider sites change their pages often. When a pane stops accepting prompts, the selectors at the top of `src/providers/<provider>/content.js` are the place to look.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Keep the crew, layout and prompt library in `chrome.storage.local`. |
| `tabs` | Find and focus an open cockpit tab, and open a pane's chat in a new tab. |
| `declarativeNetRequest`, `declarativeNetRequestWithHostAccess` | Remove the response headers that stop the seven provider sites from loading inside the cockpit's frames. |
| Host access to the seven provider sites | Run the content scripts that type the prompt, press send and read the last reply, and apply the header rules above. |

## Technical notes

- Chrome extension, Manifest V3.
- Each provider pane is an iframe. A per-provider content script handles prompt insertion, send, new chat, and reading the last response.
- `declarativeNetRequest` removes the `X-Frame-Options`, `Content-Security-Policy` and cross-origin isolation headers (COOP, COEP, CORP, `Permissions-Policy`) from frame (`sub_frame`) responses of the seven provider domains so the cockpit page can host them. Pages opened in a normal tab keep their headers. A provider page framed by any other site would also lose them while the extension is enabled.
- The cockpit and the content scripts talk with `window.postMessage`. The cockpit identifies each pane by its frame and checks that replies come from the provider's own domain.
- Layout is CSS Grid; pane swap is HTML5 drag-and-drop; row resize is a small custom drag handler.

## Status

This is version 0.1.1: early, functional, rough around the edges. Bug reports and patches welcome.

## License

MIT.
