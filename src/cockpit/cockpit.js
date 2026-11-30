import { PROVIDERS, DEFAULT_CREW, getProvider } from '../shared/providers.js';
import { MSG, sendToPane } from '../shared/messaging.js';
import { MAX_ATTACHMENT_BYTES, formatSize, truncateName } from '../shared/attachments.js';
import { takeBaseline, readAnswer, readNow } from './reader.js';
import {
  buildRound, paintAnswer, layoutRound, toggleReading, addVerdict,
  openJudgeEditor, closeJudgeEditor, isTerminal
} from './round-view.js';
import {
  HISTORY_KEY, loadHistory, saveRound, deleteRound, matches, roundToMarkdown, promptTitle, MAX_ROUNDS
} from './history.js';

const STATE_KEY = 'multai.state';
const LIBRARY_KEY = 'multai.library';

const DEFAULT_STATE = {
  crew: [...DEFAULT_CREW],   // models the composer sends to (chips that are on)
  maxPerRow: 3,              // Sites view, tiles layout
  layoutMode: 'grid',        // Sites view: 'grid' (tiles) | 'tabs'
  activeTab: null,           // Sites view, tabs layout
  sitesFocus: null,          // Sites view: one site shown alone (Focus)
  view: 'answers'            // 'answers' | 'sites'
};

const state = structuredClone(DEFAULT_STATE);
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? 'Cmd' : 'Ctrl';
const MIN_TILE_HEIGHT = 560;   // a real site needs room for its header and input

const panes = {};             // { [providerId]: { iframe, origin, ready, state, element, fallback } }
let attachments = [];
let library = [];
let rounds = [];              // the current conversation
let temporary = false;        // set by Temporary chat until New chat or reload
let pastView = null;          // a past round being read, or null
let history = [];             // cached list for the Past questions panel
const readers = new Map();    // providerId -> { round, answer, ctl }
const inFlight = new Set();   // providers with a prompt being typed and sent right now
const isBusy = id => !!readers.get(id)?.ctl.busy();

/* ---------- Storage ---------- */

function adoptState(saved) {
  const valid = new Set(PROVIDERS.map(p => p.id));
  Object.assign(state, structuredClone(DEFAULT_STATE), saved || {});
  if (!Array.isArray(state.crew)) state.crew = [...DEFAULT_CREW];
  state.crew = [...new Set(state.crew)].filter(id => valid.has(id));
  state.maxPerRow = clamp(Number(state.maxPerRow) || 3, 1, 4);
  if (state.layoutMode !== 'tabs') state.layoutMode = 'grid';
  if (state.view !== 'sites') state.view = 'answers';
  if (!valid.has(state.sitesFocus)) state.sitesFocus = null;
  // Fields of version 0.1 that no longer exist.
  for (const k of ['focusReturn', 'benchCollapsed', 'controlsCollapsed', 'promptCollapsed', 'rowHeights']) delete state[k];
}

async function loadState() {
  const saved = await chrome.storage.local.get(STATE_KEY);
  // The first run opens Answers: its empty state lists the selected models
  // and whether each site is ready, with Open site where sign-in is needed.
  adoptState(saved[STATE_KEY]);
  render();
}

function saveState() {
  return chrome.storage.local.set({ [STATE_KEY]: state })
    .catch(err => console.warn('[multai] could not save state', err));
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  if (STATE_KEY in changes) {
    const next = changes[STATE_KEY].newValue;
    if (next && JSON.stringify(next.crew) === JSON.stringify(state.crew)) return;
    const keep = { view: state.view, sitesFocus: state.sitesFocus };
    adoptState(next);
    Object.assign(state, keep);
    render();
  }
  if (LIBRARY_KEY in changes) {
    library = changes[LIBRARY_KEY].newValue || [];
    if (!document.getElementById('library-popup').hidden) renderLibrary();
  }
  if (HISTORY_KEY in changes) refreshHistory();
});

function ask(providerId, message, timeoutMs = 10000) {
  const pane = panes[providerId];
  const provider = getProvider(providerId);
  return sendToPane(pane?.iframe, pane?.origin || provider?.origin, message, { timeoutMs });
}

async function loadLibrary() {
  const saved = await chrome.storage.local.get(LIBRARY_KEY);
  library = saved[LIBRARY_KEY] || [];
}

