// DOM for one round: the prompt, one column per model, verdicts, the judge
// editor and the round actions. Provider text only ever reaches the page
// through markdown.js (text nodes) or textContent.

import { renderMarkdown, renderPlain } from './markdown.js';
import { STATE_WORDS, splitQuotes } from './history.js';

const MIN_COL = 300;   // narrowest answer column, px (four fit at 1280 px)
const SLACK = 48;      // px a round may overflow the stage before its columns scroll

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

function wordCount(text) {
  const words = (String(text || '').match(/\S+/g) || []).length;
  return `${words.toLocaleString()} word${words === 1 ? '' : 's'}`;
}

export function formatStats(a) {
  const parts = [];
  if (a.ms) parts.push(a.ms < 60000 ? `${(a.ms / 1000).toFixed(1)} s` : `${Math.floor(a.ms / 60000)} min ${Math.round((a.ms % 60000) / 1000)} s`);
  if (a.text) parts.push(wordCount(a.text));
  return parts.join(', ');
}

// The one icon of the interface: a circular arrow for Read again. Static
// markup built node by node (never from an HTML string).
const SVG_NS = 'http://www.w3.org/2000/svg';
function readAgainIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const d of ['M13 8a5 5 0 1 1-1.46-3.54', 'M13 2.75v2.5h-2.5']) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

// Column number of an answer in its round (1-based).
const columnOf = (round, a) => round.answers.indexOf(a) + 1;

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
  if (!verdict) {
    const n = columnOf(round, a);
    const num = h('span', 'answer-num', String(n));
    if (n <= 9) num.title = `Alt+${n} reads this answer alone (Option+${n} on a Mac)`;
    head.append(num);
  }
  head.append(name, state, stats);

  const body = h('div', 'answer-body');
  const note = h('div', 'answer-note');
  const noteText = h('p', 'answer-note-text');
  const noteActions = h('div', 'answer-note-actions');
  if (!round.past) {
    noteActions.append(
      button('btn-ghost', 'Open the site', () => H.openSite(a.id)),
      button('btn-ghost', 'Send again', () => H.resend?.(round, a), { 'data-act': 'resend', 'aria-label': `Send again: ${a.label}` })
    );
  }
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
  if (!round.past) actions.append(button('link', 'Open site', () => H.openSite(a.id), { 'data-act': 'site' }));
  for (const b of actions.querySelectorAll('button')) b.setAttribute('aria-label', `${b.textContent}: ${a.label}${verdict ? ' verdict' : ''}`);
  if (!round.past) {
    const again = button('link icon-btn', null, () => H.readAgain(round, a, verdict), {
      'data-act': 'read-again',
      title: 'Read the last reply from the site again',
      'aria-label': `Read again: ${a.label}${verdict ? ' verdict' : ''}`
    });
    again.appendChild(readAgainIcon());
    actions.append(again);
  }

  sec.append(head);
  // A verdict names the columns it judged (older records have no list).
  if (verdict && a.judged?.length) {
    const judged = round.answers.filter(x => a.judged.includes(x.id)).map(x => `${columnOf(round, x)} ${x.label}`);
    if (judged.length) sec.append(h('p', 'verdict-judged', `Judged: ${judged.join(', ')}`));
  }
  sec.append(body, note, more, actions);
  a.el = sec;
  a.round = round;
  a.paintedText = null;
  // Columns never scroll by themselves; the scroll only updates the cue.
  sec.addEventListener('scroll', () => updateMore(sec), { passive: true });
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
  sec.dataset.state = a.state;
  sec.dataset.updates = String(a.updates || 0);
  sec.setAttribute('aria-busy', String(a.state === 'writing' || a.state === 'waiting'));
  sec.querySelector('.answer-state').textContent = STATE_WORDS[a.state] || a.state;
  // While written: the word count only (progress without motion).
  sec.querySelector('.answer-stats').textContent = isTerminal(a.state) ? formatStats(a)
    : a.state === 'writing' && a.text ? wordCount(a.text) : '';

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
  const resend = note.querySelector('[data-act="resend"]');
  if (resend) resend.hidden = !(a.unsent && round_canResend(a));

  const hasText = !!a.text;
  for (const act of ['copy', 'quote', 'read']) {
    const b = sec.querySelector(`[data-act="${act}"]`);
    if (b) b.disabled = !hasText;
  }

  if (a.round) fitRound(a.round);
  updateMore(sec);
}

// "Send again" is offered only in the latest round of the current
// conversation (not in older rounds, not in a past question).
function round_canResend(a) {
  const round = a.round;
  return !!round && !round.past && !!round.handlers?.canResend?.(round);
}

