// Test harness: headless Chrome through Playwright, a mocked chrome.* API,
// the manifest CSP on extension pages, and stub provider pages served at the
// real provider URLs. Each stub runs the real _runtime.js, the real
// anti-framebust.js and the provider's real content.js against a small fake
// chat page that simulates generation, so the postMessage protocol is the
// real one. Nothing is fetched from the network: every request is answered
// by a Playwright route.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Playwright is not installed in this repository. It is taken from
// MULTAI_PLAYWRIGHT_DIR (a folder whose node_modules contains playwright) if
// set, otherwise from normal module resolution.
async function loadChromium() {
  const dir = process.env.MULTAI_PLAYWRIGHT_DIR;
  if (dir) return createRequire(path.join(path.resolve(dir), 'index.js'))('playwright').chromium;
  try { return (await import('playwright')).chromium; } catch (_) { /* fall through */ }
  console.error('Playwright not found: set MULTAI_PLAYWRIGHT_DIR to a folder whose node_modules contains playwright (see tests/README.md).');
  process.exit(2);
}
const chromium = await loadChromium();

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..');
export const BASE = process.env.MULTAI_TEST_BASE || 'http://localhost:8145';
export const OUT = process.env.MULTAI_TEST_OUT || path.join(REPO, 'tests', 'out');
const MOCK = fs.readFileSync(path.join(HERE, 'chrome-mock.js'), 'utf8').replace('__BASE__', BASE);
const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.json'), 'utf8'));
const CSP = manifest.content_security_policy.extension_pages;

export const ALL = ['chatgpt', 'claude', 'gemini', 'grok', 'meta', 'deepseek', 'qwen'];
export const HOSTS = {
  'chatgpt.com': 'chatgpt',
  'claude.ai': 'claude',
  'gemini.google.com': 'gemini',
  'grok.com': 'grok',
  'www.meta.ai': 'meta',
  'chat.deepseek.com': 'deepseek',
  'chat.qwen.ai': 'qwen'
};

// Fake page parts per provider. Each matches the first selector of that
// provider's content script: composer, send button, assistant message, stop
// button and copy button (Gemini's script has no copy selector).
const DOM = {
  chatgpt: { composer: '<div id="prompt-textarea" contenteditable="true"></div>', send: '<button type="button" data-testid="send-button" id="stub-send">Send</button>', reply: 'div data-message-author-role="assistant"', stop: '<button type="button" data-testid="stop-button">Stop</button>', copy: '<button type="button" data-testid="copy-turn-action-button">Copy</button>' },
  claude: { composer: '<fieldset><div contenteditable="true" class="ProseMirror"></div></fieldset>', send: '<button type="button" aria-label="Send message" id="stub-send">Send</button>', reply: 'div class="font-claude-message"', stop: '<button type="button" aria-label="Stop response">Stop</button>', copy: '<button type="button" aria-label="Copy response">Copy</button>' },
  gemini: { composer: '<rich-textarea><div contenteditable="true" class="ql-editor"></div></rich-textarea>', send: '<button type="button" aria-label="Send message" id="stub-send">Send</button>', reply: 'message-content class="model-response-text"', stop: '<button type="button" aria-label="Stop response">Stop</button>', copy: '' },
  grok: { composer: '<form onsubmit="return false"><textarea aria-label="Message Grok"></textarea></form>', send: '<button type="button" aria-label="Send" id="stub-send">Send</button>', reply: 'div class="response-content-markdown"', stop: '<button type="button" aria-label="Stop">Stop</button>', copy: '<button type="button" aria-label="Copy">Copy</button>' },
  meta: { composer: '<textarea placeholder="Ask Meta AI"></textarea>', send: '<button type="button" aria-label="Send" id="stub-send">Send</button>', reply: 'div data-testid="assistant-message"', stop: '<button type="button" aria-label="Stop">Stop</button>', copy: '<button type="button" aria-label="Copy">Copy</button>' },
  deepseek: { composer: '<textarea id="chat-input"></textarea>', send: '<div role="button" aria-label="Send" id="stub-send">Send</div>', reply: 'div class="ds-markdown"', stop: '<button type="button" aria-label="Stop">Stop</button>', copy: '<button type="button" aria-label="Copy">Copy</button>' },
  qwen: { composer: '<textarea id="chat-input"></textarea>', send: '<button type="button" id="send-message-button">Send</button>', reply: 'div class="markdown-body"', stop: '<button type="button" aria-label="Stop">Stop</button>', copy: '<button type="button" aria-label="Copy">Copy</button>' }
};