async function saveLibrary() {
  await chrome.storage.local.set({ [LIBRARY_KEY]: library });
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
const label = id => getProvider(id)?.label || id;

/* ---------- Render ---------- */

function render() {
  ensurePanes();
  renderView();
  renderChips();
  renderSitesBar();
  renderSitesIntro();
  layoutSites();
  renderEmpty();
}

// The sign-in bar of the Sites view: shown exactly while the view is Sites
// and a selected model needs sign-in. Tile height depends on the bar.
function renderSitesIntro() {
  const intro = document.getElementById('sites-intro');
  const show = state.view === 'sites' && state.crew.some(id => readiness(id).key === 'signin');
  if (intro.hidden === !show) return;
  intro.hidden = !show;
  layoutSites();
}

function setView(view) {
  const next = view === 'sites' ? 'sites' : 'answers';
  if (state.view === next) return;
  state.view = next;
  saveState();
  renderView();
  renderSitesIntro();
  layoutSites();
  if (next === 'answers') requestAnimationFrame(() => rounds.forEach(layoutRound));
}

function renderView() {
  document.body.dataset.view = state.view;
  for (const b of document.querySelectorAll('[data-view-btn]')) {
    b.setAttribute('aria-pressed', String(b.dataset.viewBtn === state.view));
  }
  document.getElementById('answers').inert = state.view !== 'answers';
  applyCover();
}

// While the Answers layer covers the sites, keep them out of keyboard
// navigation and the accessibility tree, but never make the frames inert:
// an inert frame cannot take focus, and the content scripts focus the
// site's editor while they type a prompt (rich-text editors ignore input
// without focus). Focus that a covered frame takes is handed back by
// reclaimFocus().
function applyCover() {
  const covered = state.view === 'answers';
  const sites = document.getElementById('sites');
  if (covered) sites.setAttribute('aria-hidden', 'true'); else sites.removeAttribute('aria-hidden');
  document.getElementById('sites-bar').inert = covered;
  for (const head of sites.querySelectorAll('.pane-header, .pane-fallback')) head.inert = covered;
  for (const f of sites.querySelectorAll('iframe')) {
    if (covered) f.setAttribute('tabindex', '-1'); else f.removeAttribute('tabindex');
  }
}

/* ---------- Focus while the sites are covered ---------- */

let lastCockpitFocus = null;
document.addEventListener('focusin', (e) => {
  if (e.target instanceof Element && !e.target.closest('#sites')) lastCockpitFocus = e.target;
});

function coveredFrameWithFocus() {
  const el = document.activeElement;
  if (state.view !== 'answers' || !el || el.tagName !== 'IFRAME' || !el.closest('#sites')) return null;
  return el.closest('.pane')?.dataset.provider || null;
}

// A covered site took focus (it focused its own input after a load, or Tab
// reached it): give focus back, except while MultAI is typing into it.
function reclaimFocus() {
  const id = coveredFrameWithFocus();
  if (!id || inFlight.has(id)) return;
  const back = lastCockpitFocus && document.contains(lastCockpitFocus) && lastCockpitFocus.offsetParent ? lastCockpitFocus : document.getElementById('prompt');
  back.focus();
}
window.addEventListener('blur', () => setTimeout(reclaimFocus, 0));

// After a send in the Answers view, the text box gets focus back unless the
// user has moved on to another control of the cockpit.
function focusComposerAfterSend() {
  if (state.view !== 'answers') return;
  const el = document.activeElement;
  const elsewhere = el && el !== document.body && el.tagName !== 'IFRAME' && !el.closest('#sites') && el.id !== 'prompt'
    && (el.matches('input, textarea, select, [contenteditable="true"]'));
  if (!elsewhere) document.getElementById('prompt').focus();
}

/* ---------- Sites ----------
 * Panes are created once per selected model and kept in the DOM. A model
 * whose chip is turned off keeps its pane (hidden), so turning it on again
 * does not reload the site.
 *
 * Layout arrangement (why the frames are never hidden while in use): Chrome
 * throttles rendering in cross-origin frames that are display:none or
 * outside the viewport, and some chat sites stop updating their page then.
 * So the selected panes always keep a real size inside the visible stage:
 * - Sites view, Tiles: a grid that fits the stage when it can.
 * - Sites view, Tabs or Focus: every pane fills the stage, stacked in one
 *   grid cell; the chosen one is on top.
 * - Answers view: the same stack as Tabs, and the Answers layer (opaque,
 *   z-index above) covers it. The frames are laid out, rendered and inside
 *   the viewport; they are only painted over.
 */

function ensurePanes() {
  const grid = document.getElementById('grid');
  for (const id of state.crew) {
    if (!panes[id]?.element) {
      const provider = getProvider(id);
      if (provider) grid.appendChild(createPane(provider));
    }
  }
}

function sitesMode() {
  if (state.view === 'answers') return 'stack';
  if (state.sitesFocus && state.crew.includes(state.sitesFocus)) return 'focus';
  return state.layoutMode === 'tabs' ? 'tabs' : 'grid';
}

function layoutSites() {
  const grid = document.getElementById('grid');
  const mode = sitesMode();
  grid.dataset.mode = mode;
  const shown = state.crew.filter(id => panes[id]?.element);
  let top = null;
  if (mode === 'focus') top = state.sitesFocus;
  if (mode === 'tabs') {
    if (!shown.includes(state.activeTab)) state.activeTab = shown[0] || null;
    top = state.activeTab;
  }
  for (const [id, pane] of Object.entries(panes)) {
    const idx = state.crew.indexOf(id);
    pane.element.classList.toggle('is-hidden', idx === -1);
    pane.element.style.order = idx === -1 ? '' : String(idx);
    pane.element.classList.toggle('is-top', id === top);
    updateFocusButton(id);
  }
  if (mode === 'grid') {
    const cols = Math.max(1, Math.min(state.maxPerRow, shown.length));
    const rows = Math.max(1, Math.ceil(shown.length / cols));
    const sites = document.getElementById('sites');
    const bar = document.getElementById('sites-bar');
    // One row: tiles take the full stage height. Several rows: each at least
    // MIN_TILE_HEIGHT (or the stage height if smaller), and the stage scrolls.
    const full = Math.max(200, sites.clientHeight - bar.offsetHeight - 16);
    const shared = Math.floor((full - (rows - 1) * 12) / rows);
    const rowH = rows === 1 ? full : Math.min(full, Math.max(MIN_TILE_HEIGHT, shared));
    grid.style.setProperty('--cols', String(cols));
    grid.style.setProperty('--row-h', `${rowH}px`);
  }
  document.getElementById('show-all').hidden = mode !== 'focus';
  renderTabBar(mode);
  let empty = grid.querySelector('.grid-empty');
  if (!shown.length) {
    if (!empty) {
      empty = document.createElement('p');
      empty.className = 'grid-empty';
      empty.textContent = 'No model is selected. Turn one on with the chips under the text box.';
      grid.appendChild(empty);
    }
  } else if (empty) empty.remove();
}

function renderTabBar(mode) {
  const bar = document.getElementById('tab-bar');
  bar.replaceChildren();
  bar.hidden = mode !== 'tabs';
  if (mode !== 'tabs') return;
  for (const id of state.crew) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab';
    tab.textContent = label(id);
    tab.setAttribute('aria-pressed', String(id === state.activeTab));
    tab.addEventListener('click', () => setActiveTab(id));
    bar.appendChild(tab);
  }
}

function renderSitesBar() {
  for (const b of document.querySelectorAll('[data-layout]')) {
    b.setAttribute('aria-pressed', String(b.dataset.layout === state.layoutMode));
  }
  for (const b of document.querySelectorAll('[data-per-row]')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.perRow) === state.maxPerRow));
  }
  document.getElementById('per-row').hidden = state.layoutMode !== 'grid';
}

function setActiveTab(id) {
  state.activeTab = id;
  state.sitesFocus = null;
  saveState();
  layoutSites();
}

function setLayoutMode(mode) {
  state.layoutMode = mode === 'tabs' ? 'tabs' : 'grid';
  state.sitesFocus = null;
  saveState();
  renderSitesBar();
  layoutSites();
}

function setMaxPerRow(n) {
  state.maxPerRow = clamp(Number(n) || 3, 1, 4);
  saveState();
  renderSitesBar();
  layoutSites();
}

function focusPane(id) {
  state.sitesFocus = state.sitesFocus === id ? null : id;
  saveState();
  layoutSites();
}

function updateFocusButton(id) {
  const btn = panes[id]?.element?.querySelector('[data-pane-action="focus"]');
  if (!btn) return;
  const on = sitesMode() === 'focus' && state.sitesFocus === id;
  btn.textContent = on ? 'Show all' : 'Focus';
  btn.setAttribute('aria-pressed', String(on));
}

window.addEventListener('resize', () => requestAnimationFrame(() => {
  layoutSites();
  rounds.forEach(layoutRound);
  if (pastView) layoutRound(pastView);
}));

