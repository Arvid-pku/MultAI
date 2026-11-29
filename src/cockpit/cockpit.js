import { PROVIDERS, DEFAULT_CREW, getProvider } from '../shared/providers.js';
import { MSG, sendToPane } from '../shared/messaging.js';
import { MAX_ATTACHMENT_BYTES, formatSize, truncateName } from '../shared/attachments.js';

const STATE_KEY = 'multai.state';
const LIBRARY_KEY = 'multai.library';

const DEFAULT_STATE = {
  crew: [...DEFAULT_CREW],
  focusReturn: null,    // crew to restore when leaving single-pane focus
  benchCollapsed: false,
  controlsCollapsed: false,
  promptCollapsed: false,
  maxPerRow: 3,
  rowHeights: [],
  layoutMode: 'grid',   // 'grid' | 'tabs'
  activeTab: null       // providerId shown in tabs mode
};

const state = structuredClone(DEFAULT_STATE);

const DEFAULT_ROW_HEIGHT = 720;
const MIN_ROW_HEIGHT = 240;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const panes = {};                 // { [providerId]: { iframe, origin, ready, state, element } }
let attachments = [];             // File[]
let library = [];                 // [{ id, name, text }]
let lastSentPrompt = '';          // kept for the Compare export after the box is cleared

/* ---------- Storage ---------- */

// Copy a stored state object into `state`, dropping unknown provider ids and
// malformed fields so a damaged or old record cannot break rendering.
function adoptState(saved) {
  const valid = new Set(PROVIDERS.map(p => p.id));
  Object.assign(state, structuredClone(DEFAULT_STATE), saved || {});
  if (!Array.isArray(state.crew)) state.crew = [...DEFAULT_CREW];
  state.crew = [...new Set(state.crew)].filter(id => valid.has(id));
  if (Array.isArray(state.focusReturn)) {
    state.focusReturn = state.focusReturn.filter(id => valid.has(id));
  } else {
    state.focusReturn = null;
  }
  if (!Array.isArray(state.rowHeights)) state.rowHeights = [];
  state.maxPerRow = clamp(Number(state.maxPerRow) || 3, 1, 4);
}

async function loadState() {
  const saved = await chrome.storage.local.get(STATE_KEY);
  const before = JSON.stringify(saved[STATE_KEY]?.crew);
  adoptState(saved[STATE_KEY]);
  if (saved[STATE_KEY] && JSON.stringify(state.crew) !== before) await saveState();
  render();
}

function saveState() {
  return chrome.storage.local.set({ [STATE_KEY]: state })
    .catch(err => console.warn('[multai] could not save state', err));
}

// The settings page edits the same record; follow its crew changes live.
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  if (STATE_KEY in changes) {
    const next = changes[STATE_KEY].newValue;
    if (next && JSON.stringify(next.crew) === JSON.stringify(state.crew)) return;
    adoptState(next);
    render();
  }
  if (LIBRARY_KEY in changes) {
    library = changes[LIBRARY_KEY].newValue || [];
    if (!document.getElementById('library-popup').hidden) renderLibrary();
  }
});

// Send a message to a pane at the origin its content script reported from.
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

/* ---------- Render ---------- */

function render() {
  renderCrew();
  renderPerRow();
  renderLayoutMode();
  renderGrid();
  updateFocusButtons();
  renderBench();
  applyControlsCollapsed();
  applyPromptCollapsed();
}

function renderLayoutMode() {
  const mode = state.layoutMode === 'tabs' ? 'tabs' : 'grid';
  document.body.dataset.layoutMode = mode;
  for (const chip of document.querySelectorAll('.chip[data-layout]')) {
    chip.classList.toggle('is-active', chip.dataset.layout === mode);
    chip.setAttribute('aria-pressed', String(chip.dataset.layout === mode));
  }
  requestAnimationFrame(updateGridOffset);
}

function updateGridOffset() {
  const grid = document.getElementById('grid');
  if (!grid) return;
  placeBench();
  if (state.layoutMode !== 'tabs') {
    grid.style.removeProperty('--grid-offset');
    return;
  }
  // Measure space above the grid so the tabs pane fills remaining viewport.
  const top = grid.getBoundingClientRect().top + window.scrollY;
  const bottomPadding = 24;
  grid.style.setProperty('--grid-offset', `${Math.max(0, top + bottomPadding)}px`);
}

// The bench is fixed to the right edge. Keep its top level with the grid so
// it never covers the prompt box, and keep it in view while scrolling.
function placeBench() {
  const grid = document.getElementById('grid');
  const bench = document.getElementById('bench');
  if (!grid || !bench) return;
  const top = Math.max(grid.getBoundingClientRect().top + 12, 16);
  bench.style.top = `${Math.round(top)}px`;
}

window.addEventListener('resize', () => requestAnimationFrame(updateGridOffset));
window.addEventListener('scroll', () => requestAnimationFrame(placeBench), { passive: true });

function renderCrew() {
  const el = document.getElementById('crew');
  el.innerHTML = '';
  for (const provider of PROVIDERS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const active = state.crew.includes(provider.id);
    btn.className = 'crew-item' + (active ? ' is-active' : '');
    btn.setAttribute('aria-pressed', String(active));
    btn.textContent = provider.label;
    btn.addEventListener('click', () => toggleCrew(provider.id));
    el.appendChild(btn);
  }
}

function renderPerRow() {
  const value = state.maxPerRow || 3;
  for (const chip of document.querySelectorAll('.chip[data-per-row]')) {
    chip.classList.toggle('is-active', Number(chip.dataset.perRow) === value);
    chip.setAttribute('aria-pressed', String(Number(chip.dataset.perRow) === value));
  }
}

/* ---------- Render grid ---------- *
 * Panes are created at most once per provider and kept alive in the DOM.
 * Hiding a pane (display: none) keeps its iframe and chat state intact,
 * so removing and re-adding a provider never resets the conversation.
 * CSS Grid places visible panes; column count comes from state.maxPerRow.
 */

