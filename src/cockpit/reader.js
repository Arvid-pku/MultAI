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
//    stop button. "Not generating" is trusted only if the stop button was
//    seen during this answer: then the answer is finished when the button has
//    gone and the text has not changed for STABLE_MS. If the stop button was
//    never seen (the selector may be stale), the text must not change for
//    UNKNOWN_QUIET_MS, because real models pause to think, search or run tools.
// 4. On finish, one multai:read-last, which may click the site's own copy
//    button once to get Markdown. If that text does not match what was read
//    from the page, the plain text is kept.
// 5. After finishing, a slow read-only watch (WATCH_AT after the finish): if
//    the last reply's text changed, the answer is reopened as "writing" and
//    read on until it finishes again.
// 6. No new reply and no stop button within START_MS -> shown as failed, but
//    a slow watch (every SLOW_MS) continues until TOTAL_MS and switches to
//    "writing" if a reply appears. Reading stops after TOTAL_MS; three failed
//    polls in a row -> "cannot read". Nothing is polled once reading is over.

import { MSG } from '../shared/messaging.js';

export const LIMITS = {
  POLL_MS: 700,
  PROBE_EVERY: 2,
  STABLE_MS: 1400,
  UNKNOWN_QUIET_MS: 8000,
  START_MS: 30000,
  SLOW_MS: 3000,
  WATCH_AT: [2000, 5000, 10000, 20000, 40000],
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

// One read of the last reply now: page text, then the copy path once.
// Returns { text, markdown } or null when the page shows no reply.
export async function readNow(ask, id) {
  let page = '';
  try {
    const r = await ask(id, { type: MSG.PEEK_REPLY }, LIMITS.PEEK_TIMEOUT_MS);
    page = String(r.text || '');
  } catch (_) { /* older content script: the copy read below still works */ }
  let copied = '';
  try {
    const r = await ask(id, { type: MSG.READ_LAST }, 6000);
    copied = String(r.text || '').trim();
  } catch (_) { /* keep the page text */ }
  if (copied && page && sameAnswer(copied, page) && norm(copied) !== norm(page)) return { text: copied, markdown: true };
  if (page) return { text: page, markdown: false };
  if (copied) return { text: copied, markdown: false };
  return null;
}

/**
 * Start reading. `update(patch)` receives partial answer objects:
 * { state, text, markdown, ms, note, updates }. `settled(state)` is called
 * each time the answer reaches a resting state (it may be reopened later).
 * Returns { stop(note), busy() }; busy() is true while the model is
 * expected to be writing (not during the slow watch after a finish).
 */
export function readAnswer({ ask, id, baseline, prompt, sentAt, update, settled }) {
  let phase = 'fast';         // fast | slow | watch | over
  let timer = null;
  let tick = 0;
  let started = false;
  let lastText = '';
  let lastChangeAt = sentAt;
  let generating = null;      // null: unknown
  let sawStop = false;        // the stop button was seen during this answer
  let peekFails = 0;
  let updates = 0;
  let finishedAt = 0;
  let watchIndex = 0;

  const schedule = (ms) => { clearTimeout(timer); timer = setTimeout(step, ms); };
  const rest = (patch) => {
    update(patch);
    try { settled?.(patch.state); } catch (_) {}
  };
  const over = () => { phase = 'over'; clearTimeout(timer); };

  const isNew = (r) => {
    const t = norm(r.text);
    if (!t) return false;
    if (t === norm(prompt)) return false;
    if (r.count > baseline.count) return true;
    return t !== norm(baseline.text);
  };

  async function peek() {
    try {
      const r = await ask(id, { type: MSG.PEEK_REPLY }, LIMITS.PEEK_TIMEOUT_MS);
      peekFails = 0;
      return r;
    } catch (_) {
      peekFails++;
      return null;
    }
  }

  function take(r) {
    const text = String(r.text);
    started = true;
    if (text === lastText) return false;
    lastText = text;
    lastChangeAt = Date.now();
    updates++;
    update({ state: 'writing', text, markdown: false, updates, note: '' });
    return true;
  }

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
    if (phase === 'over') return;
    const note = sawStop ? '' : 'The site showed no stop button, so MultAI waited for the text to stay unchanged for 8 seconds. If the answer looks cut off, use Read again.';
    finishedAt = Date.now();
    phase = 'watch';
    watchIndex = 0;
    rest({ state: 'finished', text, markdown, ms: Math.max(0, lastChangeAt - sentAt), updates, note });
    schedule(LIMITS.WATCH_AT[0]);
  }

  async function step() {
    if (phase === 'over') return;
    const now = Date.now();
    const elapsed = now - sentAt;

    if (phase === 'watch') {
      const r = await peek();
      if (phase !== 'watch') return;
      if (r && isNew(r) && norm(r.text) !== norm(lastText)) {
        // The site went on writing after it looked finished: read on.
        phase = 'fast';
        generating = null;
        take(r);
        schedule(LIMITS.POLL_MS);
        return;
      }
      watchIndex++;
      if (watchIndex >= LIMITS.WATCH_AT.length) return over();
      schedule(finishedAt + LIMITS.WATCH_AT[watchIndex] - Date.now());
      return;
    }

    if (phase === 'slow') {
      const r = await peek();
      if (phase !== 'slow') return;
      if (r && isNew(r)) {
        phase = 'fast';
        take(r);
        schedule(LIMITS.POLL_MS);
        return;
      }
      if (elapsed > LIMITS.TOTAL_MS) {
        update({ note: `No answer appeared within ${LIMITS.TOTAL_MS / 60000} minutes. MultAI stopped checking; use Read again or open the site.` });
        return over();
      }
      schedule(LIMITS.SLOW_MS);
      return;
    }

    // Fast phase.
    tick++;
    if (tick % LIMITS.PROBE_EVERY === 0 || tick === 1) {
      try {
        const p = await ask(id, { type: MSG.PROBE }, 2500);
        generating = !!p.state?.generating;
        if (generating) sawStop = true;
      } catch (_) { generating = null; }
    }
    if (phase !== 'fast') return;
    const r = await peek();
    if (phase !== 'fast') return;

    if (peekFails >= 3) {
      rest({ state: 'unreadable', note: 'MultAI cannot read answers on this page. The prompt was sent; read the answer on the site.', updates });
      return over();
    }
    if (r && isNew(r)) take(r);

    const quiet = Date.now() - lastChangeAt;
    if (started) {
      if (sawStop && generating === false && quiet >= LIMITS.STABLE_MS) return finalize();
      if (!sawStop && generating !== true && quiet >= LIMITS.UNKNOWN_QUIET_MS) return finalize();
    } else {
      if (generating && tick <= 2) update({ state: 'writing', updates });
      if (!sawStop && elapsed > LIMITS.START_MS) {
        rest({ state: 'failed', note: `No answer appeared within ${LIMITS.START_MS / 1000} seconds. MultAI keeps checking until ${LIMITS.TOTAL_MS / 60000} minutes have passed.`, updates });
        phase = 'slow';
        schedule(LIMITS.SLOW_MS);
        return;
      }
      if (sawStop && generating === false && elapsed > 4000) {
        // The site wrote something, but no reply element matched.
        rest({ state: 'unreadable', note: 'The site answered, but MultAI cannot find the answer on the page. Read again or open the site.', updates });
        phase = 'slow';
        schedule(LIMITS.SLOW_MS);
        return;
      }
    }

    if (elapsed > LIMITS.TOTAL_MS) {
      rest({ state: 'stopped', text: lastText, ms: lastChangeAt - sentAt, note: `Stopped reading after ${LIMITS.TOTAL_MS / 60000} minutes. Use Read again to read the site now.`, updates });
      return over();
    }
    schedule(LIMITS.POLL_MS);
  }

  schedule(LIMITS.POLL_MS);

  return {
    busy: () => phase === 'fast' || phase === 'slow',
    stop(note) {
      if (phase === 'over') return;
      const wasReading = phase === 'fast';
      const wasWaiting = phase === 'slow';
      over();
      if (wasReading) rest({ state: started ? 'stopped' : 'failed', text: lastText, note: note || 'Stopped reading.', updates });
      else if (wasWaiting) update({ note: note || 'Stopped checking.' });
    }
  };
}