function createPane(provider) {
  const pane = document.createElement('div');
  pane.className = 'pane';
  pane.dataset.provider = provider.id;
  const name = provider.label;

  const head = document.createElement('div');
  head.className = 'pane-header';
  const title = document.createElement('span');
  title.className = 'pane-title';
  title.textContent = name;
  const status = document.createElement('span');
  status.className = 'pane-status';
  status.dataset.role = 'status';
  status.textContent = 'loading';
  const actions = document.createElement('div');
  actions.className = 'pane-actions';
  actions.setAttribute('role', 'toolbar');
  actions.setAttribute('aria-label', `${name} actions`);
  const act = (key, text, titleText) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pane-action';
    b.dataset.paneAction = key;
    b.textContent = text;
    b.title = titleText;
    actions.appendChild(b);
    return b;
  };
  act('new-chat', 'New chat', `Start a new conversation in ${name}`);
  act('reload', 'Reload', `Reload ${name}`);
  act('open-site', 'Open in tab', `Open this ${name} chat in a new tab`);
  act('focus', 'Focus', `Show only ${name}`);
  act('quote', 'Quote', `Quote the text selected in ${name} into the prompt`);
  head.append(title, status, actions);

  const body = document.createElement('div');
  body.className = 'pane-body';
  const iframe = document.createElement('iframe');
  iframe.src = provider.url;
  iframe.title = name;
  iframe.allow = 'clipboard-read; clipboard-write';
  iframe.referrerPolicy = 'no-referrer-when-downgrade';
  const fallback = document.createElement('div');
  fallback.className = 'pane-fallback';
  fallback.hidden = true;
  const strong = document.createElement('strong');
  strong.textContent = `${name} is not answering.`;
  const span = document.createElement('span');
  span.textContent = 'The page may still be loading, or the site refused to load inside a frame. You can open it in a normal tab; the other models keep working.';
  const fbActions = document.createElement('div');
  fbActions.className = 'pane-fallback-actions';
  for (const [key, text] of [['open-tab', 'Open in new tab'], ['retry', 'Retry']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-ghost';
    b.dataset.paneAction = key;
    b.textContent = text;
    fbActions.appendChild(b);
  }
  fallback.append(strong, span, fbActions);
  body.append(iframe, fallback);
  pane.append(head, body);

  const on = (key, fn) => pane.querySelector(`[data-pane-action="${key}"]`).addEventListener('click', fn);
  on('quote', () => quoteFromPane(provider.id));
  on('open-site', () => openPaneInTab(provider.id));
  on('reload', () => reloadPane(provider.id));
  on('focus', () => focusPane(provider.id));
  on('new-chat', () => newChatOn(provider.id));
  on('open-tab', () => openPaneInTab(provider.id));
  on('retry', () => reloadPane(provider.id));

  panes[provider.id] = { iframe, origin: null, fallback, ready: false, state: null, element: pane };

  iframe.addEventListener('load', () => {
    const p = panes[provider.id];
    if (!p) return;
    p.ready = false;
    updatePaneStatus(provider.id);
    startReadyWatchdog(provider.id);
    wakePane(provider.id);
  });
  startReadyWatchdog(provider.id);
  return pane;
}

function wakePane(providerId) {
  const pane = panes[providerId];
  if (!pane?.iframe) return;
  // The wake message carries no data, so it goes to any origin: a site may
  // redirect to a sibling host (meta.ai vs www.meta.ai). The reply's origin
  // is checked in the message router and then used for every later message.
  const send = () => {
    const cw = pane.iframe.contentWindow;
    if (!cw) return;
    try { cw.postMessage({ type: MSG.WAKE }, '*'); } catch (_) {}
  };
  if (pane.wakeTimer) clearInterval(pane.wakeTimer);
  send();
  const started = Date.now();
  pane.wakeTimer = setInterval(() => {
    if (!panes[providerId] || panes[providerId].ready || Date.now() - started > 25000) {
      clearInterval(pane.wakeTimer);
      pane.wakeTimer = null;
      return;
    }
    send();
  }, 500);
}

function startReadyWatchdog(providerId) {
  const pane = panes[providerId];
  if (!pane) return;
  if (pane.watchdog) clearTimeout(pane.watchdog);
  pane.noResponse = false;
  pane.watchdog = setTimeout(() => {
    if (!pane.ready && pane.fallback) {
      pane.noResponse = true;
      pane.fallback.hidden = false;
      pane.iframe.style.opacity = '0.15';
      updatePaneStatus(providerId);
    }
  }, 20000);
}

// One readiness word per model, used by the pane header and the chips.
function readiness(id) {
  const pane = panes[id];
  if (!pane) return { key: 'off', word: 'off', title: 'Not selected' };
  if (pane.noResponse) return { key: 'error', word: 'no response', title: 'The page did not answer within 20 seconds. Open Sites to retry, or open it in a tab.' };
  if (!pane.ready) return { key: 'loading', word: 'loading', title: 'Waiting for the page to load' };
  if (pane.state?.generating) return { key: 'busy', word: 'writing', title: 'The model is writing a reply' };
  if (pane.state && pane.state.ready === false) return { key: 'signin', word: 'sign in', title: 'No chat input found. Sign in on the Sites view, or close a dialog that covers the input.' };
  return { key: 'ready', word: 'ready', title: 'Ready for a prompt' };
}

function updatePaneStatus(id) {
  const el = panes[id]?.element?.querySelector('[data-role="status"]');
  if (el) {
    const r = readiness(id);
    el.textContent = r.word;
    el.title = r.title;
    el.dataset.key = r.key;
  }
  renderChip(id);
  renderSitesIntro();
  renderEmpty();
}

/* ---------- Composer chips ---------- */

function renderChips() {
  const box = document.getElementById('chips');
  box.replaceChildren();
  for (const p of PROVIDERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.provider = p.id;
    const dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'chip-name';
    name.textContent = p.label;
    const word = document.createElement('span');
    word.className = 'chip-state';
    b.append(dot, name, word);
    b.addEventListener('click', () => toggleCrew(p.id));
    box.appendChild(b);
    renderChip(p.id);
  }
}

function renderChip(id) {
  const b = document.querySelector(`#chips .chip[data-provider="${id}"]`);
  if (!b) return;
  const on = state.crew.includes(id);
  const r = on ? readiness(id) : { key: 'off', word: '', title: 'Not asked. Click to ask this model too.' };
  b.setAttribute('aria-pressed', String(on));
  b.dataset.key = r.key;
  b.querySelector('.chip-state').textContent = on && r.key !== 'ready' ? r.word : '';
  b.title = on ? `${label(id)}: ${r.title}. Click to stop asking it.` : `${label(id)}: ${r.title}`;
}

function toggleCrew(id) {
  state.crew = state.crew.includes(id) ? state.crew.filter(x => x !== id) : [...state.crew, id];
  if (state.sitesFocus && !state.crew.includes(state.sitesFocus)) state.sitesFocus = null;
  saveState();
  ensurePanes();
  applyCover();
  renderChips();
  renderSitesIntro();
  layoutSites();
  renderEmpty();
}

/* ---------- Pane actions ---------- */

async function getPaneCurrentUrl(providerId) {
  const pane = panes[providerId];
  if (!pane?.ready || !pane.iframe?.contentWindow) return pane?.iframe?.src || '';
  try {
    const res = await ask(providerId, { type: MSG.GET_URL }, 2000);
    return res.url || pane.iframe.src || '';
  } catch (_) {
    return pane.iframe.src || '';
  }
}

