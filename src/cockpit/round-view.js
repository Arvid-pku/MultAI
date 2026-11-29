// DOM for one round: the prompt, one column per model, verdicts, the judge
// editor and the round actions. Provider text only ever reaches the page
// through markdown.js (text nodes) or textContent.

import { renderMarkdown, renderPlain } from './markdown.js';
import { STATE_WORDS } from './history.js';

const MIN_COL = 320;   // narrowest answer column, px

const h = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const button = (cls, text, onClick, extra = {}) => {
  const b = h('button', cls, text);
  b.type = 'button';
  for (const [k, v] of Object.entries(extra)) b.setAttribute(k, v);
  if (onClick) b.addEventListener('click', onClick);
  return b;
};

const TERMINAL = new Set(['finished', 'failed', 'signin', 'unreadable', 'stopped']);
export const isTerminal = s => TERMINAL.has(s);

export function formatStats(a) {
  const parts = [];
  if (a.ms) parts.push(a.ms < 60000 ? `${(a.ms / 1000).toFixed(1)} s` : `${Math.floor(a.ms / 60000)} min ${Math.round((a.ms % 60000) / 1000)} s`);
  if (a.text) {
    const words = (a.text.match(/\S+/g) || []).length;
    parts.push(`${words.toLocaleString()} word${words === 1 ? '' : 's'}`);
  }
  return parts.join(', ');
}

