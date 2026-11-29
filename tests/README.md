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
`<script>` text. No request leaves the machine: every URL is answered by a
Playwright route.

## Requirements

- Google Chrome installed (the tests launch it with `channel: 'chrome'`).
- Node.js 18 or newer.
- Playwright available in some local `node_modules`. Nothing is installed in
  this repository. Point the tests at the folder that contains
  `node_modules/playwright`:

```sh
export MULTAI_PLAYWRIGHT_DIR=/path/to/a/project/with/playwright
```

## Run

```sh
node tests/test-cockpit.mjs              # everything, about 5 minutes
node tests/test-cockpit.mjs answers judge # selected sections
node tests/shots.mjs                     # screenshots of the core views
node tests/shots.mjs --figures           # also regenerate figures/*.png
```

Sections: `firstrun answers judge history failsafe errors sites keys composer
layout options`. Screenshots go to `tests/out/` (ignored by git) or to
`MULTAI_TEST_OUT`. The pages are served at `http://localhost:8145` by default
(only inside the test browser; no server is started); `MULTAI_TEST_BASE`
changes it.

Some checks wait for real timeouts (a frame that does not answer within 20
seconds, an answer that does not start within 30 seconds), so a full run
takes a few minutes.