async function reloadPaneTo(providerId, url) {
  const p = panes[providerId];
  if (!p) return;
  const currentUrl = await getPaneCurrentUrl(providerId);
  // Hash-only temporary chat toggles (Grok/Gemini) may not trigger a load
  // event, and reloading can keep the page's current non-temporary route.
  // Navigate the iframe window directly so the site sees the target URL.
  if (currentUrl && currentUrl.split('#')[0] === url.split('#')[0]) {
    p.ready = false;
    p.state = null;
    if (p.fallback) p.fallback.hidden = true;
    if (p.iframe) p.iframe.style.opacity = '';
    updatePaneStatus(providerId);
    startReadyWatchdog(providerId);
    try { p.iframe.contentWindow.location.replace(url); } catch (_) { p.iframe.src = url; }
    setTimeout(() => wakePane(providerId), 250);
    return;
  }
  reloadPane(providerId, url);
}

function reloadPane(providerId, newUrl) {
  const p = panes[providerId];
  if (!p) return;
  p.ready = false;
  p.state = null;
  if (p.fallback) p.fallback.hidden = true;
  if (p.iframe) p.iframe.style.opacity = '';
  updatePaneStatus(providerId);
  p.iframe.src = newUrl || p.iframe.src;
  startReadyWatchdog(providerId);
}

async function openPaneInTab(providerId) {
  const pane = panes[providerId];
  const provider = getProvider(providerId);
  if (!provider) return;
  let url = provider.url;
  if (pane?.ready && pane.iframe?.contentWindow) {
    try {
      const res = await ask(providerId, { type: MSG.GET_URL }, 2000);
      if (res.url) url = res.url;
    } catch (_) { /* fall back to provider.url */ }
  }
  chrome.runtime.sendMessage({ type: 'multai:open-in-tab', url })
    .then(res => { if (res && res.ok === false) showBanner(`Could not open a tab: ${res.error}`); })
    .catch(err => showBanner(`Could not open a tab: ${err?.message || err}`));
}

async function newChatOn(providerId) {
  const pane = panes[providerId];
  const provider = getProvider(providerId);
  if (!pane?.ready) {
    if (pane) reloadPane(providerId, provider.url);
    return;
  }
  try {
    await ask(providerId, { type: MSG.NEW_CHAT });
  } catch (_) {
    reloadPane(providerId, provider.url);
  }
}

// "Open the site" from an answer: show that pane alone in the Sites view.
function openSite(providerId) {
  if (!state.crew.includes(providerId)) toggleCrew(providerId);
  state.sitesFocus = providerId;
  setView('sites');
  saveState();
  layoutSites();
  panes[providerId]?.element?.querySelector('.pane-title')?.scrollIntoView?.({ block: 'nearest' });
  panes[providerId]?.element?.querySelector('[data-pane-action="focus"]')?.focus();
}

function stopAllReaders(note) {
  for (const { ctl } of readers.values()) ctl.stop(note);
  readers.clear();
}

async function newConversationAll() {
  const crew = state.crew.slice();
  stopAllReaders('Stopped reading: a new chat was started.');
  rounds = [];
  temporary = false;
  closePast();
  renderConversation();
  renderTemporary();
  if (!crew.length) { showBanner('No model is selected.'); return; }
  await Promise.allSettled(crew.map(id => newChatOn(id)));
  showBanner(`Started a new chat on ${crew.length} site${crew.length === 1 ? '' : 's'}.`);
}

async function newTemporaryChatAll() {
  const crew = state.crew.slice();
  if (!crew.length) { showBanner('No model is selected.'); return; }
  stopAllReaders('Stopped reading: a temporary chat was started.');
  rounds = [];
  temporary = true;
  closePast();
  renderConversation();
  renderTemporary();
  const supported = [];
  const unsupported = [];
  const tasks = [];
  for (const id of crew) {
    const provider = getProvider(id);
    if (provider?.temporaryUrl) {
      tasks.push(reloadPaneTo(id, provider.temporaryUrl));
      supported.push(provider.label);
    } else if (provider) {
      unsupported.push(provider.label);
    }
  }
  if (tasks.length) await Promise.allSettled(tasks);
  const parts = [];
  if (supported.length) parts.push(`Temporary chat: ${supported.join(', ')}`);
  if (unsupported.length) parts.push(`Not supported: ${unsupported.join(', ')}`);
  showBanner(parts.join('. ') + '. Questions in this chat are not saved.', 6000);
}

function renderTemporary() {
  document.getElementById('temp-flag').hidden = !temporary;
}

/* ---------- Attachments ---------- */

function renderAttachments() {
  const el = document.getElementById('attachments');
  el.replaceChildren();
  el.hidden = attachments.length === 0;
  attachments.forEach((file, index) => {
    const chip = document.createElement('span');
    chip.className = 'attachment-chip';
    const n = document.createElement('span');
    n.className = 'name';
    n.textContent = truncateName(file.name);
    const s = document.createElement('span');
    s.className = 'size';
    s.textContent = formatSize(file.size);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'remove';
    x.textContent = '×';
    x.setAttribute('aria-label', `Remove ${file.name}`);
    x.addEventListener('click', () => { attachments.splice(index, 1); renderAttachments(); });
    chip.append(n, s, x);
    el.appendChild(chip);
  });
}

function addFiles(list) {
  const add = [];
  for (const f of list) {
    if (f.size > MAX_ATTACHMENT_BYTES) {
      showBanner(`${f.name} is ${formatSize(f.size)}, over the 32 MB per-file cap.`);
      continue;
    }
    add.push(f);
  }
  if (add.length) {
    attachments = [...attachments, ...add];
    renderAttachments();
  }
}

/* ---------- Answers view ---------- */

function newId() {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

const handlers = {
  openSite,
  copyAnswer: (a) => copyText(a.text, `${a.label} copied.`),
  quoteAnswer: (a, selected) => quoteIntoPrompt(a.label, selected || a.text),
  readAgain: (round, a, verdict) => readAgain(round, a, verdict),
  copyRound: (round) => copyText(roundToMarkdown(round), 'Round copied as Markdown.'),
  exportRound: (round) => downloadMarkdown(round),
  openJudge: (round) => openJudge(round),
  resend: (round, a) => resend(round, a),
  canResend: (round) => !round.past && rounds[rounds.length - 1] === round
};

function renderConversation() {
  const box = document.getElementById('conversation');
  box.replaceChildren(...rounds.map(r => r.el || buildRound(r, handlers)));
  box.hidden = !!pastView;
  requestAnimationFrame(() => rounds.forEach(layoutRound));
  renderEmpty();
}

function renderEmpty() {
  const empty = document.getElementById('empty');
  const show = !rounds.length && !pastView;
  empty.hidden = !show;
  if (!show) return;
  const anyReady = state.crew.some(id => readiness(id).key === 'ready');
  document.getElementById('empty-none-ready').hidden = anyReady;
  renderReadyList();
  const recent = history.slice(0, 3);
  const box = document.getElementById('empty-recent');
  box.hidden = !recent.length;
  const ul = document.getElementById('empty-recent-list');
  ul.replaceChildren(...recent.map(rec => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link';
    b.textContent = promptTitle(rec.prompt);
    b.addEventListener('click', () => openPast(rec.id));
    const t = document.createElement('span');
    t.className = 'muted';
    t.textContent = ` ${new Date(rec.at).toLocaleDateString()}`;
    li.append(b, t);
    return li;
  }));
}