function updateFocusButtons() {
  for (const [id, pane] of Object.entries(panes)) {
    const btn = pane.element?.querySelector('[data-pane-action="focus"]');
    if (!btn) continue;
    const label = getProvider(id)?.label || id;
    const focused = isFocused(id);
    btn.textContent = focused ? 'Show all' : 'Focus';
    btn.title = focused ? 'Bring back the other panes' : `Show only ${label}`;
    btn.setAttribute('aria-pressed', String(focused));
  }
}

function renderGrid() {
  const grid = document.getElementById('grid');
  grid.classList.remove('is-dragging');
  const tabsMode = state.layoutMode === 'tabs';
  grid.classList.toggle('is-tabs-mode', tabsMode);

  // Remove placeholder and tab bar from previous render
  grid.querySelectorAll('.pane-placeholder-host').forEach(el => el.remove());
  grid.querySelectorAll('.tab-bar').forEach(el => el.remove());
  grid.querySelectorAll('.row-splitter').forEach(el => el.remove());

  // Drop panes for providers that no longer exist in PROVIDERS at all
  const validIds = new Set(PROVIDERS.map(p => p.id));
  for (const id of Object.keys(panes)) {
    if (!validIds.has(id)) {
      panes[id]?.element?.remove();
      delete panes[id];
    }
  }

  if (state.crew.length === 0) {
    // Hide every pane but keep their iframes alive
    for (const id of Object.keys(panes)) {
      if (panes[id].element) panes[id].element.classList.add('is-hidden');
    }
    const host = document.createElement('div');
    host.className = 'pane-placeholder-host';
    host.innerHTML = `
      <div class="pane-placeholder">
        <strong>No providers active.</strong>
        <span>Click any name in the Crew row above to activate it.</span>
      </div>
    `;
    grid.appendChild(host);
    grid.style.setProperty('--cols', '1');
    grid.style.gridTemplateRows = '';
    return;
  }

  // Ensure a pane exists for each crew member (create once, reuse forever)
  for (const id of state.crew) {
    if (!panes[id]?.element) {
      const provider = getProvider(id);
      if (provider) {
        const pane = createPane(provider);
        attachPaneSwapHandlers(pane, id);
        grid.appendChild(pane);
      }
    }
  }

  if (tabsMode) {
    // Validate active tab, fall back to first crew member
    if (!state.crew.includes(state.activeTab)) {
      state.activeTab = state.crew[0];
    }
    renderTabBar(grid);

    for (const id of Object.keys(panes)) {
      const el = panes[id].element;
      if (!el) continue;
      el.style.order = '';
      el.classList.toggle('is-hidden', id !== state.activeTab);
    }
    grid.style.setProperty('--cols', '1');
    grid.style.gridTemplateRows = '';
    return;
  }

  // Grid mode: show / hide based on crew membership and set grid order
  const maxCols = clamp(state.maxPerRow || 3, 1, 4);
  const cols = Math.min(maxCols, state.crew.length);
  grid.style.setProperty('--cols', String(cols));

  for (const id of Object.keys(panes)) {
    const el = panes[id].element;
    if (!el) continue;
    const idx = state.crew.indexOf(id);
    if (idx === -1) {
      el.classList.add('is-hidden');
      el.style.order = '';
    } else {
      el.classList.remove('is-hidden');
      el.style.order = String(idx);
    }
  }

  syncRowHeights();
  applyGridTemplateRows();
  renderRowSplitters();
}

function renderTabBar(grid) {
  const bar = document.createElement('div');
  bar.className = 'tab-bar';
  for (const id of state.crew) {
    const provider = getProvider(id);
    if (!provider) continue;
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab' + (id === state.activeTab ? ' is-active' : '');
    tab.textContent = provider.label;
    tab.title = provider.label;
    tab.addEventListener('click', () => setActiveTab(id));
    bar.appendChild(tab);
  }
  grid.prepend(bar);
}

function setActiveTab(providerId) {
  if (state.activeTab === providerId) return;
  state.activeTab = providerId;
  saveState();
  renderGrid();
}

function setLayoutMode(mode) {
  const next = mode === 'tabs' ? 'tabs' : 'grid';
  if (state.layoutMode === next) return;
  state.layoutMode = next;
  if (next === 'tabs' && !state.crew.includes(state.activeTab)) {
    state.activeTab = state.crew[0] || null;
  }
  saveState();
  renderLayoutMode();
  renderGrid();
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ---------- Row resize ---------- */

function syncRowHeights() {
  const maxCols = clamp(state.maxPerRow || 3, 1, 4);
  const cols = Math.min(maxCols, state.crew.length);
  const rows = state.crew.length === 0 ? 0 : Math.max(1, Math.ceil(state.crew.length / Math.max(cols, 1)));
  if (!Array.isArray(state.rowHeights)) state.rowHeights = [];
  while (state.rowHeights.length < rows) state.rowHeights.push(DEFAULT_ROW_HEIGHT);
  if (state.rowHeights.length > rows) state.rowHeights.length = rows;
  return { cols, rows };
}

function applyGridTemplateRows() {
  const grid = document.getElementById('grid');
  const { rows } = syncRowHeights();
  if (rows <= 1) {
    grid.style.gridTemplateRows = '';
  } else {
    grid.style.gridTemplateRows = state.rowHeights.map(h => `${h}px`).join(' ');
  }
}

function renderRowSplitters() {
  const grid = document.getElementById('grid');
  grid.querySelectorAll('.row-splitter').forEach(el => el.remove());
  const { rows } = syncRowHeights();
  if (rows < 2) return;
  for (let i = 0; i < rows - 1; i++) {
    const splitter = document.createElement('div');
    splitter.className = 'row-splitter';
    splitter.dataset.row = String(i);
    splitter.title = 'Drag to resize rows';
    splitter.addEventListener('mousedown', (e) => startRowResizeDrag(e, i));
    grid.appendChild(splitter);
  }
  positionRowSplitters();
}

function positionRowSplitters() {
  const grid = document.getElementById('grid');
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.rowGap) || 12;
  const padTop = parseFloat(cs.paddingTop) || 0;
  const heights = state.rowHeights || [];
  const splitters = grid.querySelectorAll('.row-splitter');
  splitters.forEach((s, i) => {
    let top = padTop;
    for (let j = 0; j <= i; j++) top += heights[j] || DEFAULT_ROW_HEIGHT;
    top += i * gap;
    s.style.top = `${top}px`;
  });
}

