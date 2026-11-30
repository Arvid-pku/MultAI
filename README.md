<p align="center">
  <img src="assets/icon.svg" width="120" height="120" alt="MultAI">
</p>

<h1 align="center">MultAI</h1>

<p align="center"><em>Ask once, read every answer.</em></p>

MultAI is a Chrome extension that sends one prompt to several AI chat sites at once (ChatGPT, Claude, Gemini, Grok, Meta AI, DeepSeek and Qwen) and shows their answers side by side, written live into one page as the models produce them.

[中文版 README](./README_zh.md)

![The Answers view: one question and four answers, typeset by MultAI](figures/answers.png)

*Sample content from the test harness in `tests/` (stub sites, not the real providers).*

## Install (unpacked)

1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome (or another Chromium browser such as Edge, Brave or Arc).
3. Toggle **Developer mode** on (top right).
4. Click **Load unpacked** and select the project folder (the one that contains `manifest.json`).
5. Click the MultAI action in the toolbar to open the cockpit. The cockpit also opens once by itself right after the first install.

The first time, the Answers view lists the selected models and whether each site is ready. For a site that needs sign-in, click Open site, sign in in its tile, and go back to Answers. Your browser session is reused after that.

## How it works

The cockpit has two views over the same provider pages.

- **Answers** (the default). Each question is a *round*: your prompt, then one column per model. MultAI reads each answer from the site while the model writes and typesets it itself (paragraphs, lists, tables, code blocks). Each answer shows its state (waiting, writing, finished, failed, needs sign-in) and, when finished, how long it took and how many words it has. Follow-up questions add rounds below, so the page reads as one conversation with parallel answers.
- **Sites**. The real provider websites, tiled or as tabs, for signing in, choosing a model inside a site, checking an upload or continuing in one site by hand.

The text box is at the bottom of both views. The chips under it choose the models to ask, and each chip shows whether that site is ready (filled dot), still loading, needs you to sign in, or is not answering.

## Features

- **Live answers**: four answers fit side by side from 1280 px; with more models, no column is narrower than 300 px and a strip above the answers says which are shown, with Previous and Next. At 800 px two columns fit. When an answer is taller than the window, the round's columns are limited so that the whole round fits the window, and each scrolls on its own with the model's name pinned at the top and its actions pinned at the bottom. A column never scrolls by itself: it stays at the start of the answer, shows the word count while the model writes, and says More below when the answer is longer than the column. A model's column starts as soon as that site has taken the prompt, so a slow site holds back only its own column.
- **Round head**: the question is the round's headline. A long prompt is cut to three lines with Show all; text quoted with Quote is folded under the headline as "Quoted from <model>", and past questions are listed by the question, not by the quote.
- **Per answer**: each column is numbered. The number is the one used by Alt+1 to 9 (Option on a Mac) to read that answer alone, and "Answer 2" in the judge prompt is column 2. The actions are Copy (as Markdown when the site offers its own copy button), Quote into the next prompt (the selected part, or the whole answer), Read alone (one answer at reading width, with previous and next model), Open site (switches to that site in the Sites view), and Read again, the round-arrow button at the right of each column's actions (reads the site's last reply now, the way out of any misread).
- **Per round**: Copy as Markdown, Export as a `.md` file, and **Ask one model to judge**: an editor opens inside the round with a judging prompt composed from the answers you tick; choose the judge, edit the prompt, send. You can hide the model names from the judge; the answers then appear as "Answer 1", "Answer 2" and so on. The verdict appears in the same round as "Verdict by …", read live like any answer, with a line that names the columns it judged.

![Judging inside the round](figures/judge.png)

*Sample content from the test harness in `tests/` (stub sites, not the real providers).*

- **Past questions**: finished rounds are kept on this computer and listed under Past questions, searchable by any word in the prompt or the answers. A past round opens in the same layout, offline, and can be exported or deleted. Questions asked in a temporary chat are never kept.

![Past questions](figures/history.png)

*Sample content from the test harness in `tests/` (stub sites, not the real providers).*

- **New chat** and **Temporary chat** start a fresh conversation on every selected site; the temporary one uses each site's temporary or incognito mode where it exists (ChatGPT, Claude, Gemini, Grok, Qwen) and says which sites have none.
- **Attachments**: drag, paste or click Attach (32 MB per file). Files go to every selected site that accepts uploads.
- **Saved prompts**: save and reuse frequent prompts locally.
- **Sites view**: Tiles (1 to 4 per row; one row fills the height, several rows are at least 560 px tall and scroll) or Tabs; per site New chat, Reload, Open in tab, Focus (show this site alone) and Quote (the text selected in that site). A site that does not answer within 20 seconds offers Retry and Open in new tab. Turning a model off and on again does not reload its site.

![The Sites view](figures/sites.png)

*Sample content from the test harness in `tests/` (stub sites, not the real providers).*

## When a site cannot be read