// The empty state's list of the selected models, one numbered row each,
// with the same readiness as the chips. Rows are kept and updated in place
// so that focus on an "Open site" button survives a status change.
const READY_WORDS = { ready: 'ready', loading: 'loading', signin: 'needs sign-in', error: 'no response', busy: 'writing' };
function renderReadyList() {
  const list = document.getElementById('ready-list');
  const none = !state.crew.length;
  list.hidden = none;
  document.getElementById('ready-foot').hidden = none;
  document.getElementById('ready-none').hidden = !none;
  if (list.dataset.crew !== state.crew.join()) {
    list.dataset.crew = state.crew.join();
    list.replaceChildren(...state.crew.map((id, i) => {
      const li = document.createElement('li');
      li.className = 'ready-row';
      li.dataset.provider = id;
      const num = document.createElement('span');
      num.className = 'ready-num';
      num.textContent = String(i + 1);
      num.setAttribute('aria-hidden', 'true');
      const dot = document.createElement('span');
      dot.className = 'chip-dot';
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'ready-name';
      name.textContent = label(id);
      const word = document.createElement('span');
      word.className = 'ready-state';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn-ghost ready-open';
      open.textContent = 'Open site';
      open.setAttribute('aria-label', `Open site: ${label(id)}`);
      open.addEventListener('click', () => openSite(id));
      const line1 = document.createElement('div');
      line1.className = 'ready-line';
      line1.append(num, name);
      const line2 = document.createElement('div');
      line2.className = 'ready-line ready-sub';
      line2.append(dot, word);
      li.append(line1, line2, open);
      return li;
    }));
  }
  for (const li of list.children) {
    const r = readiness(li.dataset.provider);
    li.dataset.key = r.key;
    li.title = r.title;
    li.querySelector('.ready-state').textContent = READY_WORDS[r.key] || r.word;
    li.querySelector('.ready-open').hidden = !['signin', 'error'].includes(r.key);
  }
}

function makeAnswer(id, st, note = '') {
  return { id, label: label(id), state: st, text: '', markdown: false, ms: 0, note, updates: 0 };
}

// Start reading one model's answer into `a`.
function startReader(round, a, baseline, prompt, sentAt) {
  const old = readers.get(a.id);
  if (old) old.ctl.stop('Stopped reading: a new question was sent to this model.');
  const ctl = readAnswer({
    ask, id: a.id, baseline, prompt, sentAt,
    update: (patch) => { Object.assign(a, patch); paintAnswer(a); },
    // Called on every rest (an answer can be reopened if the site writes on).
    settled: () => { probePane(a.id); maybeSave(round); }
  });
  readers.set(a.id, { round, answer: a, ctl });
}

async function maybeSave(round) {
  if (round.temporary || round.past) return;
  const all = [...round.answers, ...(round.verdicts || [])];
  if (!all.every(x => isTerminal(x.state))) return;
  try {
    await saveRound(round);
  } catch (err) {
    console.warn('[multai] could not save the round', err);
  }
}

// The user's way out of any misread: read the site's last reply now.
async function readAgain(round, a) {
  if (isBusy(a.id)) { showBanner(`${a.label} is still being read. Wait until it has finished.`); return; }
  if (!panes[a.id]?.ready) { showBanner(`${a.label} is not loaded. Open the site to check it.`); return; }
  const r = await readNow(ask, a.id);
  if (!r) { showBanner(`No answer found on the ${a.label} page.`); return; }
  const changed = r.text !== a.text;
  Object.assign(a, { text: r.text, markdown: r.markdown, state: 'finished', note: 'Read again from the site. If the site has moved on to another reply, this is that reply.' });
  a.paintedText = null;
  paintAnswer(a);
  showBanner(changed ? `${a.label}: read again from the site.` : `${a.label}: the site shows the same answer.`);
  maybeSave(round);
}

/* ---------- Send ---------- */

let isSending = false;

function signedOut(id) {
  return panes[id]?.state && panes[id].state.ready === false;
}

async function send() {
  if (isSending) return;
  const promptEl = document.getElementById('prompt');
  const sendBtn = document.getElementById('send');
  const prompt = promptEl.value.trim();
  if (!prompt && attachments.length === 0) return;

  const active = state.crew.filter(id => getProvider(id));
  if (!active.length) { showBanner('No model is selected. Turn one on with the chips below the text box.', 6000); return; }
  const ready = active.filter(id => panes[id]?.ready && !signedOut(id));
  if (!ready.length) {
    showBanner('No selected site can take the prompt yet. Open Sites to sign in or wait for them to load.', 6000);
    return;
  }

  isSending = true;
  sendBtn.disabled = true;
  sendBtn.textContent = 'Sending';
  const rawPrompt = promptEl.value;
  const files = attachments.slice();
  const timeoutMs = files.length ? 120000 : 45000;

  // The round is drawn before anything is sent; a problem in the Answers
  // code must never stop the prompt from reaching the sites.
  let round = null;
  try {
    if (pastView) closePast();
    round = {
      id: newId(), at: Date.now(), prompt, files: files.map(f => f.name), temporary,
      answers: active.map(id => {
        if (ready.includes(id)) return makeAnswer(id, 'waiting');
        if (signedOut(id)) return { ...makeAnswer(id, 'signin', `${label(id)} is not signed in. Sign in on the site, then use Send again.`), unsent: true };
        return { ...makeAnswer(id, 'failed', `${label(id)} has not loaded, so the prompt was not sent there.`), unsent: true };
      }),
      verdicts: []
    };
    const previous = rounds[rounds.length - 1];
    rounds.push(round);
    // "Send again" belongs to the latest round only.
    if (previous) for (const x of previous.answers) if (x.unsent) paintAnswer(x);
    document.getElementById('conversation').appendChild(buildRound(round, handlers));
    renderEmpty();
    requestAnimationFrame(() => {
      layoutRound(round);
      if (state.view === 'answers') round.el.scrollIntoView({ block: 'start', behavior: 'auto' });
    });
  } catch (err) {
    console.warn('[multai] could not draw the round', err);
    round = null;
  }

  const baselines = await Promise.all(ready.map(id => takeBaseline(ask, id)));
  // Each model is handled as soon as its own send is done: a site that is
  // slow to take the prompt holds back only its own column. Its reader
  // counts time from that model's own send.
  const failures = [];
  await Promise.allSettled(ready.map(async (id, i) => {
    let error = null;
    inFlight.add(id);
    try {
      await ask(id, { type: MSG.BROADCAST, payload: { prompt, files } }, timeoutMs);
    } catch (err) {
      error = err;
    } finally {
      inFlight.delete(id);
    }
    const a = round?.answers.find(x => x.id === id);
    try {
      if (error) {
        failures[i] = `${label(id)}: ${friendlyError(error)}`;
        if (a) { Object.assign(a, { state: 'failed', unsent: true, note: `Not sent: ${friendlyError(error)}.` }); paintAnswer(a); }
        return;
      }
      if (a) {
        if (!baselines[i].ok) {
          Object.assign(a, { state: 'unreadable', note: `Sent. MultAI cannot read answers on this ${label(id)} page; read it on the site.` });
          paintAnswer(a);
        } else {
          startReader(round, a, baselines[i], prompt, Date.now());
        }
      }
    } catch (err) {
      console.warn('[multai] reader failed to start', id, err);
    }
    probePane(id);
    setTimeout(() => probePane(id), 1500);
  }));
  // Typing the prompt moved focus into a site; give it back.
  focusComposerAfterSend();
  if (round) maybeSave(round);

  // If any site took the prompt, the box is cleared; a column that did not
  // get it offers Send again. If none took it, the prompt stays in the box.
  const failed = failures.filter(Boolean);
  if (failed.length === ready.length) {
    showBanner(`Not sent to ${failed.join('; ')}. Your prompt is still in the box.`, 8000);
  } else {
    if (promptEl.value === rawPrompt) { promptEl.value = ''; autoGrow(); }
    attachments = attachments.filter(f => !files.includes(f));
    renderAttachments();
    if (failed.length) showBanner(`Not sent to ${failed.join('; ')}. Use Send again in that column.`, 8000);
  }
  isSending = false;
  sendBtn.disabled = false;
  sendBtn.textContent = 'Send';
}