function startRowResizeDrag(e, rowIdx) {
  e.preventDefault();
  const grid = document.getElementById('grid');
  const splitter = e.currentTarget;
  grid.classList.add('is-dragging');
  splitter.classList.add('is-active');

  const startY = e.clientY;
  const startA = state.rowHeights[rowIdx];

  function onMove(ev) {
    const delta = ev.clientY - startY;
    const newH = Math.max(MIN_ROW_HEIGHT, startA + delta);
    for (let i = 0; i < state.rowHeights.length; i++) {
      state.rowHeights[i] = newH;
    }
    applyGridTemplateRows();
    positionRowSplitters();
  }

  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    grid.classList.remove('is-dragging');
    splitter.classList.remove('is-active');
    saveState();
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

/* ---------- Pane swap via drag ---------- */

function attachPaneSwapHandlers(pane, providerId) {
  const title = pane.querySelector('.pane-title');
  if (title) {
    title.setAttribute('draggable', 'true');
    title.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-multai-pane', providerId);
      e.dataTransfer.effectAllowed = 'move';
      pane.classList.add('is-pane-dragging');
      document.getElementById('grid').classList.add('is-dragging');
    });
    title.addEventListener('dragend', () => {
      pane.classList.remove('is-pane-dragging');
      document.getElementById('grid').classList.remove('is-dragging');
      document.querySelectorAll('.pane.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
    });
  }

  pane.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('application/x-multai-pane')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!pane.classList.contains('is-pane-dragging')) {
      pane.classList.add('is-drop-target');
    }
  });
  pane.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && pane.contains(e.relatedTarget)) return;
    pane.classList.remove('is-drop-target');
  });
  pane.addEventListener('drop', (e) => {
    const srcId = e.dataTransfer.getData('application/x-multai-pane');
    pane.classList.remove('is-drop-target');
    if (!srcId || srcId === providerId) return;
    e.preventDefault();
    const srcIdx = state.crew.indexOf(srcId);
    const dstIdx = state.crew.indexOf(providerId);
    if (srcIdx === -1 || dstIdx === -1) return;
    const next = state.crew.slice();
    [next[srcIdx], next[dstIdx]] = [next[dstIdx], next[srcIdx]];
    state.crew = next;
    saveState();
    renderGrid();
  });
}

function createPane(provider) {
  const pane = document.createElement('div');
  pane.className = 'pane';
  pane.dataset.provider = provider.id;

  const label = escapeHtml(provider.label);
  pane.innerHTML = `
    <div class="pane-header">
      <div class="pane-heading">
        <span class="pane-title" title="Drag onto another pane to swap places">${label}</span>
        <span class="pane-status" data-role="status" role="status">loading</span>
      </div>
      <div class="pane-actions" role="toolbar" aria-label="${label} actions">
        <button type="button" class="pane-action" data-pane-action="new-chat" title="Start a new conversation in ${label}">New chat</button>
        <button type="button" class="pane-action" data-pane-action="reload" title="Reload ${label}">Reload</button>
        <button type="button" class="pane-action" data-pane-action="open-site" title="Open this ${label} chat in a new tab">Open</button>
        <button type="button" class="pane-action" data-pane-action="focus" title="Show only ${label}">Focus</button>
        <button type="button" class="pane-action" data-pane-action="quote" title="Quote the text selected in ${label} into the prompt">Quote</button>
        <button type="button" class="pane-action" data-pane-action="judge" title="Ask ${label} to judge the other panes' latest replies">Judge</button>
      </div>
    </div>
    <div class="pane-body">
      <iframe
        src="${provider.url}"
        title="${label}"
        allow="clipboard-read; clipboard-write"
        referrerpolicy="no-referrer-when-downgrade"></iframe>
      <div class="pane-fallback" data-role="fallback" hidden>
        <strong>${label} is not answering.</strong>
        <span>The page may still be loading, or the site refused to load inside a frame. You can open it in a normal tab; the prompt box keeps working for the other panes.</span>
        <div class="pane-fallback-actions">
          <button type="button" class="btn-ghost" data-pane-action="open-tab">Open in new tab</button>
          <button type="button" class="btn-ghost" data-pane-action="retry">Retry</button>
        </div>
      </div>
    </div>
  `;

  const on = (action, fn) => pane.querySelector(`[data-pane-action="${action}"]`).addEventListener('click', fn);
  on('judge', () => judgePane(provider.id));
  on('quote', () => quoteFromPane(provider.id));
  on('open-site', () => openPaneInTab(provider.id));
  on('reload', () => reloadPane(provider.id));
  on('focus', () => focusPane(provider.id));
  on('new-chat', () => newChatOn(provider.id));
  on('open-tab', () => openPaneInTab(provider.id));
  on('retry', () => reloadPane(provider.id));

  const iframe = pane.querySelector('iframe');
  const fallback = pane.querySelector('[data-role="fallback"]');
  panes[provider.id] = { iframe, origin: null, fallback, ready: false, state: null, element: pane };

  if (provider.hasContentScript) {
    // Every document load in the frame (first load, reload, or a full
    // navigation inside the site) starts a new content script, so mark the
    // pane as loading and wake it until it reports multai:ready.
    iframe.addEventListener('load', () => {
      const p = panes[provider.id];
      if (!p) return;
      p.ready = false;
      updatePaneHeader(provider.id);
      startReadyWatchdog(provider.id);
      wakePane(provider.id);
    });
    startReadyWatchdog(provider.id);
  } else {
    iframe.addEventListener('load', () => setPaneStatus(provider.id, 'manual', 'is-ready', 'No automation for this site'), { once: true });
  }

  return pane;
}