// Long answers: when a column is taller than the room left for it, every
// column of the round is limited so that the whole round (head, strip,
// columns, round actions) fits the visible stage; each column scrolls on its
// own with its head and its actions pinned. Short rounds keep their natural
// height. Verdicts and the judge editor are not counted.
function fitRound(round) {
  const art = round.el;
  if (!art) return;
  const stage = art.closest('.answers');
  if (!stage) return;
  const hgt = sel => art.querySelector(sel)?.offsetHeight || 0;
  const strip = art.querySelector('.round-strip');
  const outside = hgt('.round-head') + 12
    + (strip && getComputedStyle(strip).display !== 'none' ? strip.offsetHeight + 8 : 0)
    + hgt('.round-actions') + 12;
  const cols = art.querySelector('.round-answers');
  const cs = cols ? getComputedStyle(cols) : null;
  const rules = cs ? parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) : 0;
  const limit = Math.max(280, stage.clientHeight - outside - rules - 32);
  art.style.setProperty('--col-max', `${limit}px`);
  if (art.classList.contains('is-tall')) return;
  // A column at most SLACK px taller than the room keeps its natural height
  // (the page scrolls a little instead of every column scrolling a little).
  const tall = round.answers.some(a => a.el && a.el.scrollHeight > limit + SLACK);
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
  round.handlers = H;

  // The headline is the question without quoted text; each quote is folded
  // under it. A long headline is cut to three lines with "Show all".
  const head = h('header', 'round-head');
  const { text, quotes } = splitQuotes(round.prompt || '');
  const headline = text || (quotes.length ? `Quote from ${quotes[0].who}` : (round.prompt || '(attachments only)'));
  const title = h('h2', 'round-prompt', headline);
  title.id = `${round.id}-prompt`;
  art.setAttribute('aria-labelledby', title.id);
  head.append(title);
  const more = button('link round-more', 'Show all', () => {
    const open = title.classList.toggle('is-open');
    more.textContent = open ? 'Show less' : 'Show all';
    more.setAttribute('aria-expanded', String(open));
    layoutRound(round);
  }, { 'aria-expanded': 'false', 'aria-controls': title.id });
  more.hidden = true;
  head.append(more);
  for (const q of quotes) {
    const d = h('details', 'round-quote');
    const quote = h('blockquote');
    quote.appendChild(renderPlain(q.body));
    d.append(h('summary', null, `Quoted from ${q.who}`), quote);
    head.append(d);
  }
  const meta = h('p', 'round-meta');
  const bits = [timeLabel(round.at), `${round.answers.length} model${round.answers.length === 1 ? '' : 's'}`];
  if (round.files?.length) bits.push(`${round.files.length} file${round.files.length === 1 ? '' : 's'} attached`);
  if (round.temporary) bits.push('temporary, not saved');
  meta.textContent = bits.join(', ');
  head.append(meta);

  // Strip of model names: shown when not every column fits; each name
  // scrolls its column into view.
  const strip = h('div', 'round-strip');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Answers in this round');
  const prev = button('strip-step', 'Previous', () => step(round, -1), { 'aria-label': 'Previous answers' });
  const next = button('strip-step', 'Next', () => step(round, 1), { 'aria-label': 'More answers' });
  const names = h('div', 'strip-names');
  for (const a of round.answers) {
    const b = button('strip-name', `${columnOf(round, a)} ${a.label}`, () => scrollToAnswer(round, a.id));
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
  if (!round.past) actions.append(button('btn-ghost', 'Ask one model to judge', () => H.openJudge(round), { 'data-act': 'judge' }));
  actions.append(
    button('link', 'Copy as Markdown', () => H.copyRound(round), { 'data-act': 'copy-round' }),
    button('link', 'Export', () => H.exportRound(round), { 'data-act': 'export-round' })
  );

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
  const title = art.querySelector('.round-prompt');
  const more = art.querySelector('.round-more');
  if (title && more) more.hidden = !title.classList.contains('is-open') && title.scrollHeight <= title.clientHeight + 1;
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

export function composeJudgePrompt(round, ids, anonymous = false) {
  const chosen = round.answers.filter(a => ids.includes(a.id) && a.text);
  // Answers keep their column numbers, so "Answer 2" is column 2.
  const parts = chosen.map(a => `Answer ${columnOf(round, a)}${anonymous ? '' : ` (${a.label})`}:\n${a.text.trim()}`);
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
    l.append(cb, document.createTextNode(` ${columnOf(round, a)} ${a.label}`));
    pick.appendChild(l);
  }

  // Off by default: with it on, the prompt says "Answer 1:" without the
  // model's name; the verdict's "Judged" line still maps the numbers.
  const anon = h('label', 'judge-check judge-anon');
  const anonBox = document.createElement('input');
  anonBox.type = 'checkbox';
  anon.append(anonBox, document.createTextNode(' Hide model names from the judge'));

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
  const recompose = () => { if (!edited) ta.value = composeJudgePrompt(round, ids(), anonBox.checked); };
  ta.addEventListener('input', () => { edited = true; });
  pick.addEventListener('change', recompose);
  anonBox.addEventListener('change', recompose);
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
    box.append(title, pick, anon, judgeRow, promptLabel, row);
  }
  box.hidden = false;
  (pick.querySelector('input') || cancel).focus();
}

export function closeJudgeEditor(round) {
  const box = round.el?.querySelector('.judge-editor');
  if (box) { box.hidden = true; box.replaceChildren(); }
}