// Send a round's prompt again to one model whose column did not get it
// (signed out or not loaded at send time, or the send failed). Files are not
// sent again.
async function resend(round, a) {
  if (isSending || inFlight.has(a.id) || isBusy(a.id)) { showBanner(`${a.label} is busy. Try again when it has finished.`); return; }
  await probePane(a.id);
  if (!panes[a.id]?.ready || signedOut(a.id)) { showBanner(`${a.label} is not ready yet. Open the site to check it.`); return; }
  Object.assign(a, { state: 'waiting', note: '', unsent: false, text: '', ms: 0, updates: 0 });
  paintAnswer(a);
  const baseline = await takeBaseline(ask, a.id);
  inFlight.add(a.id);
  try {
    await ask(a.id, { type: MSG.BROADCAST, payload: { prompt: round.prompt, files: [] } }, 45000);
  } catch (err) {
    Object.assign(a, { state: 'failed', unsent: true, note: `Not sent: ${friendlyError(err)}.` });
    paintAnswer(a);
    return;
  } finally {
    inFlight.delete(a.id);
    focusComposerAfterSend();
  }
  if (round.files?.length) showBanner(`Sent to ${a.label} without the attached files.`);
  if (!baseline.ok) {
    Object.assign(a, { state: 'unreadable', note: `Sent. MultAI cannot read answers on this ${a.label} page; read it on the site.` });
    paintAnswer(a);
    maybeSave(round);
    return;
  }
  startReader(round, a, baseline, round.prompt, Date.now());
  probePane(a.id);
}

function friendlyError(err) {
  const msg = String(err?.message || err || 'unknown error');
  if (msg.startsWith('timeout')) return 'no answer from the page (still loading, or signed out?)';
  if (msg === 'prompt input not found') return 'could not find the chat input (signed out?)';
  if (msg === 'pane not loaded') return 'the page is not loaded';
  return msg;
}

/* ---------- Judge ---------- */

let judgeRound = null;

function openJudge(round) {
  if (judgeRound && judgeRound !== round) closeJudgeEditor(judgeRound);
  judgeRound = round;
  const models = state.crew.map(id => ({
    id, label: label(id),
    ready: panes[id]?.ready && !signedOut(id) && !isBusy(id)
  }));
  openJudgeEditor(round, models, (choice) => sendJudge(round, choice), () => {
    closeJudgeEditor(round);
    judgeRound = null;
    round.el.querySelector('[data-act="judge"]')?.focus();
  });
}

async function sendJudge(round, { judge, ids, prompt }) {
  if (isBusy(judge)) { showBanner(`${label(judge)} is still writing. Wait until it has finished.`); return; }
  closeJudgeEditor(round);
  judgeRound = null;
  const v = { ...makeAnswer(judge, 'waiting'), judged: ids };
  round.verdicts.push(v);
  addVerdict(round, v, handlers);
  v.el.scrollIntoView({ block: 'nearest' });
  const baseline = await takeBaseline(ask, judge);
  const sentAt = Date.now();
  inFlight.add(judge);
  try {
    await ask(judge, { type: MSG.BROADCAST, payload: { prompt, files: [] } }, 45000);
  } catch (err) {
    Object.assign(v, { state: 'failed', note: `Not sent: ${friendlyError(err)}.` });
    paintAnswer(v);
    return;
  } finally {
    inFlight.delete(judge);
    focusComposerAfterSend();
  }
  if (!baseline.ok) {
    Object.assign(v, { state: 'unreadable', note: `Sent. MultAI cannot read answers on this ${label(judge)} page; read the verdict on the site.` });
    paintAnswer(v);
    maybeSave(round);
    return;
  }
  startReader(round, v, baseline, prompt, sentAt);
  probePane(judge);
}

/* ---------- Past questions ---------- */

async function refreshHistory() {
  try { history = await loadHistory(); } catch (_) { history = []; }
  history.sort((a, b) => b.at - a.at);
  renderHistoryList();
  renderEmpty();
}