function wakePane(providerId) {
  const pane = panes[providerId];
  const provider = getProvider(providerId);
  if (!pane || !pane.iframe || !provider) return;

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
  pane.watchdog = setTimeout(() => {
    if (!pane.ready && pane.fallback) {
      pane.fallback.hidden = false;
      pane.iframe.style.opacity = '0.15';
      setPaneStatus(providerId, 'no response', 'is-error',
        'The page did not answer within 20 seconds. It may refuse to load in a frame, or it is still loading.');
    }
  }, 20000);
}

function setPaneStatus(providerId, text, cls, title) {
  const statusEl = panes[providerId]?.element?.querySelector('[data-role="status"]');
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.className = 'pane-status' + (cls ? ' ' + cls : '');
  statusEl.title = title || '';
}

function updatePaneHeader(providerId) {
  const pane = panes[providerId];
  if (!pane) return;
  const paneState = pane.state;

  if (!pane.ready) {
    setPaneStatus(providerId, 'loading', '', 'Waiting for the page to load');
  } else if (paneState?.generating) {
    setPaneStatus(providerId, 'generating', 'is-generating', 'The model is writing a reply');
  } else if (paneState?.ready) {
    setPaneStatus(providerId, 'ready', 'is-ready', 'Ready for a prompt');
  } else if (paneState) {
    setPaneStatus(providerId, 'sign in?', 'is-warning',
      'No chat input found on the page. Sign in inside this pane, or close a dialog that covers the input.');
  } else {
    setPaneStatus(providerId, 'connected', 'is-ready', 'The page answered; checking for the chat input');
  }
}

function renderBench() {
  const el = document.getElementById('bench');
  el.innerHTML = '';
  const bench = PROVIDERS.filter(p => !state.crew.includes(p.id));
  if (bench.length === 0) {
    el.classList.remove('is-collapsed');
    document.body.dataset.benchState = 'empty';
    return;
  }

  const collapsed = !!state.benchCollapsed;
  el.classList.toggle('is-collapsed', collapsed);
  document.body.dataset.benchState = collapsed ? 'collapsed' : 'expanded';

  const header = document.createElement('div');
  header.className = 'bench-header';

  const label = document.createElement('span');
  label.className = 'bench-label';
  label.textContent = 'Bench';
  header.appendChild(label);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'bench-toggle';
  toggle.setAttribute('aria-label', collapsed ? 'Expand bench' : 'Collapse bench');
  toggle.title = collapsed ? 'Expand bench' : 'Collapse bench';
  toggle.textContent = collapsed ? '‹' : '›';
  toggle.addEventListener('click', () => {
    state.benchCollapsed = !state.benchCollapsed;
    saveState();
    renderBench();
  });
  header.appendChild(toggle);

  el.appendChild(header);

  for (const provider of bench) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bench-item';
    btn.textContent = provider.label;
    btn.title = `Activate ${provider.label}`;
    btn.addEventListener('click', () => toggleCrew(provider.id));
    el.appendChild(btn);
  }
}

/* ---------- Actions ---------- */

function toggleCrew(id) {
  state.focusReturn = null;
  state.crew = state.crew.includes(id)
    ? state.crew.filter(x => x !== id)
    : [...state.crew, id];
  saveState();
  render();
}

function toggleControls() {
  state.controlsCollapsed = !state.controlsCollapsed;
  saveState();
  applyControlsCollapsed();
}

function applyControlsCollapsed() {
  const controls = document.getElementById('controls');
  if (controls) controls.classList.toggle('is-collapsed', !!state.controlsCollapsed);
  const btn = document.getElementById('controls-toggle');
  requestAnimationFrame(updateGridOffset);
  if (btn) {
    const shown = !state.controlsCollapsed;
    btn.classList.toggle('is-active', shown);
    btn.setAttribute('aria-pressed', String(shown));
  }
}

function togglePrompt() {
  state.promptCollapsed = !state.promptCollapsed;
  saveState();
  applyPromptCollapsed();
}

function applyPromptCollapsed() {
  const area = document.getElementById('prompt-area');
  if (area) area.classList.toggle('is-collapsed', !!state.promptCollapsed);
  const btn = document.getElementById('prompt-toggle');
  requestAnimationFrame(updateGridOffset);
  if (btn) {
    const shown = !state.promptCollapsed;
    btn.classList.toggle('is-active', shown);
    btn.setAttribute('aria-pressed', String(shown));
  }
}

function setMaxPerRow(value) {
  const n = clamp(Number(value) || 3, 1, 4);
  if (state.maxPerRow === n) return;
  state.maxPerRow = n;
  saveState();
  renderPerRow();
  renderGrid();
}

async function newConversationAll() {
  const crew = state.crew.slice();
  if (crew.length === 0) {
    showBanner('No active panes — activate a provider first.');
    return;
  }
  await Promise.allSettled(crew.map(id => newChatOn(id)));
  showBanner(`Started a new conversation in ${crew.length} pane${crew.length === 1 ? '' : 's'}.`);
}

async function getPaneCurrentUrl(providerId) {
  const pane = panes[providerId];
  const provider = getProvider(providerId);
  if (!pane?.ready || !pane.iframe?.contentWindow || !provider?.hasContentScript) {
    return pane?.iframe?.src || '';
  }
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
  // event, and reloading can preserve the page's current non-temporary route.
  // Navigate the iframe window directly so the site sees the target URL.
  if (currentUrl && currentUrl.split('#')[0] === url.split('#')[0]) {
    p.ready = false;
    p.state = null;
    if (p.fallback) p.fallback.hidden = true;
    if (p.iframe) p.iframe.style.opacity = '';
    updatePaneHeader(providerId);
    if (getProvider(providerId)?.hasContentScript) startReadyWatchdog(providerId);
    try {
      p.iframe.contentWindow.location.replace(url);
    } catch (_) {
      p.iframe.src = url;
    }
    setTimeout(() => wakePane(providerId), 250);
    return;
  }

  reloadPane(providerId, url);
}

