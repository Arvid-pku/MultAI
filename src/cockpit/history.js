// Past questions: finished rounds kept in chrome.storage.local so they can be
// read again offline. Bounded: at most MAX_ROUNDS rounds and MAX_BYTES of
// serialized JSON; the oldest rounds are dropped first. Each answer is cut
// to MAX_ANSWER_CHARS. Rounds asked in a temporary chat never reach here.

export const HISTORY_KEY = 'multai.history';
export const PREFS_KEY = 'multai.prefs';
export const MAX_ROUNDS = 200;
export const MAX_BYTES = 3 * 1024 * 1024;
export const MAX_ANSWER_CHARS = 60000;

const cut = (s, n) => (typeof s === 'string' ? (s.length > n ? s.slice(0, n) + '\n\n[cut: longer than MultAI keeps]' : s) : '');

export async function keepHistoryEnabled() {
  const saved = await chrome.storage.local.get(PREFS_KEY);
  return saved[PREFS_KEY]?.keepHistory !== false;
}

export async function loadHistory() {
  const saved = await chrome.storage.local.get(HISTORY_KEY);
  const list = saved[HISTORY_KEY];
  return Array.isArray(list) ? list.filter(r => r && typeof r.id === 'string') : [];
}

// A storable copy of a round: only plain data, answers cut to size.
export function toRecord(round) {
  const answer = a => ({
    id: a.id,
    label: a.label,
    state: a.state,
    text: cut(a.text, MAX_ANSWER_CHARS),
    markdown: !!a.markdown,
    ms: a.ms || 0
  });
  return {
    id: round.id,
    at: round.at,
    prompt: cut(round.prompt, 20000),
    files: (round.files || []).slice(0, 20),
    answers: round.answers.map(answer),
    verdicts: (round.verdicts || []).map(v => ({ ...answer(v), judged: v.judged || [] }))
  };
}

function prune(list) {
  list.sort((a, b) => b.at - a.at);
  if (list.length > MAX_ROUNDS) list.length = MAX_ROUNDS;
  let size = JSON.stringify(list).length;
  while (list.length > 1 && size > MAX_BYTES) {
    const dropped = list.pop();
    size -= JSON.stringify(dropped).length + 1;
  }
  return list;
}

// Insert or replace one round. Returns false when history is turned off.
export async function saveRound(round) {
  if (!(await keepHistoryEnabled())) return false;
  const rec = toRecord(round);
  const list = (await loadHistory()).filter(r => r.id !== rec.id);
  list.push(rec);
  await chrome.storage.local.set({ [HISTORY_KEY]: prune(list) });
  return true;
}

export async function deleteRound(id) {
  const list = (await loadHistory()).filter(r => r.id !== id);
  await chrome.storage.local.set({ [HISTORY_KEY]: list });
}

export async function clearHistory() {
  await chrome.storage.local.remove(HISTORY_KEY);
}

export function matches(rec, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [rec.prompt, ...rec.answers.map(a => `${a.label}\n${a.text}`), ...(rec.verdicts || []).map(v => v.text)]
    .join('\n').toLowerCase();
  return q.split(/\s+/).every(w => hay.includes(w));
}

/** A round as Markdown, for copy and export. */
export function roundToMarkdown(round) {
  const when = new Date(round.at).toLocaleString();
  let md = `# ${firstLine(round.prompt)}\n\nAsked ${when} with MultAI.\n\n## Prompt\n\n${round.prompt}\n\n`;
  for (const a of round.answers) {
    md += `## ${a.label}\n\n${a.text ? a.text : `(${STATE_WORDS[a.state] || a.state})`}\n\n`;
  }
  for (const v of round.verdicts || []) {
    md += `## Verdict by ${v.label}\n\n${v.text || `(${STATE_WORDS[v.state] || v.state})`}\n\n`;
  }
  return md.trimEnd() + '\n';
}

export const STATE_WORDS = {
  waiting: 'waiting',
  writing: 'writing',
  finished: 'finished',
  failed: 'failed',
  signin: 'needs sign-in',
  unreadable: 'cannot read',
  stopped: 'stopped reading'
};

export function firstLine(s, n = 90) {
  const line = String(s || '').trim().split('\n')[0];
  return line.length > n ? line.slice(0, n - 1) + '…' : line;
}