function renderHistoryList() {
  const panel = document.getElementById('history-panel');
  if (panel.hidden) return;
  const q = document.getElementById('history-search').value;
  const list = document.getElementById('history-list');
  const found = history.filter(r => matches(r, q));
  list.replaceChildren(...found.map(rec => {
    const li = document.createElement('li');
    li.className = 'history-item';
    li.dataset.id = rec.id;
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'history-open';
    const t = document.createElement('span');
    t.className = 'history-prompt';
    t.textContent = promptTitle(rec.prompt, 120);
    const m = document.createElement('span');
    m.className = 'history-meta';
    m.textContent = `${new Date(rec.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, ${rec.answers.map(a => a.label).join(', ')}`;
    open.append(t, m);
    open.addEventListener('click', () => openPast(rec.id));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'link history-delete';
    del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete: ${promptTitle(rec.prompt, 60)}`);
    del.addEventListener('click', async () => {
      await deleteRound(rec.id);
      if (pastView?.id === rec.id) closePast();
      await refreshHistory();
      document.getElementById('history-search').focus();
    });
    li.append(open, del);
    return li;
  }));
  const foot = document.getElementById('history-foot');
  foot.textContent = !history.length
    ? 'No past questions yet. Finished rounds are kept here, except those asked in a temporary chat.'
    : q.trim() ? `${found.length} of ${history.length} match.` : `${history.length} kept on this computer (the newest ${MAX_ROUNDS} at most).`;
}

function toggleHistory(open) {
  const panel = document.getElementById('history-panel');
  const btn = document.getElementById('history-btn');
  const next = open ?? panel.hidden;
  panel.hidden = !next;
  btn.setAttribute('aria-expanded', String(next));
  if (next) {
    if (state.view !== 'answers') setView('answers');
    refreshHistory().then(() => document.getElementById('history-search').focus());
  } else if (panel.contains(document.activeElement)) {
    btn.focus();
  }
}

function openPast(id) {
  const rec = history.find(r => r.id === id);
  if (!rec) return;
  if (state.view !== 'answers') setView('answers');
  toggleHistory(false);
  pastView = { ...rec, past: true, answers: rec.answers.map(a => ({ ...a })), verdicts: (rec.verdicts || []).map(v => ({ ...v })) };
  const answersEl = document.getElementById('answers');
  answersEl.querySelector('.past-round')?.remove();
  const el = buildRound(pastView, handlers);
  el.classList.add('past-round');
  answersEl.appendChild(el);
  document.getElementById('past-bar').hidden = false;
  document.getElementById('past-label').textContent = `Past question, ${new Date(rec.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
  document.getElementById('conversation').hidden = true;
  renderEmpty();
  answersEl.scrollTop = 0;
  requestAnimationFrame(() => layoutRound(pastView));
  document.getElementById('past-back').focus();
}

function closePast() {
  if (!pastView) return;
  pastView = null;
  document.querySelector('#answers .past-round')?.remove();
  document.getElementById('past-bar').hidden = true;
  document.getElementById('conversation').hidden = false;
  renderEmpty();
  requestAnimationFrame(() => rounds.forEach(layoutRound));
}

/* ---------- Copy, export, quote ---------- */

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    showBanner(done);
  } catch (_) {
    showBanner('Copy failed: the browser blocked clipboard access.');
  }
}

function downloadMarkdown(round) {
  const md = roundToMarkdown(round);
  const blob = new Blob([md], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `multai-${new Date(round.at).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function quoteIntoPrompt(who, text) {
  text = String(text || '').trim();
  if (!text) return;
  const promptEl = document.getElementById('prompt');
  const prefix = promptEl.value.trim() ? promptEl.value.trimEnd() + '\n\n' : '';
  const quoted = text.split('\n').map(l => `> ${l}`).join('\n');
  promptEl.value = `${prefix}${who} said:\n${quoted}\n\n`;
  autoGrow();
  promptEl.focus();
  promptEl.setSelectionRange(promptEl.value.length, promptEl.value.length);
}

async function quoteFromPane(providerId) {
  const pane = panes[providerId];
  if (!pane?.ready) { showBanner(`${label(providerId)} is not ready yet.`); return; }
  try {
    const res = await ask(providerId, { type: MSG.READ_SELECTION }, 3000);
    const text = (res.text || '').trim();
    if (!text) { showBanner(`Nothing selected in ${label(providerId)}.`); return; }
    quoteIntoPrompt(label(providerId), text);
  } catch (err) {
    showBanner(`Quote failed for ${label(providerId)}: ${err.message || err}`);
  }
}

/* ---------- Probing ---------- */

async function probePane(providerId) {
  const pane = panes[providerId];
  if (!pane?.ready || pane.probing) return;
  pane.probing = true;
  try {
    const res = await ask(providerId, { type: MSG.PROBE }, 5000);
    pane.state = res.state || null;
    updatePaneStatus(providerId);
  } catch (err) {
    console.warn('[multai] probe failed for', providerId, err?.message || err);
  } finally {
    pane.probing = false;
  }
}

// Re-probe sites that are writing or have no chat input (signed out), so
// their chips change when that resolves. Sites being read are probed by the
// reader itself.
setInterval(() => {
  if (document.hidden) return;
  for (const id of state.crew) {
    const pane = panes[id];
    if (isBusy(id)) continue;
    if (pane?.ready && (!pane.state || pane.state.generating || !pane.state.ready)) probePane(id);
  }
}, 4000);

/* ---------- Message routing ---------- */

function originMatchesProvider(messageOrigin, provider) {
  const origins = [provider.origin, ...(provider.altOrigins || [])];
  for (const orig of origins) {
    try {
      const msg = new URL(messageOrigin).hostname;
      const prov = new URL(orig).hostname;
      const base = prov.replace(/^www\./, '');
      if (msg === prov || msg === base || msg.endsWith('.' + base)) return true;
    } catch (_) { /* try next */ }
  }
  return false;
}

window.addEventListener('message', (e) => {
  const data = e.data;
  if (!data || typeof data !== 'object') return;
  if (typeof data.type !== 'string' || !data.type.startsWith('multai:')) return;
  // Identify the pane by the window that sent the message, never by a
  // provider name inside the message.
  let providerId = null;
  for (const [id, pane] of Object.entries(panes)) {
    if (e.source && e.source === pane.iframe?.contentWindow) { providerId = id; break; }
  }
  if (!providerId) return;
  const provider = getProvider(providerId);
  if (!provider || !originMatchesProvider(e.origin, provider)) return;
  if (data.type === MSG.READY) {
    const pane = panes[providerId];
    pane.ready = true;
    pane.origin = e.origin;
    pane.noResponse = false;
    if (pane.watchdog) { clearTimeout(pane.watchdog); pane.watchdog = null; }
    if (pane.fallback) pane.fallback.hidden = true;
    if (pane.iframe) pane.iframe.style.opacity = '';
    updatePaneStatus(providerId);
    setTimeout(() => probePane(providerId), 600);
  }
});

/* ---------- Prompt library ---------- */

function openLibrary() {
  renderLibrary();
  const el = document.getElementById('library-popup');
  el.hidden = false;
  document.getElementById('library-btn').setAttribute('aria-expanded', 'true');
  el.querySelector('button')?.focus();
}

function closeLibrary(restoreFocus = true) {
  const el = document.getElementById('library-popup');
  if (el.hidden) return;
  el.hidden = true;
  document.getElementById('library-btn').setAttribute('aria-expanded', 'false');
  if (restoreFocus) document.getElementById('library-btn').focus();
}

function renderLibrary() {
  const list = document.getElementById('library-list');
  list.replaceChildren();
  if (!library.length) {
    const empty = document.createElement('li');
    empty.className = 'library-empty';
    empty.textContent = 'No saved prompts yet. Type one and click "Save current".';
    list.appendChild(empty);
    return;
  }
  for (const entry of library) {
    const li = document.createElement('li');
    li.className = 'library-item';
    const ins = document.createElement('button');
    ins.type = 'button';
    ins.className = 'library-insert';
    const n = document.createElement('span');
    n.className = 'library-item-name';
    n.textContent = entry.name;
    const t = document.createElement('span');
    t.className = 'library-item-text';
    t.textContent = entry.text.length > 160 ? entry.text.slice(0, 160) + '…' : entry.text;
    ins.append(n, t);
    ins.addEventListener('click', () => insertFromLibrary(entry));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'link';
    del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete saved prompt ${entry.name}`);
    del.addEventListener('click', async () => {
      library = library.filter(x => x.id !== entry.id);
      await saveLibrary();
      renderLibrary();
    });
    li.append(ins, del);
    list.appendChild(li);
  }
}

function insertFromLibrary(entry) {
  const el = document.getElementById('prompt');
  el.value = entry.text;
  autoGrow();
  closeLibrary(false);
  el.focus();
}

async function saveCurrentPromptToLibrary() {
  const text = document.getElementById('prompt').value.trim();
  if (!text) { showBanner('The text box is empty; nothing to save.'); return; }
  const name = window.prompt('Name this prompt:', text.slice(0, 40));
  if (!name) return;
  library = [{ id: Date.now().toString(36), name: name.trim(), text }, ...library];
  await saveLibrary();
  renderLibrary();
  showBanner(`Saved "${name.trim()}".`);
}

document.addEventListener('mousedown', (e) => {
  const lib = document.getElementById('library-popup');
  if (!lib.hidden && !lib.contains(e.target) && !e.target.closest?.('#library-btn')) closeLibrary(false);
});

/* ---------- Composer ---------- */

const promptEl = document.getElementById('prompt');

function autoGrow() {
  promptEl.style.height = 'auto';
  const max = Math.max(80, Math.round(window.innerHeight * 0.35));
  promptEl.style.height = `${Math.min(promptEl.scrollHeight + 2, max)}px`;
  promptEl.style.overflowY = promptEl.scrollHeight + 2 > max ? 'auto' : 'hidden';
}
promptEl.addEventListener('input', autoGrow);

// Cmd/Ctrl+Enter sends; Enter and Shift+Enter add a line. Never send while
// an input method (IME) is composing text.
promptEl.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    send();
  }
});