async function newTemporaryChatAll() {
  const crew = state.crew.slice();
  if (crew.length === 0) {
    showBanner('No active panes — activate a provider first.');
    return;
  }
  const supported = [];
  const unsupported = [];
  const tasks = [];
  for (const id of crew) {
    const provider = getProvider(id);
    if (!provider) continue;
    if (provider.temporaryUrl) {
      tasks.push(reloadPaneTo(id, provider.temporaryUrl));
      supported.push(provider.label);
    } else {
      unsupported.push(provider.label);
    }
  }
  if (tasks.length) await Promise.allSettled(tasks);
  const parts = [];
  if (supported.length) parts.push(`Temporary chat: ${supported.join(', ')}`);
  if (unsupported.length) parts.push(`Not supported: ${unsupported.join(', ')}`);
  if (parts.length) showBanner(parts.join(' · '));
}

function reloadPane(providerId, newUrl) {
  const p = panes[providerId];
  if (!p) return;
  p.ready = false;
  p.state = null;
  if (p.fallback) p.fallback.hidden = true;
  if (p.iframe) p.iframe.style.opacity = '';
  updatePaneHeader(providerId);
  p.iframe.src = newUrl || p.iframe.src;
  const provider = getProvider(providerId);
  if (provider?.hasContentScript) startReadyWatchdog(providerId);
}

// Focus shows a single pane; pressing Focus on that pane again brings back
// the crew that was active before.
function focusPane(providerId) {
  if (isFocused(providerId)) {
    const back = state.focusReturn.filter(id => getProvider(id));
    state.crew = back.includes(providerId) ? back : [providerId, ...back];
    state.focusReturn = null;
  } else {
    if (state.crew.length > 1) state.focusReturn = state.crew.slice();
    state.crew = [providerId];
  }
  saveState();
  render();
}

function isFocused(providerId) {
  return state.crew.length === 1 && state.crew[0] === providerId
    && Array.isArray(state.focusReturn) && state.focusReturn.length > 1;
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

/* ---------- Attachments ---------- */

function renderAttachments() {
  const el = document.getElementById('attachments');
  el.innerHTML = '';
  if (attachments.length === 0) { el.hidden = true; return; }
  el.hidden = false;
  attachments.forEach((file, index) => {
    const chip = document.createElement('span');
    chip.className = 'attachment-chip';
    chip.innerHTML = `
      <span class="name">${escapeHtml(truncateName(file.name))}</span>
      <span class="size">${formatSize(file.size)}</span>
      <button type="button" class="remove" aria-label="Remove ${escapeHtml(file.name)}">×</button>
    `;
    chip.querySelector('.remove').addEventListener('click', () => {
      attachments.splice(index, 1);
      renderAttachments();
    });
    el.appendChild(chip);
  });
}

function addFiles(list) {
  const add = [];
  for (const f of list) {
    if (f.size > MAX_ATTACHMENT_BYTES) {
      showBanner(`${f.name} is ${formatSize(f.size)} — over the 32 MB per-file cap.`);
      continue;
    }
    add.push(f);
  }
  if (add.length) {
    attachments = [...attachments, ...add];
    renderAttachments();
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------- Broadcast ---------- */

/* ---------- Overlays ---------- *
 * The library popup, judge picker and Compare drawer: one is open at a time,
 * Escape closes it, a click outside closes the two small popups, and focus
 * goes back to the control that opened it.
 */

const OVERLAYS = ['judge-picker', 'library-popup', 'compare-drawer'];
const overlayReturnFocus = new Map();

function openOverlay(id) {
  for (const other of OVERLAYS) if (other !== id) closeOverlay(other, false);
  const el = document.getElementById(id);
  if (el.hidden) overlayReturnFocus.set(id, document.activeElement);
  el.hidden = false;
  el.querySelector('input, button:not([disabled])')?.focus();
}

function closeOverlay(id, restoreFocus = true) {
  const el = document.getElementById(id);
  if (!el || el.hidden) return;
  el.hidden = true;
  if (id === 'judge-picker') pendingJudgeProviderId = null;
  const back = overlayReturnFocus.get(id);
  overlayReturnFocus.delete(id);
  if (restoreFocus && back && document.contains(back)) back.focus();
}

function openOverlayId() {
  return OVERLAYS.find(id => !document.getElementById(id).hidden) || null;
}

document.addEventListener('mousedown', (e) => {
  const popups = [['library-popup', '#library-btn'], ['judge-picker', '[data-pane-action="judge"]']];
  for (const [id, trigger] of popups) {
    const el = document.getElementById(id);
    if (el.hidden || el.contains(e.target) || e.target.closest?.(trigger)) continue;
    closeOverlay(id, false);
  }
});

/* ---------- Prompt library ---------- */

function openLibrary() {
  renderLibrary();
  openOverlay('library-popup');
}

function closeLibrary(restoreFocus = true) {
  closeOverlay('library-popup', restoreFocus);
}

function renderLibrary() {
  const list = document.getElementById('library-list');
  list.innerHTML = '';
  if (library.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'library-empty';
    empty.textContent = 'No saved prompts yet. Type one above and click "Save current".';
    list.appendChild(empty);
    return;
  }
  for (const entry of library) {
    const li = document.createElement('li');
    li.className = 'library-item';
    const preview = entry.text.length > 160 ? entry.text.slice(0, 160) + '…' : entry.text;
    li.innerHTML = `
      <div class="library-item-name">${escapeHtml(entry.name)}</div>
      <div class="library-item-text">${escapeHtml(preview)}</div>
      <div class="library-item-actions">
        <button type="button" class="link" data-lib-action="insert">Insert</button>
        <button type="button" class="link" data-lib-action="delete">Delete</button>
      </div>
    `;
    li.querySelector('[data-lib-action="insert"]').addEventListener('click', (ev) => {
      ev.stopPropagation();
      insertFromLibrary(entry);
    });
    li.querySelector('[data-lib-action="delete"]').addEventListener('click', async (ev) => {
      ev.stopPropagation();
      library = library.filter(x => x.id !== entry.id);
      await saveLibrary();
      renderLibrary();
    });
    li.addEventListener('click', () => insertFromLibrary(entry));
    list.appendChild(li);
  }
}

function insertFromLibrary(entry) {
  const el = document.getElementById('prompt');
  el.value = entry.text;
  closeLibrary(false);
  el.focus();
}

async function saveCurrentPromptToLibrary() {
  const text = document.getElementById('prompt').value.trim();
  if (!text) { showBanner('Prompt is empty — nothing to save.'); return; }
  const name = window.prompt('Name this prompt:', text.slice(0, 40));
  if (!name) return;
  library = [{ id: Date.now().toString(36), name: name.trim(), text }, ...library];
  await saveLibrary();
  renderLibrary();
  showBanner(`Saved "${name.trim()}" to library.`);
}


/* ---------- Compare drawer ---------- */

async function openCompare() {
  openOverlay('compare-drawer');
  await refreshCompare();
}

function closeCompare() {
  closeOverlay('compare-drawer');
}

async function refreshCompare() {
  const body = document.getElementById('compare-body');
  body.innerHTML = '<div class="compare-loading">Reading responses from each pane…</div>';

  const ready = state.crew.filter(id => getProvider(id) && panes[id]?.ready);
  if (ready.length === 0) {
    body.innerHTML = '<div class="compare-empty">No ready panes to compare. Wait for panes to load, then send a prompt.</div>';
    return;
  }

  const results = await Promise.allSettled(
    ready.map(async id => {
      const provider = getProvider(id);
      const pane = panes[id];
      const res = await ask(id, { type: MSG.READ_LAST }, 6000);
      return { id, text: res.text || '', html: res.html || '' };
    })
  );

  body.innerHTML = '';
  results.forEach((r, i) => {
    const id = ready[i];
    const provider = getProvider(id);
    const col = document.createElement('div');
    col.className = 'compare-column';
    const label = provider.label;
    const text = r.status === 'fulfilled' ? (r.value.text || '') : '';
    const error = r.status === 'rejected' ? String(r.reason?.message || r.reason) : null;
    col.innerHTML = `
      <div class="compare-col-header">
        <span class="compare-col-name">${escapeHtml(label)}</span>
        <button type="button" class="link" data-compare-action="copy" ${error || !text ? 'disabled' : ''}>Copy</button>
      </div>
      ${error
        ? `<div class="compare-col-error">Could not read the reply: ${escapeHtml(friendlyError(r.reason))}</div>`
        : `<div class="compare-col-text"></div>`}
    `;
    if (!error) {
      col.querySelector('.compare-col-text').textContent = text || 'No reply found on the page.';
      if (!text) col.querySelector('.compare-col-text').classList.add('is-empty');
    }
    col.querySelector('[data-compare-action="copy"]').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        showBanner(`${label} copied.`);
      } catch (_) {
        showBanner('Copy failed — browser blocked clipboard access.');
      }
    });
    body.appendChild(col);
  });
}