// How long each stub takes to write its answer, in ms (different speeds).
const DURATION = { chatgpt: 4000, claude: 3000, gemini: 4500, grok: 5000, meta: 3500, deepseek: 3500, qwen: 3200 };

// A long neutral answer (about 900 words) for the 'long' scenario.
const LONG = Array.from({ length: 12 }, (_, k) => `Part ${k + 1}. ` + 'Reversing a list can be done in place or by making a copy, and the right choice depends on whether other code still needs the original order of the items. '.repeat(2) + 'Slicing with a negative step makes a new list, while the reverse method changes the list itself and returns nothing.').join('\n\n');

// Neutral sample answers to a harmless question. The stubs never put
// statements about real products or people into the mouths of named models.
const SAMPLES = {
  chatgpt: [
    'There are three common ways to reverse a list in Python.',
    '',
    '1. **In place** with `list.reverse()`:',
    '',
    '```python',
    'items = [1, 2, 3]',
    'items.reverse()',
    'print(items)  # [3, 2, 1]',
    '```',
    '',
    '2. As a new list with slicing: `items[::-1]`.',
    '3. As an iterator with `reversed(items)`.',
    '',
    '| Method | Changes the original | Returns |',
    '| --- | --- | --- |',
    '| `items.reverse()` | yes | `None` |',
    '| `items[::-1]` | no | a new list |',
    '| `reversed(items)` | no | an iterator |',
    '',
    '- Use `reverse()` when you do not need the original order.',
    '- Use slicing when you need a copy.'
  ].join('\n'),
  claude: [
    'Use slicing to get a reversed copy:',
    '',
    '```python',
    'reversed_items = items[::-1]',
    '```',
    '',
    'If you want to change the list itself, call `items.reverse()`. It returns `None`, so do not assign its result.'
  ].join('\n'),
  gemini: 'You can reverse a list in place with items.reverse(), or make a reversed copy with items[::-1].\n\nIf you only need to loop over the items backwards, reversed(items) avoids making a copy.',
  grok: 'Short answer: `items[::-1]` for a copy, `items.reverse()` to reverse in place.',
  meta: 'Call items.reverse() to reverse the list in place.',
  deepseek: [
    'Two options:',
    '',
    '- `items.reverse()` reverses the list in place and returns `None`.',
    '- `list(reversed(items))` builds a new list and leaves `items` unchanged.',
    '',
    'For very large lists, `reversed()` is useful because it does not copy until you ask for a list.'
  ].join('\n'),
  qwen: 'Use items[::-1] for a reversed copy.'
};

// What a stub answers to a prompt.
function replyFor(id, prompt, n, scenario) {
  if (scenario === 'long' && /reverse a list/i.test(prompt)) return LONG;
  if (/^Several AI models answered/.test(prompt)) {
    return 'Sample verdict from the test harness.\n\n- Answer 1 shows three methods and a table.\n- Answer 2 is shorter and also correct.\n\nBoth answers are correct; Answer 1 is more complete.';
  }
  if (/reverse a list/i.test(prompt)) return SAMPLES[id];
  if (/markup test/i.test(prompt) && id === 'claude') {
    return 'This sample reply for the markup test contains markup that must be shown as text: <img src=x onerror="window.__xss=1"> and <script>window.__xss=2</script> end.';
  }
  const line = `Sample answer ${n} from the ${id} test stub to: ${prompt.slice(0, 60)}.`;
  return `${line}\n\n${line} It has a second paragraph so that the text grows over several seconds.`;
}