promptEl.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  const files = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});

const composer = document.getElementById('composer-inner');
composer.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  composer.classList.add('is-dragging');
});
composer.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
});
composer.addEventListener('dragleave', (e) => {
  if (e.relatedTarget && composer.contains(e.relatedTarget)) return;
  composer.classList.remove('is-dragging');
});
composer.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  composer.classList.remove('is-dragging');
  addFiles(e.dataTransfer.files);
});

/* ---------- Event wiring ---------- */

document.getElementById('send').addEventListener('click', send);
document.getElementById('send-hint').textContent = `${MOD}+Enter`;
for (const k of document.querySelectorAll('kbd[data-mod]')) k.textContent = MOD;
document.getElementById('library-btn').title = `Saved prompts (${MOD}+/)`;
document.getElementById('send').title = `Send to the selected models (${MOD}+Enter)`;

document.getElementById('attach-btn').addEventListener('click', () => document.getElementById('file-input').click());
document.getElementById('file-input').addEventListener('change', (e) => {
  if (e.target.files?.length) addFiles(e.target.files);
  e.target.value = '';
});
document.querySelector('[data-action="open-settings"]').addEventListener('click', () => chrome.runtime.openOptionsPage());
document.querySelector('[data-action="new-conversation"]').addEventListener('click', newConversationAll);
document.querySelector('[data-action="new-temporary-chat"]').addEventListener('click', newTemporaryChatAll);
for (const b of document.querySelectorAll('[data-view-btn]')) b.addEventListener('click', () => setView(b.dataset.viewBtn));
for (const b of document.querySelectorAll('[data-layout]')) b.addEventListener('click', () => setLayoutMode(b.dataset.layout));
for (const b of document.querySelectorAll('[data-per-row]')) b.addEventListener('click', () => setMaxPerRow(b.dataset.perRow));
document.getElementById('show-all').addEventListener('click', () => { state.sitesFocus = null; saveState(); layoutSites(); });
document.getElementById('intro-go').addEventListener('click', () => setView('answers'));
document.getElementById('empty-sites').addEventListener('click', () => setView('sites'));

document.getElementById('library-btn').addEventListener('click', () => {
  if (document.getElementById('library-popup').hidden) openLibrary(); else closeLibrary();
});
document.getElementById('library-save').addEventListener('click', saveCurrentPromptToLibrary);
document.getElementById('library-close').addEventListener('click', () => closeLibrary());

document.getElementById('history-btn').addEventListener('click', () => toggleHistory());
document.getElementById('history-close').addEventListener('click', () => toggleHistory(false));
document.getElementById('history-search').addEventListener('input', renderHistoryList);
document.getElementById('past-back').addEventListener('click', () => { closePast(); promptEl.focus(); });
document.getElementById('past-export').addEventListener('click', () => pastView && downloadMarkdown(pastView));
document.getElementById('past-delete').addEventListener('click', async () => {
  if (!pastView) return;
  await deleteRound(pastView.id);
  closePast();
  await refreshHistory();
  showBanner('Deleted from past questions.');
});

/* ---------- Keyboard shortcuts ---------- */

function latestRound() {
  return pastView || rounds[rounds.length - 1] || null;
}

document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const cmd = e.metaKey || e.ctrlKey;

  if (e.key === 'Escape') {
    if (!document.getElementById('library-popup').hidden) { e.preventDefault(); closeLibrary(); return; }
    if (!document.getElementById('history-panel').hidden) { e.preventDefault(); toggleHistory(false); return; }
    if (judgeRound) { e.preventDefault(); closeJudgeEditor(judgeRound); judgeRound.el.querySelector('[data-act="judge"]')?.focus(); judgeRound = null; return; }
    const reading = [...rounds, pastView].find(r => r?.el?.dataset.reading);
    if (reading) { e.preventDefault(); toggleReading(reading, null); return; }
    return;
  }

  if (!cmd) {
    // Alt+1..9: in Sites, show the nth site (its tab in Tabs layout); in
    // Answers, read the nth answer of the latest round at full width. Use
    // e.code: on macOS, Option+1 types "¡".
    const digit = /^Digit([1-9])$/.exec(e.code || '');
    if (e.altKey && !e.shiftKey && digit) {
      const n = Number(digit[1]) - 1;
      if (state.view === 'sites') {
        const id = state.crew[n];
        if (!id) return;
        e.preventDefault();
        if (state.layoutMode === 'tabs' && sitesMode() !== 'focus') setActiveTab(id); else focusPane(id);
      } else {
        const r = latestRound();
        const a = r?.answers[n];
        if (!a) return;
        e.preventDefault();
        toggleReading(r, a.id);
      }
    }
    return;
  }

  if (e.key.toLowerCase() === 'k' && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    promptEl.focus();
    return;
  }
  if (e.key === '/' && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    if (document.getElementById('library-popup').hidden) openLibrary(); else closeLibrary();
    return;
  }
  // Cmd/Ctrl+Shift+C (was: open Compare) switches between Answers and Sites.
  if (e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
    e.preventDefault();
    setView(state.view === 'answers' ? 'sites' : 'answers');
  }
});

let bannerTimer = null;
function showBanner(text, ms = 4500) {
  const el = document.getElementById('banner');
  el.textContent = text;
  el.classList.add('is-visible');
  if (bannerTimer) clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => el.classList.remove('is-visible'), ms);
}

loadLibrary()
  .then(loadState)
  .then(refreshHistory)
  .catch(err => {
    console.error('[multai] could not load settings', err);
    render();
  });
autoGrow();