function exportCompareMarkdown() {
  const cols = document.querySelectorAll('#compare-body .compare-column');
  if (cols.length === 0) { showBanner('Nothing to export yet.'); return; }
  const promptText = document.getElementById('prompt').value.trim() || lastSentPrompt;
  const now = new Date();
  let md = `# MultAI comparison — ${now.toLocaleString()}\n\n`;
  if (promptText) md += `## Prompt\n\n${promptText}\n\n`;
  for (const col of cols) {
    const name = col.querySelector('.compare-col-name')?.textContent || 'Pane';
    const text = col.querySelector('.compare-col-text')?.textContent
              || col.querySelector('.compare-col-error')?.textContent
              || '';
    md += `## ${name}\n\n${text}\n\n---\n\n`;
  }
  const blob = new Blob([md], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `multai-compare-${now.toISOString().slice(0, 19).replace(/[:T]/g, '-')}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------- Cross-pane quote ---------- */

async function quoteFromPane(providerId) {
  const pane = panes[providerId];
  const provider = getProvider(providerId);
  if (!provider) return;
  if (!pane?.ready) { showBanner(`${provider.label} isn't ready yet.`); return; }
  try {
    const res = await ask(providerId, { type: MSG.READ_SELECTION }, 3000);
    const text = (res.text || '').trim();
    if (!text) { showBanner(`Nothing selected in ${provider.label}.`); return; }
    const label = provider.label;
    const promptEl = document.getElementById('prompt');
    const prefix = promptEl.value.trim() ? promptEl.value.trimEnd() + '\n\n' : '';
    const quoted = text.split('\n').map(l => `> ${l}`).join('\n');
    promptEl.value = `${prefix}${label} said:\n${quoted}\n\n`;
    promptEl.focus();
    promptEl.scrollTop = promptEl.scrollHeight;
  } catch (err) {
    showBanner(`Quote failed for ${provider.label}: ${err.message || err}`);
  }
}

/* ---------- Judge ---------- */

let isJudging = false;
let pendingJudgeProviderId = null;

function judgePane(providerId) {
  if (isJudging || isBroadcasting) {
    showBanner('Wait until the current send or judgement has finished.');
    return;
  }
  const provider = getProvider(providerId);
  const targetPane = panes[providerId];
  if (!provider || !targetPane?.ready) {
    showBanner(`${provider?.label || 'Pane'} isn't ready yet.`);
    return;
  }

  const others = state.crew.filter(id => id !== providerId && panes[id]?.ready && getProvider(id));
  if (others.length === 0) {
    showBanner('Need at least one other ready pane to judge.');
    return;
  }

  pendingJudgeProviderId = providerId;
  const list = document.getElementById('judge-picker-list');
  list.innerHTML = others.map(id => {
    const p = getProvider(id);
    return `<li>
      <label class="judge-picker-item">
        <input type="checkbox" value="${id}" checked>
        <span>${escapeHtml(p.label)}</span>
      </label>
    </li>`;
  }).join('');
  document.getElementById('judge-picker-title').textContent = `Ask ${provider.label} to judge`;
  openOverlay('judge-picker');
}

function closeJudgePicker(restoreFocus = true) {
  closeOverlay('judge-picker', restoreFocus);
  pendingJudgeProviderId = null;
}

function toggleAllJudgePicker() {
  const boxes = document.querySelectorAll('#judge-picker-list input[type="checkbox"]');
  const allChecked = Array.from(boxes).every(cb => cb.checked);
  boxes.forEach(cb => { cb.checked = !allChecked; });
}

async function confirmJudge() {
  const providerId = pendingJudgeProviderId;
  if (!providerId) return;
  const selected = Array.from(document.querySelectorAll('#judge-picker-list input[type="checkbox"]:checked'))
    .map(cb => cb.value);

  closeJudgePicker();

  if (selected.length === 0) {
    showBanner('Select at least one model to judge.');
    return;
  }

  const provider = getProvider(providerId);
  const targetPane = panes[providerId];
  if (!provider || !targetPane?.ready) {
    showBanner(`${provider?.label || 'The judge pane'} is no longer ready.`);
    return;
  }

  isJudging = true;
  const judgeBtn = document.querySelector(`.pane[data-provider="${providerId}"] [data-pane-action="judge"]`);
  if (judgeBtn) { judgeBtn.textContent = 'Judging…'; judgeBtn.disabled = true; }

  const results = await Promise.allSettled(
    selected.map(async id => {
      const p = getProvider(id);
      const pane = panes[id];
      const res = await ask(id, { type: MSG.READ_LAST }, 6000);
      return { id, label: p.label, text: (res.text || '').trim() };
    })
  );

  const responses = results
    .filter(r => r.status === 'fulfilled' && r.value.text)
    .map(r => r.value);

  if (responses.length === 0) {
    showBanner('Could not read any responses from the selected panes.');
    isJudging = false;
    if (judgeBtn) { judgeBtn.textContent = 'Judge'; judgeBtn.disabled = false; }
    return;
  }

  const sections = responses.map(r => `--- ${r.label} ---\n${r.text}`).join('\n\n');
  const prompt =
    'Given the following responses from different AI models, analyze them and determine ' +
    'which response is the most correct and comprehensive. Explain your reasoning.\n\n' +
    sections +
    '\n\nBased on the above, what do you think is the most correct response? Please provide your analysis.';

  try {
    targetPane.iframe.focus();
    await ask(providerId, {
      type: MSG.BROADCAST,
      payload: { prompt, files: [], skipSubmit: true }
    }, 45000);
    showBanner(`${provider.label} has the judge prompt loaded — review and send when ready.`);
  } catch (err) {
    showBanner(`Judge failed for ${provider.label}: ${err.message || err}`);
  }

  isJudging = false;
  if (judgeBtn) { judgeBtn.textContent = 'Judge'; judgeBtn.disabled = false; }
  probePane(providerId);
}

document.getElementById('judge-picker-close').addEventListener('click', closeJudgePicker);
document.getElementById('judge-picker-toggle-all').addEventListener('click', toggleAllJudgePicker);
document.getElementById('judge-picker-confirm').addEventListener('click', confirmJudge);

let isBroadcasting = false;

async function broadcast() {
  if (isBroadcasting) return;
  const promptEl = document.getElementById('prompt');
  const sendBtn = document.getElementById('send');
  const prompt = promptEl.value.trim();
  if (!prompt && attachments.length === 0) return;

  // A pane whose last probe found no chat input (usually signed out) would
  // only time out, so it is skipped and named in the banner.
  const active = state.crew.filter(id => getProvider(id));
  const signedOut = id => panes[id]?.state && panes[id].state.ready === false;
  const ready = active.filter(id => panes[id]?.ready && !signedOut(id));
  const pending = active.filter(id => !panes[id]?.ready);
  const skipped = active.filter(id => panes[id]?.ready && signedOut(id));

  isBroadcasting = true;
  sendBtn.classList.add('is-sending');
  sendBtn.disabled = true;
  sendBtn.textContent = 'Sending…';
  const restore = () => {
    isBroadcasting = false;
    sendBtn.classList.remove('is-sending');
    sendBtn.disabled = false;
    sendBtn.textContent = 'Send';
  };

  const names = ids => ids.map(id => getProvider(id).label).join(', ');
  const notes = [];
  if (pending.length) notes.push(`${names(pending)} not loaded yet`);
  if (skipped.length) notes.push(`${names(skipped)} not signed in`);

  if (ready.length === 0) {
    showBanner(`No pane can take the prompt: ${notes.join('; ') || 'no active panes'}.`, 6000);
    restore();
    return;
  }
  if (notes.length) showBanner(`Sending to ${ready.length}; skipped: ${notes.join('; ')}.`, 4500);

  // Snapshot the prompt and attachments: the user may start typing the next
  // prompt while the panes are still working on this one.
  const rawPrompt = promptEl.value;
  const files = attachments.slice();
  // Attaching files makes some sites wait for an upload before Send enables.
  const timeoutMs = files.length ? 120000 : 45000;

  const results = await Promise.allSettled(
    ready.map(id => ask(id, { type: MSG.BROADCAST, payload: { prompt, files } }, timeoutMs))
  );

  const failures = results
    .map((r, i) => ({ r, id: ready[i] }))
    .filter(x => x.r.status === 'rejected')
    .map(x => `${getProvider(x.id).label}: ${friendlyError(x.r.reason)}`);

  if (failures.length) {
    showBanner(`Not sent to ${failures.join(' · ')}. Your prompt is still in the box.`, 8000);
  } else {
    lastSentPrompt = prompt;
    if (promptEl.value === rawPrompt) promptEl.value = '';
    attachments = attachments.filter(f => !files.includes(f));
    renderAttachments();
  }

  for (const id of ready) {
    probePane(id);
    // Some sites show their stop button a moment after the click.
    setTimeout(() => probePane(id), 1500);
  }
  restore();
}

function friendlyError(err) {
  const msg = String(err?.message || err || 'unknown error');
  if (msg.startsWith('timeout')) return 'no answer from the page (still loading, or signed out?)';
  if (msg === 'prompt input not found') return 'could not find the chat input (signed out?)';
  if (msg === 'pane not loaded') return 'the pane is not loaded';
  return msg;
}

async function probePane(providerId) {
  const pane = panes[providerId];
  if (!pane?.ready || pane.probing) return;
  pane.probing = true;
  try {
    const res = await ask(providerId, { type: MSG.PROBE }, 5000);
    pane.state = res.state || null;
    updatePaneHeader(providerId);
  } catch (err) {
    console.warn('[multai] probe failed for', providerId, err?.message || err);
  } finally {
    pane.probing = false;
  }
}

// Keep pane status current: re-probe panes that are generating or that had
// no chat input (signed out), so the header changes when that resolves.
setInterval(() => {
  if (document.hidden) return;
  for (const id of state.crew) {
    const pane = panes[id];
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
  if (!provider) return;
  if (!originMatchesProvider(e.origin, provider)) {
    console.debug('[multai] origin outside provider domain — ignoring', providerId, e.origin);
    return;
  }

  onPaneMessage(providerId, data, e.origin);
});

function onPaneMessage(providerId, data, origin) {
  if (!data || typeof data !== 'object') return;
  if (data.type === MSG.READY) {
    const pane = panes[providerId];
    if (!pane) return;
    pane.ready = true;
    pane.origin = origin;
    if (pane.watchdog) { clearTimeout(pane.watchdog); pane.watchdog = null; }
    if (pane.fallback) pane.fallback.hidden = true;
    if (pane.iframe) pane.iframe.style.opacity = '';
    updatePaneHeader(providerId);
    setTimeout(() => probePane(providerId), 600);
  }
}

/* ---------- Event wiring ---------- */

document.getElementById('send').addEventListener('click', broadcast);

const promptEl = document.getElementById('prompt');
// Cmd/Ctrl+Enter sends; Enter and Shift+Enter add a line. Never send while
// an input method (IME) is composing text, e.g. Chinese or Japanese input.
promptEl.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    broadcast();
  }
});

