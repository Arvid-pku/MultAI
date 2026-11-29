// Init script: a minimal chrome.* API for loading the extension pages from
// the test origin (MULTAI_TEST_BASE). Storage is backed by localStorage so it survives
// reloads and is shared between the cockpit and options pages, and
// onChanged fires across pages through the "storage" event, as in Chrome.
(() => {
  if (location.origin !== '__BASE__') return;
  const LS = '__mockStorage';
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const read = () => { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } };
  const write = o => localStorage.setItem(LS, JSON.stringify(o));
  const listeners = [];
  const mock = window.__mock = { log: [], messages: [], optionsOpened: 0 };
  window.addEventListener('unhandledrejection', (e) => console.error('[unhandledrejection]', String(e.reason && e.reason.message || e.reason)));

  function fire(changes) {
    if (!Object.keys(changes).length) return;
    setTimeout(() => { for (const l of listeners) { try { l(changes, 'local'); } catch (e) { console.error(e); } } }, 0);
  }
  function diff(a, b) {
    const ch = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) ch[k] = { oldValue: a[k], newValue: b[k] };
    }
    return ch;
  }
  window.addEventListener('storage', (e) => {
    if (e.key !== LS) return;
    let a = {}, b = {};
    try { a = JSON.parse(e.oldValue || '{}'); b = JSON.parse(e.newValue || '{}'); } catch {}
    fire(diff(a, b));
  });

  const local = {
    async get(keys) {
      const all = read();
      if (keys == null) return clone(all);
      const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {};
      for (const k of list) {
        if (k in all) out[k] = clone(all[k]);
        else if (keys && typeof keys === 'object' && !Array.isArray(keys)) out[k] = keys[k];
      }
      return out;
    },
    async set(obj) {
      const before = read();
      const after = { ...before };
      for (const [k, v] of Object.entries(obj)) after[k] = clone(v);
      write(after);
      mock.log.push(['set', Object.keys(obj)]);
      fire(diff(before, after));
    },
    async remove(keys) {
      const before = read();
      const after = { ...before };
      for (const k of [].concat(keys)) delete after[k];
      write(after);
      fire(diff(before, after));
    },
    async clear() {
      const before = read();
      write({});
      mock.log.push(['clear']);
      fire(diff(before, {}));
    }
  };

  const ev = () => ({ _l: [], addListener(f) { this._l.push(f); }, removeListener(f) { this._l = this._l.filter(x => x !== f); }, hasListener(f) { return this._l.includes(f); } });

  window.chrome = window.chrome || {};
  Object.assign(window.chrome, {
    storage: { local, onChanged: { addListener: f => listeners.push(f), removeListener: f => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } } },
    runtime: {
      id: 'mockextid',
      getURL: p => `${location.origin}/${p.replace(/^\//, '')}`,
      sendMessage: async (msg) => { mock.messages.push(msg); return { ok: true }; },
      openOptionsPage: async () => { mock.optionsOpened++; },
      onMessage: ev(), onInstalled: ev(), onStartup: ev()
    },
    tabs: { query: async () => [], create: async (o) => { mock.messages.push({ tabsCreate: o }); return { id: 1 }; } }
  });
})();