// Roughly what a chat site shows on screen for Markdown: the markers are gone.
function displayText(md) {
  return md
    .replace(/^```.*$/gm, '')
    .replace(/^\s*\|?\s*-{3}.*$/gm, '')
    .replace(/\*\*|`|^#+\s*/gm, '')
    .replace(/^\s*([-*+]|\d+\.)\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\n{3,}/g, '\n\n');
}

// Makes the real runtime accept messages from the localhost cockpit: the
// runtime checks e.origin === chrome-extension://<id> and replies to that
// origin, so the shim rewrites both directions.
const SHIM = `
Object.defineProperty(window, 'chrome', { value: { runtime: { id: 'mockextid' } }, configurable: true, writable: true });
(function () {
  const EXT = 'chrome-extension://mockextid', COCKPIT = '${BASE}';
  const add = window.addEventListener.bind(window);
  window.addEventListener = function (type, fn, opts) {
    if (type !== 'message') return add(type, fn, opts);
    return add('message', (e) => {
      if (e.origin !== COCKPIT) return;
      const src = e.source;
      window.__received.push(e.data && e.data.type);
      fn({ data: e.data, origin: EXT, source: { postMessage: (m, t) => src.postMessage(m, t === EXT ? COCKPIT : t) } });
    }, opts);
  };
})();`;

const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8');

// 'oldruntime': a content script from before multai:peek-reply existed; it
// answers that message with multai:error ("unknown message").
const runtimeFor = scenario => {
  const src = read('src/providers/_runtime.js');
  return scenario === 'oldruntime' ? src.replace("case 'multai:peek-reply':", "case 'multai:peek-reply-removed':") : src;
};

function stubHtml(id, scenario) {
  const d = DOM[id];
  const loggedOut = scenario === 'loggedout';
  const body = loggedOut
    ? '<main><h1>Log in</h1><button type="button">Log in</button></main>'
    : `<main><div id="thread"></div>${d.composer}${d.send}<input type="file" multiple></main>`;
  const scripts = scenario === 'silent' ? '' : `<script>${SHIM}</script><script>${read('src/shared/anti-framebust.js')}</script><script>${runtimeFor(scenario)}</script><script>${read(`src/providers/${id}/content.js`)}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${id} stub</title>
<style>body{font:14px system-ui;margin:12px;background:#fff;color:#222} textarea,[contenteditable]{display:block;width:90%;min-height:40px;border:1px solid #999;margin:8px 0;padding:4px} #thread>*{display:block;margin:6px 0;padding:6px;white-space:pre-wrap} .user-msg{background:#f3f3f3} #thread [data-reply]{background:#eef}</style>
<script>window.__received=[];window.__sent=[];window.__files=[];window.__copies=0;</script></head>
<body><p class="stub-label">${id} test stub (${scenario})</p>${body}
<script>
(function(){
  const SCENARIO = ${JSON.stringify(scenario)};
  const DURATION = ${DURATION[id]};
  const REPLY_TAG = ${JSON.stringify(d.reply)};
  const STOP = ${JSON.stringify(d.stop)}, COPY = ${JSON.stringify(d.copy)};
  const replyFor = ${replyFor.toString().replace(/<\/script/gi, '<\\/script')};
  const displayText = ${displayText.toString()};
  const SAMPLES = ${JSON.stringify(SAMPLES)};
  const LONG = ${JSON.stringify(LONG)};
  const composer = document.querySelector('main textarea, main [contenteditable="true"]');
  // Qwen's send button keeps the id its content script looks for.
  const send = document.getElementById('stub-send') || document.getElementById('send-message-button');
  const input = document.querySelector('input[type=file]');
  const thread = document.getElementById('thread');
  const html = s => { const t = document.createElement('template'); t.innerHTML = s; return t.content.firstChild; };
  if (input) input.addEventListener('change', () => { for (const f of input.files) window.__files.push(f.name); });
  let n = 0;
  if (send && composer) send.addEventListener('click', () => {
    const text = composer.tagName === 'TEXTAREA' ? composer.value : composer.innerText;
    window.__sent.push(text);
    if (composer.tagName === 'TEXTAREA') composer.value = ''; else composer.textContent = '';
    const user = document.createElement('div');
    user.className = 'user-msg';
    user.textContent = text;
    thread.appendChild(user);
    typedOnce = false;
    if (SCENARIO === 'noanswer') return;          // accepts the prompt, never answers
    n++;
    const md = replyFor(${JSON.stringify(id)}, text, n, SCENARIO);
    generate(md);
  });

  // Scenarios: default (stop button while writing, copy button after),
  // 'nostop' (no stop button; pauses 5 s in the middle), 'resume' (looks
  // finished, then writes on 6 s later), 'late' (starts after 35 s), 'long'.
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function grow(el, from, to, ms) {
    const steps = Math.max(6, Math.round(ms / 200));
    for (let i = 1; i <= steps; i++) {
      await sleep(ms / steps);
      el.textContent = from + to.slice(0, Math.ceil(to.length * i / steps));
    }
  }
  async function generate(md) {
    const stop = SCENARIO === 'nostop' ? null : html(STOP);
    let copyMd = md;
    let copyBtn = null;
    const showCopy = (el) => {
      if (!COPY || copyBtn) return;
      copyBtn = html(COPY);
      copyBtn.addEventListener('click', () => { window.__copies++; navigator.clipboard.writeText(copyMd); });
      el.after(copyBtn);
    };
    await sleep(SCENARIO === 'late' ? 35000 : 300);
    if (stop) document.querySelector('main').appendChild(stop);
    const [tag, ...attrs] = REPLY_TAG.split(' ');
    const el = document.createElement(tag);
    for (const a of attrs) { const m = /([\\w-]+)="([^"]*)"/.exec(a); if (m) el.setAttribute(m[1], m[2]); }
    el.setAttribute('data-reply', '');
    thread.appendChild(el);
    const shown = displayText(md);
    if (SCENARIO === 'nostop') {
      const half = Math.floor(shown.length / 2);
      await grow(el, '', shown.slice(0, half), DURATION / 2);
      await sleep(5000);
      await grow(el, shown.slice(0, half), shown.slice(half), DURATION / 2);
    } else if (SCENARIO === 'resume') {
      const cut = md.indexOf('\\n\\n') > 0 ? md.indexOf('\\n\\n') : Math.floor(md.length / 2);
      copyMd = md.slice(0, cut);
      const first = displayText(copyMd);
      await grow(el, '', first, DURATION);
      stop.remove();
      showCopy(el);
      await sleep(6000);
      document.querySelector('main').appendChild(stop);
      copyMd = md;
      await grow(el, first, shown.slice(first.length), DURATION);
    } else {
      await grow(el, '', shown, SCENARIO === 'long' ? 5000 : DURATION);
    }
    if (stop) stop.remove();
    showCopy(el);
  }

  // Record, when the runtime starts typing, whether the composer has focus.
  window.__typing = [];
  let typedOnce = false;
  const record = () => {
    if (typedOnce) return;
    typedOnce = true;
    window.__typing.push({ active: document.activeElement === composer, hasFocus: document.hasFocus() });
    // 'slowsend': the send button becomes enabled 2.5 s after typing starts
    // (the content scripts wait up to 4 s for it), so the prompt is accepted late.
    if (SCENARIO === 'slowsend' && send) setTimeout(() => { send.disabled = false; send.removeAttribute('aria-disabled'); }, 2500);
  };
  if (SCENARIO === 'slowsend' && send) {
    const lock = () => { send.disabled = true; send.setAttribute('aria-disabled', 'true'); };
    lock();
    send.addEventListener('click', () => setTimeout(lock, 0));
  }
  if (composer) {
    composer.addEventListener('beforeinput', record, true);
    composer.addEventListener('input', record, true);
  }
})();
</script>${scripts}</body></html>`;
}

export async function launch() {
  return chromium.launch({ headless: true, channel: 'chrome' });
}

const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', json: 'application/json' };

// scenarios: { [providerId]: 'ok' | 'noanswer' | 'loggedout' | 'silent' | 'blocked' | 'oldruntime' }
export async function newPage(browser, { width = 1440, height = 900, scenarios = {}, colorScheme = 'light', reducedMotion = 'no-preference' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const page = await ctx.newPage();
  const problems = [];
  const watch = (p) => {
    p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`[console.${m.type()}] ${m.text()}`); });
    p.on('pageerror', e => problems.push(`[pageerror] ${e.message}`));
  };
  watch(page);
  ctx.on('page', p => { if (p !== page) watch(p); });
  ctx.on('requestfailed', r => { if (!r.url().startsWith('blob:')) problems.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`); });
  ctx.on('response', r => { if (r.status() >= 400) problems.push(`[http ${r.status()}] ${r.url()}`); });
  await ctx.addInitScript({ content: MOCK });
  const baseRe = new RegExp('^' + BASE.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '/');
  await ctx.route(baseRe, async route => {
    const u = new URL(route.request().url());
    const file = path.join(REPO, decodeURIComponent(u.pathname));
    if (!file.startsWith(REPO + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return route.fulfill({ status: 404, body: 'not found' });
    }
    const ext = path.extname(file).slice(1);
    const headers = { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-store' };
    if (ext === 'html') headers['content-security-policy'] = CSP;
    await route.fulfill({ status: 200, headers, body: fs.readFileSync(file) });
  });
  await ctx.route(/^https:\/\/(chatgpt\.com|claude\.ai|gemini\.google\.com|grok\.com|www\.meta\.ai|chat\.deepseek\.com|chat\.qwen\.ai)\//, async route => {
    const host = new URL(route.request().url()).hostname;
    const id = HOSTS[host];
    const scenario = ctx.__scenarios?.[id] || 'ok';
    if (scenario === 'blocked') {
      return route.fulfill({ status: 200, contentType: 'text/html', headers: { 'x-frame-options': 'DENY' }, body: '<p>blocked</p>' });
    }
    await route.fulfill({ status: 200, contentType: 'text/html', body: stubHtml(id, scenario) });
  });
  // Anything else would be a request to the real network: refuse it.
  await ctx.route(/^https?:\/\/(?!localhost)/, route => {
    const h = new URL(route.request().url()).hostname;
    if (HOSTS[h]) return route.fallback();
    problems.push(`[unexpected request] ${route.request().url()}`);
    return route.abort();
  });
  ctx.__scenarios = { ...scenarios };
  return { ctx, page, problems };
}

export function frameFor(page, id) {
  const host = Object.keys(HOSTS).find(h => HOSTS[h] === id);
  return page.frames().find(f => f.url().includes(host));
}

export async function setStorage(page, obj) {
  await page.evaluate(o => localStorage.setItem('__mockStorage', JSON.stringify(o)), obj);
}

export async function getStorage(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('__mockStorage') || '{}'));
}

// Open the cockpit with the given stored record (or none: first run).
export async function openCockpit(browser, { storage, width = 1440, height = 900, scenarios, colorScheme, reducedMotion } = {}) {
  const r = await newPage(browser, { width, height, scenarios, colorScheme, reducedMotion });
  // Write the storage on a page of the same origin that loads no frames.
  await r.page.goto(`${BASE}/assets/icon.svg`, { waitUntil: 'domcontentloaded' });
  await setStorage(r.page, storage || {});
  await r.page.goto(`${BASE}/src/cockpit/cockpit.html`, { waitUntil: 'domcontentloaded' });
  await r.page.waitForSelector('#chips .chip');
  return r;
}

export async function waitReady(page, ids, timeout = 12000) {
  try {
    await page.waitForFunction((ids) => ids.every(id => {
      const chip = document.querySelector(`#chips .chip[data-provider="${id}"]`);
      return chip && ['ready', 'signin', 'busy'].includes(chip.dataset.key);
    }), ids, { timeout });
    return true;
  } catch (_) {
    return false;
  }
}

export function stubEval(page, id, fn, arg) {
  const f = frameFor(page, id);
  return f ? f.evaluate(fn, arg) : Promise.resolve(undefined);
}