const MOD = IS_MAC ? 'Cmd' : 'Ctrl';
document.getElementById('send-hint').textContent = `${MOD}+Enter to send`;
for (const el of document.querySelectorAll('[data-shortcut]')) {
  el.title = `${el.title} (${MOD}+${el.dataset.shortcut})`;
}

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

const promptArea = document.getElementById('prompt-area');
// The prompt box can grow (attachments, manual resize); re-measure the space
// above the grid when it does.
new ResizeObserver(() => requestAnimationFrame(updateGridOffset)).observe(promptArea);
promptArea.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  promptArea.classList.add('is-dragging');
});
promptArea.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
});
promptArea.addEventListener('dragleave', (e) => {
  if (e.relatedTarget && promptArea.contains(e.relatedTarget)) return;
  promptArea.classList.remove('is-dragging');
});
promptArea.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  promptArea.classList.remove('is-dragging');
  addFiles(e.dataTransfer.files);
});

document.getElementById('attach-btn').addEventListener('click', () => {
  document.getElementById('file-input').click();
});
document.getElementById('file-input').addEventListener('change', (e) => {
  if (e.target.files?.length) addFiles(e.target.files);
  e.target.value = '';
});

document.querySelector('[data-action="open-settings"]').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

for (const chip of document.querySelectorAll('.chip[data-per-row]')) {
  chip.addEventListener('click', () => setMaxPerRow(chip.dataset.perRow));
}

