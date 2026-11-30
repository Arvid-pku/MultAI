# Tests

End-to-end tests of the cockpit and the settings page. They run the real
extension pages in headless Chrome with a mocked `chrome.*` API
(`chrome-mock.js`) and the manifest's CSP, and replace the seven provider
sites with stub pages served at the real provider URLs (`lib.mjs`). Each stub
runs the real `anti-framebust.js`, `_runtime.js` and the provider's own
`content.js` against a small fake chat page that simulates generation: a stop
button while writing, text that grows over three to five seconds at different
speeds, and a copy button after the end. Scenarios cover a site that never
answers, a signed-out site, a frame that never loads, a frame blocked by
headers, and a content script without the newer read message. One stub reply
contains Markdown (code block, list, table); one contains `<img onerror>` and
`<script>` text. Further scenarios: no stop button and a 5-second pause in
the middle (`nostop`), writing on 6 seconds after looking finished
(`resume`), a reply that starts after 35 seconds (`late`), a reply of
about 900 words (`long`), and a send button that stays disabled until
2.5 seconds after typing starts, so the prompt is accepted late (`slowsend`;
the content scripts wait up to 4 seconds for it). Each stub also records whether its editor had focus
when the prompt was typed. No request leaves the machine: every URL is answered by a
Playwright route.

## Requirements

- Google Chrome installed (the tests launch it with `channel: 'chrome'`).
- Node.js 18 or newer.
- Playwright available in some local `node_modules`. Nothing is installed in
  this repository. If `playwright` cannot be found by normal module
  resolution from `tests/`, point the tests at a folder whose `node_modules`
  contains it; without either, the scripts stop with a one-line message:

```sh
export MULTAI_PLAYWRIGHT_DIR=/path/to/a/project/with/playwright
```

## Run

```sh
node tests/test-cockpit.mjs              # everything, about 7 minutes
node tests/test-cockpit.mjs answers judge # selected sections
node tests/shots.mjs                     # screenshots of the core views
node tests/shots.mjs --figures           # also regenerate figures/*.png
```

Sections: `firstrun sendrace answers judge history failsafe errors focus
reading long sites keys composer layout options`. Screenshots go to `tests/out/` (ignored by git) or to
`MULTAI_TEST_OUT`. The pages are served at `http://localhost:8145` by default
(only inside the test browser; no server is started); `MULTAI_TEST_BASE`
changes it.

Some checks wait for real timeouts (a frame that does not answer within 20
seconds, an answer that does not start within 30 seconds, a reply after 35
seconds, the slow watch after an answer finishes), so a full run takes a few
minutes.

Known limit: in headless Chrome, a stub's editor reports focus while the
prompt is typed even when the frame is inert, so the "editor had focus"
checks cannot tell an inert frame from a normal one. The "covered frames are
not inert" check guards that case.