function timeLabel(at) {
  const d = new Date(at);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* ---------- Answer column ---------- */

function buildAnswer(round, a, H, { verdict = false } = {}) {
  const sec = h('section', verdict ? 'answer verdict' : 'answer');
  sec.dataset.provider = a.id;
  const head = h('header', 'answer-head');
  const name = h('h3', 'answer-name', verdict ? `Verdict by ${a.label}` : a.label);
  name.id = `${round.id}-${verdict ? 'v' : 'a'}-${a.id}-${(round.verdicts || []).indexOf(a)}`;
  sec.setAttribute('aria-labelledby', name.id);
  const state = h('span', 'answer-state');
  const stats = h('span', 'answer-stats');
  head.append(name, state, stats);

  const body = h('div', 'answer-body');
  const note = h('div', 'answer-note');
  const noteText = h('p', 'answer-note-text');
  const noteActions = h('div', 'answer-note-actions');
  if (!round.past) noteActions.append(button('btn-ghost', 'Open the site', () => H.openSite(a.id)));
  note.append(noteText, noteActions);
  // Shown at the bottom edge of a column that scrolls and has more below.
  const more = h('div', 'answer-more', 'More below');
  more.setAttribute('aria-hidden', 'true');

  const actions = h('footer', 'answer-actions');
  actions.append(
    button('link', 'Copy', () => H.copyAnswer(a), { 'data-act': 'copy' }),
    button('link', 'Quote', () => H.quoteAnswer(a, selectionWithin(body)), { 'data-act': 'quote' })
  );
  if (!verdict) actions.append(button('link', 'Read alone', () => toggleReading(round, a.id), { 'data-act': 'read' }));
  if (!round.past) {
    actions.append(
      button('link', 'Read again', () => H.readAgain(round, a, verdict), { 'data-act': 'read-again', title: 'Read the last reply from the site now' }),
      button('link', 'Open site', () => H.openSite(a.id), { 'data-act': 'site' })
    );
  }
  for (const b of actions.querySelectorAll('button')) b.setAttribute('aria-label', `${b.textContent}: ${a.label}${verdict ? ' verdict' : ''}`);

  sec.append(head, body, note, more, actions);
  a.el = sec;
  a.round = round;
  a.paintedText = null;
  a.follow = true;
  // A column that scrolls follows new text while the answer is written,
  // unless the user has scrolled up in it.
  sec.addEventListener('scroll', () => {
    if (!sec._programmatic) a.follow = atEnd(sec);
    sec._programmatic = false;
    updateMore(sec);
  }, { passive: true });
  paintAnswer(a);
  return sec;
}

function selectionWithin(node) {
  const sel = window.getSelection?.();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
  const r = sel.getRangeAt(0);
  return node.contains(r.commonAncestorContainer) ? sel.toString().trim() : '';
}

const atEnd = el => el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
function updateMore(sec) {
  const scrolls = sec.scrollHeight > sec.clientHeight + 2;
  sec.classList.toggle('has-more', scrolls && !atEnd(sec));
}

/** Bring an answer element up to date with its data. */
export function paintAnswer(a) {
  const sec = a.el;
  if (!sec) return;
  const following = a.follow && sec.scrollHeight > sec.clientHeight + 2;
  sec.dataset.state = a.state;
  sec.dataset.updates = String(a.updates || 0);
  sec.setAttribute('aria-busy', String(a.state === 'writing' || a.state === 'waiting'));
  sec.querySelector('.answer-state').textContent = STATE_WORDS[a.state] || a.state;
  sec.querySelector('.answer-stats').textContent = isTerminal(a.state) ? formatStats(a) : '';

  const body = sec.querySelector('.answer-body');
  const key = `${a.markdown ? 'md' : 'txt'}:${a.text || ''}`;
  if (a.paintedText !== key) {
    a.paintedText = key;
    body.replaceChildren(a.text ? (a.markdown ? renderMarkdown(a.text) : renderPlain(a.text)) : document.createDocumentFragment());
    body.classList.toggle('is-plain', !a.markdown);
  }
  if (!a.text) {
    const waiting = a.state === 'waiting' ? 'Waiting for the answer to start.'
      : a.state === 'writing' ? 'The model is working on it.' : '';
    if (waiting) body.replaceChildren(h('p', 'answer-placeholder', waiting));
    a.paintedText = waiting ? null : a.paintedText;
  }

  const showNote = !!a.note || ['failed', 'signin', 'unreadable', 'stopped'].includes(a.state);
  const note = sec.querySelector('.answer-note');
  note.hidden = !showNote;
  note.querySelector('.answer-note-text').textContent = a.note || '';
  const readAgain = note.querySelector('.answer-note-actions .link');
  if (readAgain) readAgain.hidden = a.state === 'signin';

  const hasText = !!a.text;
  for (const act of ['copy', 'quote', 'read']) {
    const b = sec.querySelector(`[data-act="${act}"]`);
    if (b) b.disabled = !hasText;
  }

  if (a.round) fitRound(a.round);
  if (a.state === 'writing' && following && sec.classList.contains('is-scroller')) {
    sec._programmatic = true;
    sec.scrollTop = sec.scrollHeight;
  }
  updateMore(sec);
}

// Long answers: when a column is taller than the visible stage, every column
// of the round is limited to the stage height and scrolls on its own, with
// its header pinned. Short rounds keep their natural height.
function fitRound(round) {
  const art = round.el;
  if (!art) return;
  const stage = art.closest('.answers');
  if (!stage) return;
  const limit = Math.max(240, stage.clientHeight - 32);
  art.style.setProperty('--col-max', `${limit}px`);
  if (art.classList.contains('is-tall')) return;
  const tall = round.answers.some(a => a.el && a.el.scrollHeight > limit);
  if (!tall) return;
  art.classList.add('is-tall');
  for (const a of round.answers) a.el?.classList.add('is-scroller');
}

/* ---------- Round ---------- */

export function buildRound(round, H) {
  const art = h('article', 'round');
  art.dataset.roundId = round.id;
  art.tabIndex = -1;
  round.el = art;

  const head = h('header', 'round-head');
  const title = h('h2', 'round-prompt', round.prompt || '(attachments only)');
  title.id = `${round.id}-prompt`;
  art.setAttribute('aria-labelledby', title.id);
  const meta = h('p', 'round-meta');
  const bits = [timeLabel(round.at), `${round.answers.length} model${round.answers.length === 1 ? '' : 's'}`];
  if (round.files?.length) bits.push(`${round.files.length} file${round.files.length === 1 ? '' : 's'} attached`);
  if (round.temporary) bits.push('temporary, not saved');
  meta.textContent = bits.join(', ');
  head.append(title, meta);

  // Strip of model names: shown when not every column fits; each name
  // scrolls its column into view.
  const strip = h('div', 'round-strip');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Answers in this round');
  const prev = button('strip-step', 'Previous', () => step(round, -1), { 'aria-label': 'Previous answers' });
  const next = button('strip-step', 'Next', () => step(round, 1), { 'aria-label': 'More answers' });
  const names = h('div', 'strip-names');
  for (const a of round.answers) {
    const b = button('strip-name', a.label, () => scrollToAnswer(round, a.id));
    b.dataset.provider = a.id;
    names.appendChild(b);
  }
  const count = h('span', 'strip-count');
  strip.append(count, names, prev, next);

  const reading = h('div', 'reading-bar');
  reading.append(
    h('span', 'reading-label'),
    button('link', 'Previous model', () => stepReading(round, -1), { 'data-act': 'reading-prev' }),
    button('link', 'Next model', () => stepReading(round, 1), { 'data-act': 'reading-next' }),
    button('btn-ghost', 'Back to all answers', () => toggleReading(round, null), { 'data-act': 'reading-close' })
  );

  const cols = h('div', 'round-answers');
  for (const a of round.answers) cols.appendChild(buildAnswer(round, a, H));
  cols.addEventListener('scroll', () => updateStrip(round), { passive: true });

  const verdicts = h('div', 'round-verdicts');
  for (const v of round.verdicts || []) verdicts.appendChild(buildAnswer(round, v, H, { verdict: true }));

  const judge = h('div', 'judge-editor');
  judge.hidden = true;

  const actions = h('footer', 'round-actions');
  actions.append(
    button('link', 'Copy as Markdown', () => H.copyRound(round), { 'data-act': 'copy-round' }),
    button('link', 'Export', () => H.exportRound(round), { 'data-act': 'export-round' })
  );
  if (!round.past) actions.append(button('btn-ghost', 'Ask one model to judge', () => H.openJudge(round), { 'data-act': 'judge' }));

  art.append(head, strip, reading, cols, verdicts, judge, actions);
  return art;
}

export function addVerdict(round, v, H) {
  round.el.querySelector('.round-verdicts').appendChild(buildAnswer(round, v, H, { verdict: true }));
}

/* ---------- Column layout ---------- */

// Whole columns only: as many columns of at least MIN_COL as fit, sharing
// the width; the rest are reached by scrolling sideways (strip + buttons).
export function layoutRound(round) {
  const art = round.el;
  if (!art) return;
  const cols = art.querySelector('.round-answers');
  const n = round.answers.length;
  const w = cols.clientWidth || art.clientWidth;
  if (!w) return;
  const k = Math.max(1, Math.min(n, Math.floor(w / MIN_COL)));
  cols.style.setProperty('--col-w', `${w / k}px`);
  art.dataset.overflow = String(n > k);
  round.perView = k;
  updateStrip(round);
  fitRound(round);
  for (const a of round.answers) if (a.el) updateMore(a.el);
}

function firstVisibleIndex(round) {
  const cols = round.el.querySelector('.round-answers');
  const colW = cols.clientWidth / (round.perView || 1);
  return Math.round(cols.scrollLeft / Math.max(1, colW));
}

function updateStrip(round) {
  const art = round.el;
  if (!art || art.dataset.overflow !== 'true') return;
  const k = round.perView || 1;
  const n = round.answers.length;
  const first = Math.min(firstVisibleIndex(round), n - k);
  art.querySelector('.strip-count').textContent = `Showing ${first + 1}${k > 1 ? `–${first + k}` : ''} of ${n}`;
  art.querySelectorAll('.strip-name').forEach((b, i) => {
    const vis = i >= first && i < first + k;
    b.classList.toggle('is-visible', vis);
    b.setAttribute('aria-current', vis ? 'true' : 'false');
  });
  const [prev, next] = art.querySelectorAll('.strip-step');
  prev.disabled = first <= 0;
  next.disabled = first + k >= n;
}

function scrollBehavior() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function step(round, dir) {
  const cols = round.el.querySelector('.round-answers');
  const k = round.perView || 1;
  const colW = cols.clientWidth / k;
  const target = Math.max(0, firstVisibleIndex(round) + dir * k);
  cols.scrollTo({ left: target * colW, behavior: scrollBehavior() });
}

function scrollToAnswer(round, id) {
  const i = round.answers.findIndex(a => a.id === id);
  if (i < 0) return;
  const cols = round.el.querySelector('.round-answers');
  const k = round.perView || 1;
  const first = firstVisibleIndex(round);
  if (i >= first && i < first + k) return round.answers[i].el?.querySelector('.answer-name')?.focus?.();
  const colW = cols.clientWidth / k;
  cols.scrollTo({ left: Math.min(i, round.answers.length - k) * colW, behavior: scrollBehavior() });
}

/* ---------- Reading one answer at full width ---------- */

export function toggleReading(round, id) {
  const art = round.el;
  const current = art.dataset.reading || null;
  const next = id && id !== current ? id : null;
  if (next) art.dataset.reading = next; else delete art.dataset.reading;
  for (const a of round.answers) a.el.classList.toggle('is-reading', a.id === next);
  if (next) {
    const i = round.answers.findIndex(a => a.id === next);
    art.querySelector('.reading-label').textContent = `${round.answers[i].label}, ${i + 1} of ${round.answers.length}`;
    art.querySelector('[data-act="reading-prev"]').disabled = i === 0;
    art.querySelector('[data-act="reading-next"]').disabled = i === round.answers.length - 1;
    art.querySelector('[data-act="reading-close"]').focus();
  } else {
    requestAnimationFrame(() => layoutRound(round));
    if (current) round.answers.find(a => a.id === current)?.el.querySelector('[data-act="read"]')?.focus();
  }
  return next;
}

function stepReading(round, dir) {
  const i = round.answers.findIndex(a => a.id === round.el.dataset.reading);
  const j = i + dir;
  if (j < 0 || j >= round.answers.length) return;
  toggleReading(round, round.answers[j].id);
}

/* ---------- Judge editor ---------- */

export function composeJudgePrompt(round, ids) {
  const chosen = round.answers.filter(a => ids.includes(a.id) && a.text);
  const parts = chosen.map((a, i) => `Answer ${i + 1} (${a.label}):\n${a.text.trim()}`);
  return 'Several AI models answered the same question. Judge their answers: say which one is the most correct and useful, point out any errors, and explain your reasoning briefly.\n\n'
    + `Question:\n${round.prompt.trim()}\n\n` + parts.join('\n\n');
}

/**
 * Fill the round's judge editor. `models` = [{ id, label, ready }].
 * `onSend({ judge, ids, prompt })`, `onCancel()`.
 */
export function openJudgeEditor(round, models, onSend, onCancel) {
  const box = round.el.querySelector('.judge-editor');
  box.replaceChildren();
  const title = h('h3', 'judge-title', 'Ask one model to judge');
  const withText = round.answers.filter(a => a.text);

  const pick = h('fieldset', 'judge-pick');
  pick.append(h('legend', null, 'Answers to judge'));
  for (const a of withText) {
    const l = h('label', 'judge-check');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = a.id;
    cb.checked = true;
    l.append(cb, document.createTextNode(` ${a.label}`));
    pick.appendChild(l);
  }

  const judgeRow = h('label', 'judge-who');
  judgeRow.append(document.createTextNode('Judge '));
  const select = document.createElement('select');
  for (const m of models) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.ready ? m.label : `${m.label} (not ready)`;
    o.disabled = !m.ready;
    select.appendChild(o);
  }
  const firstReady = models.find(m => m.ready);
  if (firstReady) select.value = firstReady.id;
  judgeRow.appendChild(select);

  const promptLabel = h('label', 'judge-prompt-label', 'Prompt for the judge (you can edit it)');
  const ta = document.createElement('textarea');
  ta.className = 'judge-prompt';
  ta.rows = 8;
  promptLabel.appendChild(ta);
  let edited = false;
  const ids = () => Array.from(pick.querySelectorAll('input:checked')).map(c => c.value);
  const recompose = () => { if (!edited) ta.value = composeJudgePrompt(round, ids()); };
  ta.addEventListener('input', () => { edited = true; });
  pick.addEventListener('change', recompose);
  recompose();

  const send = button('btn-primary', 'Send to judge', () => {
    if (!ids().length) { status.textContent = 'Tick at least one answer.'; return; }
    if (!select.value || select.selectedOptions[0]?.disabled) { status.textContent = 'Choose a judge that is ready.'; return; }
    onSend({ judge: select.value, ids: ids(), prompt: ta.value.trim() });
  });
  const cancel = button('link', 'Cancel', onCancel);
  const status = h('p', 'judge-status');
  status.setAttribute('role', 'status');
  const row = h('div', 'judge-actions');
  row.append(send, cancel, status);

  if (!withText.length) {
    box.append(title, h('p', 'judge-status', 'No answer has text yet. Wait until the models have answered.'), row);
    send.disabled = true;
  } else {
    box.append(title, pick, judgeRow, promptLabel, row);
  }
  box.hidden = false;
  (pick.querySelector('input') || cancel).focus();
}

export function closeJudgeEditor(round) {
  const box = round.el?.querySelector('.judge-editor');
  if (box) { box.hidden = true; box.replaceChildren(); }
}
