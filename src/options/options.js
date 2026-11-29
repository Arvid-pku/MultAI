import { PROVIDERS, DEFAULT_CREW } from '../shared/providers.js';
import { HISTORY_KEY, PREFS_KEY, loadHistory, clearHistory } from '../cockpit/history.js';

const STATE_KEY = 'multai.state';
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

async function loadState() {
  const saved = await chrome.storage.local.get(STATE_KEY);
  const state = saved[STATE_KEY] || {};
  const valid = new Set(PROVIDERS.map(p => p.id));
  const crew = Array.isArray(state.crew) ? state.crew.filter(id => valid.has(id)) : [...DEFAULT_CREW];
  return { ...state, crew };
}

// Write only the crew; the cockpit owns the other fields of the record.
async function saveCrew(crew) {
  const state = await loadState();
  state.crew = crew;
  await chrome.storage.local.set({ [STATE_KEY]: state });
}

function labelsOf(ids) {
  return ids.map(id => PROVIDERS.find(p => p.id === id)?.label).filter(Boolean);
}

async function renderCrew() {
  const { crew } = await loadState();
  const el = document.getElementById('crew-config');
  el.textContent = '';
  for (const provider of PROVIDERS) {
    const on = crew.includes(provider.id);
    const row = document.createElement('label');
    row.className = 'crew-config-row';
    const name = document.createElement('span');
    name.className = 'provider-name';
    name.textContent = provider.label;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'toggle' + (on ? ' is-on' : '');
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', String(on));
    toggle.setAttribute('aria-label', provider.label);
    toggle.dataset.provider = provider.id;
    toggle.addEventListener('click', async () => {
      const current = (await loadState()).crew;
      const next = current.includes(provider.id)
        ? current.filter(id => id !== provider.id)
        : [...current, provider.id];
      await saveCrew(next);
      await renderCrew();
      document.querySelector(`.toggle[data-provider="${provider.id}"]`)?.focus();
    });
    row.append(name, toggle);
    el.appendChild(row);
  }
  document.getElementById('crew-summary').textContent = crew.length
    ? `Asked: ${labelsOf(crew).join(', ')}.`
    : 'No model is selected. The cockpit sends nothing until you turn one on.';
}

function setStatus(text) {
  document.getElementById('data-status').textContent = text;
}

document.getElementById('reset-crew').addEventListener('click', async () => {
  await saveCrew([...DEFAULT_CREW]);
  await renderCrew();
  setStatus(`Models reset to ${labelsOf(DEFAULT_CREW).join(', ')}.`);
});

document.getElementById('clear-data').addEventListener('click', async () => {
  const ok = confirm('Clear all MultAI settings, saved prompts and past questions?\n\nYour chats on each provider website are untouched.');
  if (!ok) return;
  await chrome.storage.local.clear();
  await renderCrew();
  await renderHistory();
  setStatus('All MultAI data was cleared.');
});

async function renderHistory() {
  const saved = await chrome.storage.local.get(PREFS_KEY);
  const keep = saved[PREFS_KEY]?.keepHistory !== false;
  const t = document.getElementById('keep-history');
  t.classList.toggle('is-on', keep);
  t.setAttribute('aria-checked', String(keep));
  const n = (await loadHistory()).length;
  document.getElementById('history-count').textContent = (n === 1 ? '1 past question is kept.' : `${n} past questions are kept.`) + (keep ? '' : ' New questions are not kept.');
  document.getElementById('clear-history').disabled = n === 0;
}

document.getElementById('keep-history').addEventListener('click', async () => {
  const saved = await chrome.storage.local.get(PREFS_KEY);
  const prefs = { ...(saved[PREFS_KEY] || {}) };
  prefs.keepHistory = prefs.keepHistory === false;
  await chrome.storage.local.set({ [PREFS_KEY]: prefs });
  await renderHistory();
});

document.getElementById('clear-history').addEventListener('click', async () => {
  if (!confirm('Delete every past question kept by MultAI?\n\nYour chats on each provider website are untouched.')) return;
  await clearHistory();
  await renderHistory();
});

// Keep the page in sync when the cockpit changes the crew.
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && STATE_KEY in changes) renderCrew();
  if (area === 'local' && (HISTORY_KEY in changes || PREFS_KEY in changes)) renderHistory();
});

if (IS_MAC) {
  for (const k of document.querySelectorAll('kbd[data-mod]')) k.textContent = 'Cmd';
  for (const k of document.querySelectorAll('kbd[data-alt]')) k.textContent = 'Option';
}

Promise.all([renderCrew(), renderHistory()]).catch(err => console.error('[multai] could not load settings', err));