for (const chip of document.querySelectorAll('.chip[data-layout]')) {
  chip.addEventListener('click', () => setLayoutMode(chip.dataset.layout));
}

document.querySelector('[data-action="compare"]')?.addEventListener('click', openCompare);
document.querySelector('[data-action="new-conversation"]')?.addEventListener('click', newConversationAll);
document.querySelector('[data-action="new-temporary-chat"]')?.addEventListener('click', newTemporaryChatAll);
document.getElementById('controls-toggle')?.addEventListener('click', toggleControls);
document.getElementById('prompt-toggle')?.addEventListener('click', togglePrompt);

document.getElementById('library-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const popup = document.getElementById('library-popup');
  if (popup.hidden) openLibrary(); else closeLibrary();
});
document.getElementById('library-save').addEventListener('click', saveCurrentPromptToLibrary);
document.getElementById('library-close').addEventListener('click', closeLibrary);


document.getElementById('compare-refresh').addEventListener('click', refreshCompare);
document.getElementById('compare-export').addEventListener('click', exportCompareMarkdown);
document.getElementById('compare-close').addEventListener('click', closeCompare);

/* ---------- Keyboard shortcuts ---------- */

document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const cmd = e.metaKey || e.ctrlKey;

  // Escape closes the open overlay.
  if (e.key === 'Escape') {
    const open = openOverlayId();
    if (open) { e.preventDefault(); closeOverlay(open); }
    return;
  }

  if (!cmd) {
    // Alt+1..9 shows the nth pane. Use e.code: on macOS, Option+1 types "¡".
    const digit = /^Digit([1-9])$/.exec(e.code || '');
    if (e.altKey && !e.shiftKey && digit) {
      const id = state.crew[Number(digit[1]) - 1];
      if (!id) return;
      e.preventDefault();
      if (state.layoutMode === 'tabs') setActiveTab(id);
      else focusPane(id);
    }
    return;
  }

  // Cmd+K: focus prompt
  if (e.key.toLowerCase() === 'k' && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    if (state.promptCollapsed) togglePrompt();
    document.getElementById('prompt').focus();
    return;
  }
  // Cmd+/: toggle library
  if (e.key === '/' && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    const popup = document.getElementById('library-popup');
    if (popup.hidden) openLibrary(); else closeLibrary();
    return;
  }
  // Cmd+Shift+C: toggle Compare
  if (e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
    e.preventDefault();
    const drawer = document.getElementById('compare-drawer');
    if (drawer.hidden) openCompare(); else closeCompare();
  }
});

let bannerTimer = null;
function showBanner(text, ms = 4500) {
  const el = document.getElementById('banner');
  el.textContent = text;
  el.classList.add('is-visible');
  if (bannerTimer) clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { el.classList.remove('is-visible'); }, ms);
}

loadLibrary()
  .then(loadState)
  .catch(err => {
    console.error('[multai] could not load settings', err);
    render();
  });
