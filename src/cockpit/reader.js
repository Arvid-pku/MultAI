// Reads one model's answer while it is being written.
//
// Scheme (the provider pages are fragile, so every step has a fallback):
// 1. Before the prompt is sent, take a baseline: how many reply elements the
//    page has and the text of the last one (multai:peek-reply, read-only).
// 2. After sending, poll multai:peek-reply every POLL_MS. A reply is new when
//    the page has more reply elements than at the baseline, or when the last
//    reply's text differs from the baseline text (sites that replace or
//    virtualise old messages). Text equal to the prompt is ignored (a
//    selector that also matches the user's own message).
// 3. Every PROBE_EVERY polls, multai:probe says whether the site shows its
//    stop button. The answer is finished when the site no longer generates
//    and the text has not changed for STABLE_TICKS polls; if generation state
//    cannot be read, after UNKNOWN_STABLE_TICKS unchanged polls.
// 4. On finish, one multai:read-last, which may click the site's own copy
//    button once to get Markdown. If that text does not match what was read
//    from the page, the plain text is kept.
// 5. Limits: no new reply and no stop button within START_MS -> failed;
//    reading stops after TOTAL_MS whatever happens; three failed polls in a
//    row -> "cannot read". Polling stops in every terminal state.

import { MSG } from '../shared/messaging.js';

export const LIMITS = {
  POLL_MS: 700,
  PROBE_EVERY: 2,
  STABLE_TICKS: 2,
  UNKNOWN_STABLE_TICKS: 6,
  START_MS: 30000,
  TOTAL_MS: 5 * 60 * 1000,
  PEEK_TIMEOUT_MS: 2500,
  BASELINE_TIMEOUT_MS: 1500
};

const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const words = s => String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

// True when the copied text (Markdown) is very likely the same answer as the
// text read from the page: at least 80% of the page's words occur in the
// copy, and the copy is not much longer (an older reply would fail both).
export function sameAnswer(copied, pageText) {
  const a = words(copied), b = words(pageText);
  if (!a.length || !b.length) return false;
  if (a.length > b.length * 2 + 20) return false;
  const set = new Set(a);
  const hit = b.filter(w => set.has(w)).length;
  return hit / b.length >= 0.8;
}

export async function takeBaseline(ask, id) {
  try {
    const r = await ask(id, { type: MSG.PEEK_REPLY }, LIMITS.BASELINE_TIMEOUT_MS);
    return { ok: true, count: Number(r.count) || 0, text: String(r.text || '') };
  } catch (_) {
    return { ok: false, count: 0, text: '' };
  }
}

/**
 * Start reading. `update(patch)` receives partial answer objects:
 * { state, text, markdown, ms, note, updates }. Returns { stop(note), done }.
 */
export function readAnswer({ ask, id, baseline, prompt, sentAt, update }) {
  let stopped = false;
  let timer = null;
  let tick = 0;
  let started = false;
  let lastText = '';
  let lastChangeAt = sentAt;
  let stable = 0;
  let generating = null;   // null: unknown
  let sawGenerating = false;
  let peekFails = 0;
  let updates = 0;
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });

  const finish = (patch) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    update(patch);
    resolveDone(patch.state);
  };

  const isNew = (r) => {
    const t = norm(r.text);
    if (!t) return false;
    if (t === norm(prompt)) return false;
    if (r.count > baseline.count) return true;
    return t !== norm(baseline.text);
  };

  async function finalize() {
    let text = lastText;
    let markdown = false;
    try {
      const r = await ask(id, { type: MSG.READ_LAST }, 6000);
      const copied = String(r.text || '').trim();
      // Use the copy only if it is the same answer and actually differs from
      // the page text (i.e. it carries Markdown markers).
      if (copied && sameAnswer(copied, lastText) && norm(copied) !== norm(lastText)) {
        text = copied;
        markdown = true;
      }
    } catch (_) { /* keep the plain text */ }
    finish({ state: 'finished', text, markdown, ms: Math.max(0, lastChangeAt - sentAt), updates, note: '' });
  }

  async function poll() {
    if (stopped) return;
    tick++;
    const elapsed = Date.now() - sentAt;

    if (tick % LIMITS.PROBE_EVERY === 0 || tick === 1) {
      try {
        const p = await ask(id, { type: MSG.PROBE }, 2500);
        generating = !!p.state?.generating;
        if (generating) sawGenerating = true;
      } catch (_) { generating = null; }
    }
    if (stopped) return;

    let r = null;
    try {
      r = await ask(id, { type: MSG.PEEK_REPLY }, LIMITS.PEEK_TIMEOUT_MS);
      peekFails = 0;
    } catch (_) {
      peekFails++;
    }
    if (stopped) return;

    if (peekFails >= 3) {
      return finish({ state: 'unreadable', note: 'MultAI cannot read answers on this page. The prompt was sent; read the answer on the site.', updates });
    }

    if (r && isNew(r)) {
      const text = String(r.text);
      if (!started) started = true;
      if (text !== lastText) {
        lastText = text;
        lastChangeAt = Date.now();
        stable = 0;
        updates++;
        update({ state: 'writing', text, markdown: false, updates });
      } else {
        stable++;
      }
    } else if (r && started) {
      stable++;
    }

    if (started) {
      if (generating === false && stable >= LIMITS.STABLE_TICKS) return finalize();
      if (generating === null && stable >= LIMITS.UNKNOWN_STABLE_TICKS) return finalize();
    } else {
      if (generating && tick <= 2) update({ state: 'writing', updates });
      if (!sawGenerating && elapsed > LIMITS.START_MS) {
        return finish({ state: 'failed', note: `No answer appeared within ${LIMITS.START_MS / 1000} seconds.`, updates });
      }
      if (sawGenerating && generating === false && elapsed > 4000) {
        // The site wrote something, but no reply element matched.
        return finish({ state: 'unreadable', note: 'The site answered, but MultAI cannot find the answer on the page.', updates });
      }
    }

    if (elapsed > LIMITS.TOTAL_MS) {
      return finish({ state: 'stopped', text: lastText, ms: lastChangeAt - sentAt, note: `Stopped reading after ${LIMITS.TOTAL_MS / 60000} minutes.`, updates });
    }
    timer = setTimeout(poll, LIMITS.POLL_MS);
  }

  timer = setTimeout(poll, LIMITS.POLL_MS);

  return {
    done,
    stop(note) { finish({ state: started ? 'stopped' : 'failed', text: lastText, note: note || 'Stopped reading.', updates }); }
  };
}