Provider sites change their pages often, so reading is built to fail safely. Sending, New chat and Temporary chat use the same path as before and do not depend on reading. If MultAI cannot find an answer on a page, or nothing appears within 30 seconds, that answer's column says so in plain words, directly under the model's name, and offers **Open the site**; when the prompt did not reach that site (signed out, not loaded, or the send failed), it also offers **Send again**, which sends the question to that model only; MultAI keeps checking slowly for 5 minutes and switches the column to "writing" if a reply appears. The other columns are unaffected. Every answer has **Read again**. The selectors at the top of `src/providers/<provider>/content.js` are the place to look when a site changes.

How an answer is read: while the model writes, MultAI polls the page about once a second for the plain text of the last reply (it never clicks anything then), and tells a new reply from the previous one by the number of reply elements and their text. An answer is finished when the site's stop button, seen during this answer, has gone and the text has stopped changing; if the stop button was never seen, the text must stay unchanged for 8 seconds, because models pause to think or search. MultAI then reads the answer once more through the site's own copy button, if it has one, to get Markdown. For 40 seconds after that it checks a few more times (read-only); if the site wrote on, the answer is reopened and read to its end.

## Privacy

- Everything runs locally in your browser. No server of ours sees your prompt or the replies, and the extension pages load no remote fonts or scripts.
- Each site is the provider's own website, loaded under your own login. Your chats live on each provider's servers exactly as if you had opened their site in a regular tab.
- MultAI stores in `chrome.storage.local`, on this computer only:
  - the models you ask, the view and the Sites layout;
  - your saved prompts;
  - **past questions**: for each finished round, the prompt, the names of attached files (not their content), each model's name, answer text, state and time taken, any verdicts, and the time it was asked. At most the newest 200 rounds and 3 MB are kept (older rounds are removed first), and each answer is cut at 60,000 characters. Rounds asked in a temporary chat are never stored.
- The settings page can turn **Keep history** off, **Clear history**, reset the model choice, or clear everything.

![Settings page](figures/settings.png)

*Sample content from the test harness in `tests/` (stub sites, not the real providers).*

## Keyboard shortcuts

- **Cmd / Ctrl + Enter**: send the prompt to every selected model.
- **Cmd / Ctrl + K**: focus the text box.
- **Cmd / Ctrl + /**: open the saved prompts.
- **Cmd / Ctrl + Shift + C**: switch between Answers and Sites (in 0.1 this opened the Compare drawer, which the Answers view replaces).
- **Alt (Option) + 1…9**: in Answers, read the nth answer of the latest question alone; in Sites, show only the nth site (in the Tabs layout, switch to its tab).
- **Esc**: close the open popup, panel or judge editor, or go back from one answer to all answers.

Shortcuts work while the focus is on the cockpit itself; while you type inside a provider site, that site receives the keys.

## Supported providers

| Provider | Standard chat | Temporary chat | Markdown through the site's copy button |
| --- | --- | --- | --- |
| ChatGPT | yes | yes | yes |
| Claude | yes | yes | yes |
| Gemini | yes | yes | no (plain text) |
| Grok | yes | yes | yes |
| Meta AI | yes | no | yes |
| DeepSeek | yes | no | yes |
| Qwen | yes | yes | yes |

These are the paths the code takes; they are tested against stub pages, and real sites can differ. `docs/MANUAL_TEST.md` is a ten-minute check on the real sites.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Keep the model choice, layout, saved prompts and past questions in `chrome.storage.local`. |
| `tabs` | Find and focus an open cockpit tab, and open a site's chat in a new tab. |
| `declarativeNetRequest`, `declarativeNetRequestWithHostAccess` | Remove the response headers that stop the seven provider sites from loading inside the cockpit's frames. |
| Host access to the seven provider sites | Run the content scripts that type the prompt, press send and read the reply, and apply the header rules above. |

## Technical notes

- Chrome extension, Manifest V3, plain JavaScript and CSS, no build step.
- Each provider site is an iframe. A per-provider content script handles prompt insertion, send, new chat and reading the last reply.
- In the Answers view the provider frames stay mounted at full size underneath the opaque reading layer, because Chrome throttles rendering in cross-origin frames that are hidden or off screen and some sites stop updating then. The covered frames are taken out of the tab order and the accessibility tree but are never made inert, because the content scripts focus each site's editor while they type a prompt; the cockpit takes focus back afterwards.
- Answers are rendered by a small Markdown renderer (`src/cockpit/markdown.js`) that builds DOM nodes; text from a provider page is never inserted as HTML, and links are limited to http and https.
- `declarativeNetRequest` removes the `X-Frame-Options`, `Content-Security-Policy` and cross-origin isolation headers (COOP, COEP, CORP, `Permissions-Policy`) from frame (`sub_frame`) responses of the seven provider domains so the cockpit page can host them. Pages opened in a normal tab keep their headers. A provider page framed by any other site would also lose them while the extension is enabled.
- The cockpit and the content scripts talk with `window.postMessage`. The cockpit identifies each frame by its window and checks that replies come from the provider's own domain.
- Tests: `tests/README.md` explains how to run the end-to-end tests against stub providers with a local Playwright and Chrome.

## Status

Version 0.2.1. The Answers view, judging and past questions are new in this version and have been tested on stub pages only; please report sites where reading fails.

## License

MIT.
