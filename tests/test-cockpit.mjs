// End-to-end tests of the cockpit and the settings page against stub
// providers (see lib.mjs). Every check asserts a result. Usage:
//   node tests/test-cockpit.mjs [section ...]
// Sections: firstrun sendrace answers judge history failsafe errors focus reading long sites keys composer layout options
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { launch, openCockpit, waitReady, stubEval, frameFor, getStorage, BASE, OUT, REPO, ALL } from './lib.mjs';

const only = process.argv.slice(2);
const run = name => !only.length || only.includes(name);
let passed = 0, failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? `\n     ${String(detail).slice(0, 600)}` : ''}`); }
}
fs.mkdirSync(OUT, { recursive: true });

const FOUR = ['chatgpt', 'claude', 'gemini', 'grok'];
const answersState = { 'multai.state': { crew: FOUR, view: 'answers' } };
const Q1 = 'How do I reverse a list in Python?';
const mod = 'Control';

async function sendPrompt(page, text) {
  await page.fill('#prompt', text);
  await page.press('#prompt', `${mod}+Enter`);
}

// Wait until every answer of round `index` is in a terminal state.
async function waitRound(page, index, timeout = 30000) {
  try {
    await page.waitForFunction((i) => {
      const r = document.querySelectorAll('#conversation .round')[i];
      if (!r) return false;
      return [...r.querySelectorAll('.answer')].every(a => ['finished', 'failed', 'signin', 'unreadable', 'stopped'].includes(a.dataset.state));
    }, index, { timeout });
    return true;
  } catch (_) { return false; }
}

const answers = (page, i) => page.$$eval('#conversation .round', (rs, i) => [...rs[i].querySelectorAll('.round-answers > .answer')].map(a => ({
  id: a.dataset.provider, state: a.dataset.state, updates: Number(a.dataset.updates),
  stats: a.querySelector('.answer-stats').textContent, text: a.querySelector('.answer-body').innerText,
  note: a.querySelector('.answer-note').hidden ? '' : a.querySelector('.answer-note-text').textContent
})), i);

// Layout problems inside the cockpit: page scrolls sideways, composer not
// fully visible, answer columns overlapping, answer headers clipped.
async function layoutProblems(page) {
  return page.evaluate(() => {
    const out = [];
    const W = innerWidth, H = innerHeight;
    if (document.documentElement.scrollWidth > W + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${W})`);
    const c = document.getElementById('composer').getBoundingClientRect();
    if (c.bottom > H + 1 || c.top < 0) out.push(`composer outside the window (${c.top}-${c.bottom})`);
    const top = document.querySelector('.topbar').getBoundingClientRect();
    if (top.top < 0 || top.height > 120) out.push(`top bar height ${top.height}`);
    for (const el of document.querySelectorAll('.topbar button, .composer button, .sites-bar button')) {
      if (!el.offsetParent) continue;
      const r = el.getBoundingClientRect();
      const host = el.closest('.top-actions, .chips') || document.body;
      const hr = host.getBoundingClientRect();
      if (host === document.body && (r.right > W + 1 || r.left < -1)) out.push(`control outside the window: ${el.textContent}`);
      if (el.scrollWidth > el.clientWidth + 1) out.push(`clipped control text: ${el.textContent}`);
      void hr;
    }
    for (const round of document.querySelectorAll('.round')) {
      if (round.closest('[hidden]') || !round.offsetParent) continue;
      const cols = [...round.querySelectorAll('.round-answers > .answer')].filter(a => getComputedStyle(a).display !== 'none');
      const rects = cols.map(a => a.getBoundingClientRect());
      for (let i = 1; i < rects.length; i++) if (rects[i].left < rects[i - 1].right - 1) out.push(`columns overlap in ${round.dataset.roundId}`);
      for (const h of round.querySelectorAll('.answer-head')) if (h.scrollWidth > h.clientWidth + 1) out.push('clipped answer header');
      for (const a of cols) if (a.getBoundingClientRect().width < 300 && !round.dataset.reading && innerWidth > 400) out.push(`column narrower than 300 px (${a.getBoundingClientRect().width})`);
    }
    return out;
  });
}

const visibleProblems = probs => probs.filter(p => !/ERR_ABORTED/.test(p));

/* ------------------------------------------------------------------ */
const browser = await launch();
try {

if (run('firstrun')) {
  const rows = page => page.$$eval('#ready-list .ready-row', rs => rs.map(r => ({ id: r.dataset.provider, key: r.dataset.key, num: r.querySelector('.ready-num')?.textContent, word: r.querySelector('.ready-state')?.textContent, open: !!r.querySelector('.ready-open') && getComputedStyle(r.querySelector('.ready-open')).display !== 'none' })));
  {
    const { page, problems, ctx } = await openCockpit(browser, {});
    check('first run: opens the Answers view with the empty state', (await page.getAttribute('body', 'data-view')) === 'answers' && await page.isVisible('#empty'));
    const early = await rows(page);
    check('first run: the empty state lists the four selected models in order, numbered', early.map(r => r.id).join() === FOUR.join() && early.map(r => r.num).join() === '1,2,3,4' && (await page.getAttribute('#ready-list', 'aria-label')) === 'Models that will answer', JSON.stringify(early));
    const ready = await waitReady(page, FOUR);
    check('first run: default four models become ready', ready);
    await page.waitForTimeout(800);
    const r = await rows(page);
    check('first run: each row says "ready" and has no Open site button', r.length === 4 && r.every(x => x.key === 'ready' && x.word === 'ready' && !x.open), JSON.stringify(r));
    check('first run: seven chips, four selected', (await page.$$eval('#chips .chip', cs => cs.map(c => c.getAttribute('aria-pressed')).join())) === 'true,true,true,true,false,false,false');
    check('first run: four panes exist under the reading layer', (await page.$$eval('.pane:not(.is-hidden)', ps => ps.length)) === 4);
    check('first run: send hint names the platform key', /^(Cmd|Ctrl)\+Enter$/.test(await page.textContent('#send-hint')));
    await page.screenshot({ path: path.join(OUT, 'firstrun-1440x900.png') });
    const sheet = await page.evaluate(() => {
      const l = document.getElementById('ready-list');
      const cs = getComputedStyle(l);
      return { bw: cs.borderTopWidth, bc: cs.borderTopColor, title: Math.round(document.querySelector('.empty-title').getBoundingClientRect().left), list: Math.round(l.getBoundingClientRect().left), rows: [...l.children].map(r => { const b = r.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.width)]; }) };
    });
    check('blank sheet: an ink rule (2 px, text colour) over four columns side by side, each at least 300 px wide, aligned with the headline', sheet.bw === '2px' && sheet.bc === 'rgb(27, 30, 36)' && sheet.rows.length === 4 && sheet.rows.every(([t, w]) => t === sheet.rows[0][0] && w >= 300) && Math.abs(sheet.title - sheet.list) <= 1, JSON.stringify(sheet));
    await sendPrompt(page, Q1);
    await page.waitForSelector('#conversation .round');
    await page.waitForTimeout(300);
    const roundRule = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.round-answers')); return { bw: c.borderTopWidth, bc: c.borderTopColor, left: Math.round(document.querySelector('.round-prompt').getBoundingClientRect().left) }; });
    check('blank sheet: a round has the same ink rule and its question starts where the empty headline started', roundRule.bw === '2px' && roundRule.bc === 'rgb(27, 30, 36)' && Math.abs(roundRule.left - sheet.title) <= 1, JSON.stringify(roundRule));
    await waitRound(page, 0);
    await page.click('[data-view-btn="sites"]');
    await page.waitForTimeout(200);
    check('first run: with every model ready the Sites view shows no sign-in bar', await page.isHidden('#sites-intro'));
    check('first run: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
    await ctx.close();
  }
  {
    const { page, problems, ctx } = await openCockpit(browser, { scenarios: { claude: 'loggedout' } });
    await waitReady(page, FOUR);
    await page.waitForFunction(() => document.querySelector('#ready-list .ready-row[data-provider="claude"]')?.dataset.key === 'signin', null, { timeout: 8000 }).catch(() => {});
    const c = (await rows(page)).find(x => x.id === 'claude');
    check('first run: a signed-out model\'s row says "needs sign-in" and offers Open site', c.key === 'signin' && c.word === 'needs sign-in' && c.open, JSON.stringify(c));
    await page.screenshot({ path: path.join(OUT, 'firstrun-signin-1440x900.png') });
    await page.click('#ready-list .ready-row[data-provider="claude"] .ready-open');
    await page.waitForTimeout(200);
    const site = await page.evaluate(() => ({ view: document.body.dataset.view, mode: document.getElementById('grid').dataset.mode, top: document.querySelector('.pane.is-top')?.dataset.provider, intro: !document.getElementById('sites-intro').hidden && document.getElementById('sites-intro').offsetParent !== null, text: document.getElementById('sites-intro').textContent }));
    check('first run: Open site shows that site alone in Sites, with the sign-in bar', site.view === 'sites' && site.mode === 'focus' && site.top === 'claude' && site.intro && site.text.includes('marked "sign in"'), JSON.stringify(site));
    await page.click('#intro-go');
    check('first run: "Back to Answers" returns to the Answers view', (await page.getAttribute('body', 'data-view')) === 'answers' && await page.isVisible('#empty'));
    check('first run (signed out): no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
    await ctx.close();
  }
  {
    const { page, problems, ctx } = await openCockpit(browser, { width: 390, height: 844 });
    await waitReady(page, FOUR);
    await page.waitForTimeout(800);
    const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, rows: [...document.querySelectorAll('#ready-list .ready-row')].map(r => { const b = r.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), Math.round(b.top)]; }) }));
    const tops = [...new Set(fit.rows.map(r => r[2]))];
    check('first run 390x844: the rows fit as two rows of two, no horizontal scroll', fit.sw <= 390 && fit.rows.length === 4 && fit.rows.every(([l, r]) => l >= 0 && r <= 390) && tops.length === 2 && fit.rows.filter(r => r[2] === tops[0]).length === 2, JSON.stringify(fit));
    await page.screenshot({ path: path.join(OUT, 'firstrun-390x844.png') });
    check('first run 390x844: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
    await ctx.close();
  }
  {
    const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew: ALL, view: 'answers' } } });
    await waitReady(page, ALL);
    await page.waitForTimeout(800);
    const rows7 = await page.$$eval('#ready-list .ready-row', rs => rs.map(r => { const b = r.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.width)]; }));
    check('blank sheet: seven models make seven columns on one line, each at least 170 px wide', rows7.length === 7 && rows7.every(([t, w]) => t === rows7[0][0] && w >= 170), JSON.stringify(rows7));
    await page.screenshot({ path: path.join(OUT, 'firstrun-7-1440x900.png') });
    check('first run (seven): no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
    await ctx.close();
  }
  {
    const { page, problems, ctx } = await openCockpit(browser, { scenarios: { claude: 'loggedout' }, colorScheme: 'dark' });
    await waitReady(page, FOUR);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, 'firstrun-dark-1440x900.png') });
    check('first run (dark): no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
    await ctx.close();
  }
}

if (run('sendrace')) {
  // Grok accepts the prompt about 2.5 s late (its send button stays disabled);
  // the other columns must not wait for it.
  const { page, problems, ctx } = await openCockpit(browser, { storage: answersState, scenarios: { grok: 'slowsend' } });
  check('sendrace: four stub sites ready', await waitReady(page, FOUR));
  await page.waitForTimeout(500);
  await sendPrompt(page, Q1);
  await page.waitForSelector('#conversation .round', { timeout: 1500 });
  await page.waitForTimeout(2000);
  const at2 = await answers(page, 0);
  const st = id => at2.find(a => a.id === id);
  check('sendrace: 2 s after sending, the three fast columns are writing with text and Grok is waiting',
    ['chatgpt', 'claude', 'gemini'].every(id => st(id).state === 'writing' && st(id).text.trim().length > 0 && !/^Waiting for/.test(st(id).text)) && st('grok').state === 'waiting',
    JSON.stringify(at2.map(a => [a.id, a.state, a.text.slice(0, 30)])));
  await page.screenshot({ path: path.join(OUT, 'sendrace-2s-1440x900.png') });
  const done = await waitRound(page, 0, 30000);
  const fin = await answers(page, 0);
  check('sendrace: all four finish without a note', done && fin.every(a => a.state === 'finished' && !a.note), JSON.stringify(fin.map(a => [a.id, a.state, a.note])));
  const claudeSecs = Number((/^(\d+(?:\.\d)?) s/.exec(fin.find(a => a.id === 'claude').stats) || [])[1]);
  check('sendrace: Claude\'s time is counted from its own send (under 5.0 s)', claudeSecs > 0 && claudeSecs < 5.0, fin.find(a => a.id === 'claude').stats);
  check('sendrace: Grok received the prompt once', (await stubEval(page, 'grok', () => window.__sent.length)) === 1);
  check('sendrace: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

let historyPage = null;   // kept from the "answers" section for later sections
if (run('answers') || run('judge') || run('history')) {
  const { page, problems, ctx } = await openCockpit(browser, { storage: answersState });
  historyPage = { page, problems, ctx };
  check('answers: four stub sites ready', await waitReady(page, FOUR));

  // Round 1
  const t0 = Date.now();
  await sendPrompt(page, Q1);
  await page.waitForSelector('#conversation .round', { timeout: 1500 });
  const appearMs = Date.now() - t0;
  const first = await answers(page, 0);
  check('answers: the round appears at once with four answers', appearMs < 1500 && first.length === 4, `${appearMs} ms, ${first.length}`);
  check('answers: answers start as waiting or writing', first.every(a => ['waiting', 'writing'].includes(a.state)), JSON.stringify(first.map(a => a.state)));
  // Frames stay laid out under the reading layer.
  const frames = await page.$$eval('.pane:not(.is-hidden) iframe', fs => fs.map(f => { const r = f.getBoundingClientRect(); return { w: r.width, h: r.height, vis: r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight, disp: getComputedStyle(f.closest('.pane')).display }; }));
  check('answers view: every frame has its full size and intersects the viewport', frames.length === 4 && frames.every(f => f.w > 600 && f.h > 400 && f.vis && f.disp !== 'none'), JSON.stringify(frames));
  const covered = await page.evaluate(() => { const r = document.querySelector('.pane iframe').getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!el.closest('#answers'); });
  check('answers view: the reading layer covers the frames', covered);

  await page.waitForTimeout(2200);
  await page.screenshot({ path: path.join(OUT, 'answers-writing-1440x900.png') });
  const done1 = await waitRound(page, 0);
  const r1 = await answers(page, 0);
  check('answers: all four finish', done1 && r1.every(a => a.state === 'finished'), JSON.stringify(r1.map(a => [a.id, a.state, a.note])));
  check('answers: every answer grew at least three times while written', r1.every(a => a.updates >= 3), JSON.stringify(r1.map(a => [a.id, a.updates])));
  check('answers: each finished answer shows a duration and a length', r1.every(a => /^\d+(\.\d)? s, \d+ words?$/.test(a.stats)), JSON.stringify(r1.map(a => a.stats)));
  const heads = await page.$$eval('#conversation .round:nth-child(1) .round-answers > .answer', as => as.map(a => ({ num: a.querySelector('.answer-num')?.textContent, foot: Math.round(a.querySelector('.answer-actions').getBoundingClientRect().height), order: [...a.querySelectorAll('.answer-actions button')].map(b => b.dataset.act).join() })));
  check('answers: the columns are numbered 1 to 4', heads.map(x => x.num).join() === '1,2,3,4', JSON.stringify(heads));
  check('answers: each column\'s actions are on one line (at most 34 px high), Read again last', heads.every(x => x.foot <= 34 && x.order === 'copy,quote,read,site,read-again'), JSON.stringify(heads));
  const md = await page.$eval('#conversation .round .answer[data-provider="chatgpt"] .answer-body', b => ({ pre: b.querySelectorAll('pre').length, ul: b.querySelectorAll('ul').length, ol: b.querySelectorAll('ol').length, table: b.querySelectorAll('table').length, code: b.querySelector('pre code')?.textContent || '' }));
  check('answers: the Markdown answer is typeset with pre, ul and table', md.pre === 1 && md.ul >= 1 && md.table === 1 && md.code.includes('items.reverse()'), JSON.stringify(md));
  const copies = {};
  for (const id of FOUR) copies[id] = await stubEval(page, id, () => window.__copies);
  check('answers: the copy button is clicked once per finished answer (none for Gemini, which has none)', copies.chatgpt === 1 && copies.claude === 1 && copies.grok === 1 && copies.gemini === 0, JSON.stringify(copies));
  check('answers: composer cleared after sending', (await page.inputValue('#prompt')) === '');
  await page.screenshot({ path: path.join(OUT, 'answers-4-1440x900.png') });

  // Reading has stopped: no more peek messages once finished.
  const peeks = async () => (await stubEval(page, 'chatgpt', () => window.__received.filter(t => t === 'multai:peek-reply').length));
  const p1 = await peeks(); await page.waitForTimeout(3000); const p2 = await peeks();
  check('answers: after finishing only the slow watch reads the page (no fast polling)', p2 - p1 <= 2, `${p1} -> ${p2}`);
  check('answers: a short round keeps its natural height (no column scrolling)', !(await page.$eval('#conversation .round', r => r.classList.contains('is-tall'))));

  // Round 2: markup in a reply must stay text.
  const before = r1.map(a => a.text);
  await sendPrompt(page, 'Show the markup test, please.');
  const done2 = await waitRound(page, 1);
  const r2 = await answers(page, 1);
  check('answers: a second prompt adds a second round', done2 && (await page.$$('#conversation .round')).length === 2);
  check('answers: the first round is unchanged', JSON.stringify((await answers(page, 0)).map(a => a.text)) === JSON.stringify(before));
  check('answers: each new answer is the new reply, not the old one', r2.every((a, i) => a.state === 'finished' && a.text !== before[i] && /markup test/i.test(a.text)), JSON.stringify(r2.map(a => [a.id, a.text.slice(0, 60)])));
  const xss = await page.evaluate(() => ({
    imgs: document.querySelectorAll('#conversation img, #conversation script').length,
    flag: window.__xss,
    text: document.querySelector('#conversation .round:nth-child(2) .answer[data-provider="claude"] .answer-body').textContent
  }));
  check('answers: provider markup is shown as text, never parsed', xss.imgs === 0 && xss.flag === undefined && xss.text.includes('<img src=x onerror=') && xss.text.includes('<script>'), JSON.stringify(xss));

  // Per-answer actions
  await page.click('#conversation .round:nth-child(1) .answer[data-provider="claude"] [data-act="copy"]');
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check('answer actions: Copy puts the answer (Markdown) on the clipboard', clip.includes('reversed_items = items[::-1]') && clip.includes('```'), clip.slice(0, 120));
  await page.click('#conversation .round:nth-child(1) .answer[data-provider="grok"] [data-act="quote"]');
  check('answer actions: Quote puts the answer into the composer', /^Grok said:\n> Short answer:/.test(await page.inputValue('#prompt')), await page.inputValue('#prompt'));
  await page.fill('#prompt', '');
  await page.click('#conversation .round:nth-child(1) .answer[data-provider="gemini"] [data-act="read"]');
  const reading = await page.evaluate(() => { const r = document.querySelector('#conversation .round'); const a = r.querySelector('.answer.is-reading'); return { id: r.dataset.reading, w: a.getBoundingClientRect().width, shown: [...r.querySelectorAll('.round-answers > .answer')].filter(x => getComputedStyle(x).display !== 'none').length }; });
  check('answer actions: Read alone shows one answer at reading width', reading.id === 'gemini' && reading.shown === 1 && reading.w > 500, JSON.stringify(reading));
  await page.screenshot({ path: path.join(OUT, 'answers-read-alone-1440x900.png') });
  await page.click('#conversation .round:nth-child(1) [data-act="reading-close"]');
  check('answer actions: Back to all answers restores the columns', !(await page.getAttribute('#conversation .round', 'data-reading')));
  const dl = page.waitForEvent('download');
  await page.click('#conversation .round:nth-child(1) [data-act="export-round"]');
  const file = await (await dl).path();
  const exported = fs.readFileSync(file, 'utf8');
  check('round actions: Export writes the prompt and every answer as Markdown', exported.includes(`## Prompt\n\n${Q1}`) && ['ChatGPT', 'Claude', 'Gemini', 'Grok'].every(n => exported.includes(`## ${n}\n`)) && exported.includes('```python'), exported.slice(0, 200));
  await page.click('#conversation .round:nth-child(1) [data-act="copy-round"]');
  check('round actions: Copy as Markdown copies the round', (await page.evaluate(() => navigator.clipboard.readText())).startsWith(`# ${Q1}`));

  // Round 3: a long prompt is cut to three lines with "Show all".
  const LONGQ = 'Here is the plan for the release notes of our small tool. '.repeat(12).trim() + '\nWhat would you change?';
  await sendPrompt(page, LONGQ);
  await page.waitForSelector('#conversation .round:nth-child(3)');
  await page.waitForTimeout(300);
  const lp = await page.$eval('#conversation .round:nth-child(3)', r => { const t = r.querySelector('.round-prompt'); const m = r.querySelector('.round-more'); return { ch: t.clientHeight, sh: t.scrollHeight, more: !m.hidden && m.offsetParent !== null, label: m.textContent }; });
  check('round head: a long prompt is cut to three lines with "Show all"', LONGQ.length > 650 && lp.ch <= 3 * 20 * 1.3 + 2 && lp.sh > lp.ch && lp.more && lp.label === 'Show all', JSON.stringify(lp));
  await page.screenshot({ path: path.join(OUT, 'round-long-prompt-1440x900.png') });
  await page.click('#conversation .round:nth-child(3) .round-more');
  const lp2 = await page.$eval('#conversation .round:nth-child(3)', r => { const t = r.querySelector('.round-prompt'); return { ch: t.clientHeight, sh: t.scrollHeight, label: r.querySelector('.round-more').textContent }; });
  check('round head: "Show all" shows the whole prompt and becomes "Show less"', lp2.sh === lp2.ch && lp2.ch > lp.ch && lp2.label === 'Show less', JSON.stringify(lp2));
  await waitRound(page, 2);

  // Round 4: a quote is folded under a short headline.
  await page.click('#conversation .round:nth-child(1) .answer[data-provider="grok"] [data-act="quote"]');
  await page.keyboard.type('Which one is fastest?');
  await page.press('#prompt', `${mod}+Enter`);
  await page.waitForSelector('#conversation .round:nth-child(4)');
  await page.waitForTimeout(300);
  const qr = await page.$eval('#conversation .round:nth-child(4)', r => ({ title: r.querySelector('.round-prompt').textContent, quotes: [...r.querySelectorAll('details.round-quote')].map(d => ({ summary: d.querySelector('summary').textContent, open: d.open })) }));
  const sentQ = await stubEval(page, 'claude', () => window.__sent[window.__sent.length - 1]);
  check('round head: a quoted round shows the question as its headline and the quote folded', qr.title === 'Which one is fastest?' && qr.quotes.length === 1 && qr.quotes[0].summary === 'Quoted from Grok' && !qr.quotes[0].open, JSON.stringify(qr));
  check('round head: the sent prompt still starts with the quote', /^Grok said:\n> Short answer/.test(sentQ), sentQ.slice(0, 80));
  await page.evaluate(() => document.querySelector('#conversation .round:nth-child(4)').scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: path.join(OUT, 'round-quote-1440x900.png') });
  await waitRound(page, 3);
  check('answers: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
}

if (historyPage && (run('judge') || run('history'))) {
  const { page, problems } = historyPage;
  // Judge inside round 1: tick two answers, choose Gemini, edit, send.
  await page.click('#conversation .round:nth-child(1) [data-act="judge"]');
  const editor = '#conversation .round:nth-child(1) .judge-editor';
  check('judge: the editor opens inside the round with every answer ticked', await page.isVisible(editor) && (await page.$$eval(`${editor} .judge-check input`, cs => cs.filter(c => c.checked).length)) === 4);
  await page.uncheck(`${editor} input[value="claude"]`);
  await page.uncheck(`${editor} input[value="gemini"]`);
  const byColumn = await page.inputValue(`${editor} .judge-prompt`);
  check('judge: answers keep their column numbers in the judge prompt', byColumn.includes('Answer 1 (ChatGPT)') && byColumn.includes('Answer 4 (Grok)') && !byColumn.includes('Answer 2'), byColumn.slice(0, 400));
  check('judge: each tick box shows the column number', (await page.$$eval(`${editor} .judge-pick .judge-check`, ls => ls.map(l => l.textContent.trim()).join())) === '1 ChatGPT,2 Claude,3 Gemini,4 Grok');
  await page.check(`${editor} .judge-anon input`);
  const anon = await page.inputValue(`${editor} .judge-prompt`);
  check('judge: "Hide model names" composes "Answer 1:" without names', anon.includes('Answer 1:\n') && anon.includes('Answer 4:\n') && !anon.includes('ChatGPT') && !anon.includes('Grok'), anon.slice(0, 400));
  await page.uncheck(`${editor} .judge-anon input`);
  await page.check(`${editor} input[value="claude"]`);
  await page.uncheck(`${editor} input[value="grok"]`);
  const composed = await page.inputValue(`${editor} .judge-prompt`);
  check('judge: the prompt is composed from the ticked answers', composed.includes('Answer 1 (ChatGPT)') && composed.includes('Answer 2 (Claude)') && !composed.includes('(Grok)') && composed.includes(Q1), composed.slice(0, 300));
  await page.selectOption(`${editor} select`, 'grok');
  await page.fill(`${editor} .judge-prompt`, composed + '\n\nKeep the verdict short.');
  await page.click(`${editor} .btn-primary`);
  await page.waitForSelector('#conversation .round:nth-child(1) .verdict', { timeout: 3000 });
  check('judge: a "Verdict by Grok" block appears in the round', (await page.textContent('#conversation .round:nth-child(1) .verdict .answer-name')) === 'Verdict by Grok');
  await page.waitForTimeout(2500);
  const mid = await page.$eval('#conversation .round:nth-child(1) .verdict', v => ({ state: v.dataset.state, updates: Number(v.dataset.updates) }));
  check('judge: the verdict is read live while written', mid.state === 'writing' && mid.updates >= 1, JSON.stringify(mid));
  await page.waitForFunction(() => document.querySelector('#conversation .round .verdict')?.dataset.state === 'finished', null, { timeout: 20000 }).catch(() => {});
  const v = await page.$eval('#conversation .round:nth-child(1) .verdict', v => ({ state: v.dataset.state, updates: Number(v.dataset.updates), text: v.querySelector('.answer-body').innerText, li: v.querySelectorAll('li').length }));
  check('judge: the verdict finishes, typeset, after growing several times', v.state === 'finished' && v.updates >= 3 && v.text.includes('Sample verdict') && v.li === 2, JSON.stringify(v));
  const sentToJudge = await stubEval(page, 'grok', () => window.__sent[window.__sent.length - 1]);
  check('judge: the edited prompt was sent from the cockpit to the judge only', sentToJudge.endsWith('Keep the verdict short.') && (await stubEval(page, 'claude', () => window.__sent.length)) === 4, sentToJudge.slice(-80));
  const vInfo = await page.$eval('#conversation .round:nth-child(1) .verdict', v => ({ judged: v.querySelector('.verdict-judged')?.textContent, w: v.getBoundingClientRect().width }));
  check('judge: the verdict says which columns it judged and is at most 880 px wide', vInfo.judged === 'Judged: 1 ChatGPT, 2 Claude' && vInfo.w <= 880, JSON.stringify(vInfo));
  await page.evaluate(() => document.querySelector('#conversation .round:nth-child(1) .verdict').scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: path.join(OUT, 'judge-verdict-1440x900.png'), fullPage: false });
  check('judge: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
}

if (historyPage && run('history')) {
  const { page, problems, ctx } = historyPage;
  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#chips .chip');
  check('history: after reload the Answers view starts empty and lists recent questions', await page.isVisible('#empty') && (await page.$$('#empty-recent-list li')).length === 3);
  await page.click('#history-btn');
  await page.waitForSelector('#history-list .history-item');
  const items = await page.$$eval('#history-list .history-item', li => li.map(x => x.querySelector('.history-prompt').textContent));
  check('history: all four rounds are listed, newest first', items.length === 4 && items[3] === Q1, JSON.stringify(items));
  check('history: a quoted round is listed by its question, not by the quote', items[0] === 'Which one is fastest?', JSON.stringify(items));
  await page.screenshot({ path: path.join(OUT, 'history-panel-1440x900.png') });
  await page.click(`#history-list .history-item:nth-child(4) .history-open`);
  const past = await page.evaluate(() => { const r = document.querySelector('#answers .past-round'); return r && { answers: r.querySelectorAll('.round-answers > .answer').length, pre: r.querySelectorAll('pre').length, table: r.querySelectorAll('table').length, verdict: r.querySelector('.verdict .answer-name')?.textContent, judged: r.querySelector('.verdict-judged')?.textContent, bar: !document.getElementById('past-bar').hidden }; });
  check('history: a past round opens in the Answers layout, with its verdict and its "Judged" line', past && past.answers === 4 && past.pre >= 1 && past.table === 1 && past.verdict === 'Verdict by Grok' && past.judged === 'Judged: 1 ChatGPT, 2 Claude' && past.bar, JSON.stringify(past));
  await page.screenshot({ path: path.join(OUT, 'history-past-round-1440x900.png') });
  await page.click('#past-back');
  await page.click('#history-btn');
  await page.fill('#history-search', 'iterator');
  await page.waitForTimeout(100);
  const found = await page.$$eval('#history-list .history-prompt', l => l.map(x => x.textContent));
  check('history: search finds a round by a word in an answer', found.length === 1 && found[0] === Q1, JSON.stringify(found));
  await page.click('#history-list .history-delete');
  await page.waitForTimeout(200);
  const after = (await getStorage(page))['multai.history'] || [];
  check('history: Delete removes the round', after.length === 3 && after[0].prompt !== Q1 && (await page.$$('#history-list .history-item')).length === 0, JSON.stringify(after.map(r => r.prompt)));
  await page.fill('#history-search', '');
  await page.keyboard.press('Escape');
  check('history: Escape closes the panel', await page.isHidden('#history-panel'));

  // Temporary chat rounds are never stored.
  await page.click('[data-action="new-temporary-chat"]');
  check('temporary: the top bar says questions are not saved', await page.isVisible('#temp-flag'));
  const urls = {};
  await page.waitForTimeout(800);
  for (const id of FOUR) urls[id] = frameFor(page, id)?.url() || '';
  check('temporary: sites navigated to their temporary URLs', urls.chatgpt.includes('temporary-chat=true') && urls.claude.includes('incognito') && urls.gemini.endsWith('#temporary-chat') && urls.grok.endsWith('#private'), JSON.stringify(urls));
  check('temporary: sites ready again', await waitReady(page, FOUR, 15000));
  await page.waitForTimeout(800);
  await sendPrompt(page, 'A temporary question');
  check('temporary: the round finishes', await waitRound(page, 0));
  await page.waitForTimeout(300);
  const hist = (await getStorage(page))['multai.history'] || [];
  check('temporary: the round is not stored', hist.length === 3 && !hist.some(r => r.prompt === 'A temporary question'), JSON.stringify(hist.map(r => r.prompt)));
  check('temporary: the round says it is not saved', /temporary, not saved/.test(await page.textContent('#conversation .round .round-meta')));

  // Clear history from the settings page; the open cockpit follows.
  const opts = await ctx.newPage();
  await opts.goto(`${BASE}/src/options/options.html`, { waitUntil: 'domcontentloaded' });
  await opts.waitForSelector('#history-count');
  check('settings: the history section counts the kept rounds', /3 past questions/.test(await opts.textContent('#history-count')), await opts.textContent('#history-count'));
  opts.once('dialog', d => d.accept());
  await opts.click('#clear-history');
  await opts.waitForTimeout(300);
  check('settings: Clear history empties the stored list', !((await getStorage(opts))['multai.history']?.length));
  await page.click('#history-btn');
  await page.waitForTimeout(300);
  check('history: the open cockpit shows an empty list after Clear history', (await page.$$('#history-list .history-item')).length === 0 && /No past questions/.test(await page.textContent('#history-foot')));
  await page.keyboard.press('Escape');

  // Keep history off: nothing is stored.
  await opts.click('#keep-history');
  await opts.waitForTimeout(200);
  await page.click('[data-action="new-conversation"]');
  await page.waitForTimeout(1500);
  await waitReady(page, FOUR, 15000);
  await sendPrompt(page, 'Not kept because history is off');
  await waitRound(page, 0);
  await page.waitForTimeout(300);
  check('settings: with "Keep history" off, finished rounds are not stored', !((await getStorage(page))['multai.history'] || []).length);
  await opts.click('#keep-history');
  await opts.close();

  // Bound: 300 rounds added by script.
  const bound = await page.evaluate(async () => {
    const h = await import('/src/cockpit/history.js');
    const filler = 'lorem ipsum dolor sit amet '.repeat(200);
    for (let i = 0; i < 300; i++) {
      await h.saveRound({ id: 'bulk' + i, at: Date.now() + i, prompt: 'Bulk question ' + i, answers: ['chatgpt', 'claude', 'gemini', 'grok'].map(id => ({ id, label: id, state: 'finished', text: filler + i, ms: 1000 })), verdicts: [] });
    }
    const list = await h.loadHistory();
    return { n: list.length, bytes: JSON.stringify(list).length, max: h.MAX_BYTES, maxRounds: h.MAX_ROUNDS, newest: list[0].prompt };
  });
  check('history: after 300 scripted rounds storage stays within the bound', bound.n <= bound.maxRounds && bound.bytes <= bound.max && bound.newest === 'Bulk question 299', JSON.stringify(bound));
  check('history: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
  historyPage = null;
}
if (historyPage) { await historyPage.ctx.close(); historyPage = null; }

if (run('failsafe')) {
  const scenarios = { meta: 'noanswer', qwen: 'loggedout', deepseek: 'silent' };
  const crew = [...FOUR, 'meta', 'qwen', 'deepseek'];
  const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew, view: 'answers' } }, scenarios });
  await waitReady(page, [...FOUR, 'meta', 'qwen']);
  await page.waitForFunction(() => document.querySelector('#chips .chip[data-provider="qwen"]').dataset.key === 'signin', null, { timeout: 8000 }).catch(() => {});
  check('fail-safe: the signed-out site shows "sign in" on its chip', (await page.textContent('#chips .chip[data-provider="qwen"] .chip-state')) === 'sign in');
  await sendPrompt(page, Q1);
  await page.waitForSelector('#conversation .round');
  const early = await answers(page, 0);
  const q = early.find(a => a.id === 'qwen');
  check('fail-safe: the signed-out answer shows the sign-in state at once', q.state === 'signin' && /not signed in/.test(q.note), JSON.stringify(q));
  const d = early.find(a => a.id === 'deepseek');
  check('fail-safe: a site that has not loaded shows the failed state, not a broken round', d.state === 'failed' && /has not loaded/.test(d.note), JSON.stringify(d));
  const gaps = await page.$$eval('#conversation .round-answers > .answer', as => as.filter(a => ['qwen', 'deepseek'].includes(a.dataset.provider)).map(a => Math.round(a.querySelector('.answer-note').getBoundingClientRect().top - a.querySelector('.answer-head').getBoundingClientRect().bottom)));
  check('fail-safe: the notice of a column without text sits directly under its head', gaps.length === 2 && gaps.every(g => g >= 0 && g <= 24), JSON.stringify(gaps));
  check('fail-safe: the signed-out column offers "Send again"', await page.isVisible('#conversation .answer[data-provider="qwen"] [data-act="resend"]') && /then use Send again/.test(q.note), q.note);
  await page.waitForFunction((ids) => ids.every(id => document.querySelector(`#conversation .answer[data-provider="${id}"]`)?.dataset.state === 'finished'), FOUR, { timeout: 15000 }).catch(() => {});
  const mid = await answers(page, 0);
  check('fail-safe: the other answers complete', FOUR.every(id => mid.find(a => a.id === id).state === 'finished'), JSON.stringify(mid.map(a => [a.id, a.state])));
  await page.screenshot({ path: path.join(OUT, 'answers-7-1440x900.png') });
  await page.evaluate(() => { const c = document.querySelector('#conversation .round-answers'); c.scrollLeft = c.scrollWidth; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, 'failsafe-1440x900.png') });
  await page.evaluate(() => { document.querySelector('#conversation .round-answers').scrollLeft = 0; });
  const done = await waitRound(page, 0, 40000);
  const m = (await answers(page, 0)).find(a => a.id === 'meta');
  check('fail-safe: the site that never answers shows "failed" with a plain reason after the stated limit', done && m.state === 'failed' && /No answer appeared within 30 seconds/.test(m.note), JSON.stringify(m));
  check('fail-safe: the fallback offers "Open the site"', await page.isVisible('#conversation .answer[data-provider="meta"] .answer-note .btn-ghost'));
  await page.click('#conversation .answer[data-provider="meta"] .answer-note .btn-ghost');
  const site = await page.evaluate(() => ({ view: document.body.dataset.view, mode: document.getElementById('grid').dataset.mode, top: document.querySelector('.pane.is-top')?.dataset.provider }));
  check('fail-safe: "Open the site" switches to Sites showing that site alone', site.view === 'sites' && site.mode === 'focus' && site.top === 'meta', JSON.stringify(site));
  // The silent frame: fallback with Retry and Open in new tab.
  await page.click('#show-all');
  const fb = page.locator('.pane[data-provider="deepseek"] .pane-fallback');
  check('errors: the silent frame shows the fallback', await fb.isVisible());
  await fb.locator('[data-pane-action="open-tab"]').click();
  await page.waitForTimeout(200);
  check('errors: fallback "Open in new tab" asks the worker to open the site', (await page.evaluate(() => window.__mock.messages.some(m => m.type === 'multai:open-in-tab' && m.url.startsWith('https://chat.deepseek.com')))));
  ctx.__scenarios.deepseek = 'ok';
  await fb.locator('[data-pane-action="retry"]').click();
  check('errors: Retry recovers a site once it answers', await waitReady(page, ['deepseek']));
  // Send again: sign Qwen in (stub scenario), reload its pane, resend to it only.
  ctx.__scenarios.qwen = 'ok';
  await page.click('.pane[data-provider="qwen"] [data-pane-action="reload"]');
  await page.waitForFunction(() => document.querySelector('#chips .chip[data-provider="qwen"]').dataset.key === 'ready', null, { timeout: 15000 }).catch(() => {});
  await page.click('[data-view-btn="answers"]');
  const textsBefore = (await answers(page, 0)).filter(a => a.id !== 'qwen').map(a => a.text);
  await page.evaluate(() => { const c = document.querySelector('#conversation .round-answers'); c.scrollLeft = c.scrollWidth; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, 'failsafe-send-again-1440x900.png') });
  await page.click('#conversation .answer[data-provider="qwen"] [data-act="resend"]');
  await page.waitForFunction(() => document.querySelector('#conversation .answer[data-provider="qwen"]')?.dataset.state === 'finished', null, { timeout: 20000 }).catch(() => {});
  const afterResend = await answers(page, 0);
  const qa = afterResend.find(a => a.id === 'qwen');
  const sentCounts = {};
  for (const id of FOUR) sentCounts[id] = await stubEval(page, id, () => window.__sent.length);
  check('send again: the column reaches "finished" with the site\'s answer', qa.state === 'finished' && qa.text.includes('Use items[::-1] for a reversed copy.') && !qa.note, JSON.stringify(qa));
  check('send again: other columns and other sites are untouched, still one round', JSON.stringify(afterResend.filter(a => a.id !== 'qwen').map(a => a.text)) === JSON.stringify(textsBefore) && FOUR.every(id => sentCounts[id] === 1) && (await page.$$('#conversation .round')).length === 1, JSON.stringify({ sentCounts, after: afterResend.map(a => a.text.slice(0, 30)) }));
  await sendPrompt(page, 'A second question');
  await page.waitForSelector('#conversation .round:nth-child(2)');
  await page.waitForTimeout(300);
  check('send again: after a second question the first round offers no "Send again"', (await page.$$('#conversation .round:nth-child(1) [data-act="resend"]:visible')).length === 0);
  check('fail-safe: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('errors')) {
  const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew: ['chatgpt', 'grok'], view: 'sites' } }, scenarios: { grok: 'blocked', chatgpt: 'oldruntime' } });
  await page.waitForTimeout(21000);
  check('errors: a header-blocked frame shows "no response" on its chip and the fallback', (await page.textContent('#chips .chip[data-provider="grok"] .chip-state')) === 'no response' && await page.isVisible('.pane[data-provider="grok"] .pane-fallback'));
  // Old content script without the peek message: the round must say so.
  await page.evaluate(() => document.querySelector('[data-view-btn="answers"]').click());
  await sendPrompt(page, Q1);
  await page.waitForTimeout(3000);
  const a = (await answers(page, 0)).find(x => x.id === 'chatgpt');
  check('fail-safe: a page that cannot be read says so and the prompt is still sent', a.state === 'unreadable' && /cannot read/.test(a.note) && (await stubEval(page, 'chatgpt', () => window.__sent.length)) === 1, JSON.stringify(a));
  check('errors: no unexpected console problems', visibleProblems(problems).filter(p => !/X-Frame-Options|ERR_BLOCKED_BY_RESPONSE|grok\.com/.test(p)).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('sites')) {
  const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew: FOUR, view: 'sites' } } });
  check('sites: four panes ready', await waitReady(page, FOUR));
  for (const id of FOUR) await stubEval(page, id, () => { document.__multaiTestId = 'kept'; });
  for (let i = 0; i < 10; i++) {
    await page.click(`[data-view-btn="${i % 2 ? 'sites' : 'answers'}"]`);
    await page.waitForTimeout(60);
  }
  const kept = [];
  for (const id of FOUR) kept.push(await stubEval(page, id, () => document.__multaiTestId));
  check('sites: ten view switches keep every frame document', kept.every(k => k === 'kept'), JSON.stringify(kept));
  check('sites: back in the Sites view after an even number of switches', (await page.getAttribute('body', 'data-view')) === 'sites');
  const tiles = await page.$$eval('.pane:not(.is-hidden)', ps => ps.map(p => p.getBoundingClientRect()).map(r => [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]));
  check('sites: tiles 3 per row by default, no overlap', tiles.length === 4 && tiles[0][1] === tiles[2][1] && tiles[3][1] > tiles[0][1] + tiles[0][3] - 1, JSON.stringify(tiles));
  const stageInfo = await page.evaluate(() => { const s = document.getElementById('sites'); return { client: s.clientHeight, scroll: s.scrollHeight }; });
  check('sites: with two rows each tile is at least 560 px tall and the stage scrolls', tiles.every(t => t[3] >= 555) && stageInfo.scroll > stageInfo.client, JSON.stringify({ tiles, stageInfo }));
  await page.screenshot({ path: path.join(OUT, 'sites-4-1440x900.png') });
  await page.click('[data-per-row="4"]');
  const oneRow = await page.$$eval('.pane:not(.is-hidden)', ps => ps.map(p => Math.round(p.getBoundingClientRect().height)));
  const fullH = await page.evaluate(() => document.getElementById('sites').clientHeight - document.getElementById('sites-bar').offsetHeight - 16);
  check('sites: tiles that fit in one row take the full stage height', oneRow.every(hh => Math.abs(hh - fullH) <= 2), JSON.stringify({ oneRow, fullH }));
  await page.click('[data-per-row="2"]');
  check('sites: 2 per row', (await page.$eval('#grid', g => getComputedStyle(g).gridTemplateColumns.split(' ').length)) === 2);
  await page.click('[data-layout="tabs"]');
  check('sites: Tabs shows a tab bar and one site on top', (await page.$$('#tab-bar .tab')).length === 4 && (await page.$eval('.pane.is-top', p => p.dataset.provider)) === 'chatgpt' && await page.isHidden('#per-row'));
  await page.click('#tab-bar .tab:nth-child(3)');
  check('sites: clicking a tab brings that site to the top', (await page.$eval('.pane.is-top', p => p.dataset.provider)) === 'gemini');
  await page.keyboard.press('Alt+Digit1');
  check('keys: Alt+1 in Tabs switches to the first tab', (await page.$eval('.pane.is-top', p => p.dataset.provider)) === 'chatgpt');
  await page.click('[data-layout="grid"]');
  await page.click('.pane[data-provider="claude"] [data-pane-action="focus"]');
  check('sites: Focus shows one site alone', (await page.$eval('#grid', g => g.dataset.mode)) === 'focus' && (await page.$eval('.pane.is-top', p => p.dataset.provider)) === 'claude' && (await page.textContent('.pane[data-provider="claude"] [data-pane-action="focus"]')) === 'Show all');
  await page.click('.pane[data-provider="claude"] [data-pane-action="focus"]');
  check('sites: Show all returns to tiles', (await page.$eval('#grid', g => g.dataset.mode)) === 'grid');
  await page.keyboard.press('Alt+Digit2');
  check('keys: Alt+2 in Sites shows the second site alone', (await page.$eval('.pane.is-top', p => p.dataset.provider)) === 'claude');
  await page.click('#show-all');
  // Quote from a site's selection.
  await stubEval(page, 'gemini', () => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.stub-label')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.click('.pane[data-provider="gemini"] [data-pane-action="quote"]');
  check('sites: Quote takes the selection from the site', /^Gemini said:\n> gemini test stub/.test(await page.inputValue('#prompt')), await page.inputValue('#prompt'));
  await page.fill('#prompt', '');
  await page.click('.pane[data-provider="grok"] [data-pane-action="open-site"]');
  await page.waitForTimeout(200);
  check('sites: Open in tab asks the worker to open the site', await page.evaluate(() => window.__mock.messages.some(m => m.type === 'multai:open-in-tab' && m.url.startsWith('https://grok.com'))));
  // Chips: turning a model off keeps its frame; on again does not reload.
  await page.click('#chips .chip[data-provider="claude"]');
  check('chips: turning a model off hides its site', await page.isHidden('.pane[data-provider="claude"]') && (await getStorage(page))['multai.state'].crew.join() === 'chatgpt,gemini,grok');
  await page.click('#chips .chip[data-provider="claude"]');
  check('chips: turning it on again keeps the same document', (await stubEval(page, 'claude', () => document.__multaiTestId)) === 'kept');
  // New chat for all.
  await page.click('[data-action="new-conversation"]');
  await page.waitForTimeout(1500);
  const nc = [];
  for (const id of FOUR) nc.push(await stubEval(page, id, () => location.pathname + (document.__multaiTestId || '')));
  check('sites: New chat starts a new conversation on every site', nc.every(p => !p.endsWith('kept')), JSON.stringify(nc));
  check('sites: settings button opens the options page', await page.click('[data-action="open-settings"]').then(() => page.evaluate(() => window.__mock.optionsOpened)) === 1);
  // Persistence of the Sites layout.
  await page.click('[data-layout="tabs"]');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#chips .chip');
  check('sites: layout and view survive a reload', (await page.getAttribute('body', 'data-view')) === 'sites' && (await page.$eval('#grid', g => g.dataset.mode)) === 'tabs' && (await page.getAttribute('[data-layout="tabs"]', 'aria-pressed')) === 'true');
  check('sites: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('focus')) {
  const CE = ['chatgpt', 'claude', 'gemini'];   // stubs with a contenteditable composer, which the runtime focuses
  const { page, problems, ctx } = await openCockpit(browser, { storage: answersState });
  await waitReady(page, FOUR);
  await page.waitForTimeout(500);
  const cover = await page.evaluate(() => ({ inert: document.getElementById('sites').inert || [...document.querySelectorAll('#sites iframe')].some(f => f.closest('[inert]')), tab: [...document.querySelectorAll('#sites iframe')].every(f => f.getAttribute('tabindex') === '-1'), hidden: document.getElementById('sites').getAttribute('aria-hidden') }));
  check('focus: covered frames are not inert, are out of the tab order and hidden from assistive tech', !cover.inert && cover.tab && cover.hidden === 'true', JSON.stringify(cover));
  await sendPrompt(page, Q1);
  await page.waitForTimeout(1000);
  const typedA = {};
  for (const id of CE) typedA[id] = await stubEval(page, id, () => window.__typing[window.__typing.length - 1]);
  check('focus: from Answers, each site editor had focus while the prompt was typed', CE.every(id => typedA[id]?.active && typedA[id]?.hasFocus), JSON.stringify(typedA));
  check('focus: one second after sending from Answers the composer has focus', (await page.evaluate(() => document.activeElement.id)) === 'prompt' && await page.evaluate(() => document.hasFocus()));
  await page.keyboard.type('next question');
  check('focus: keys typed after sending land in the composer', (await page.inputValue('#prompt')) === 'next question');
  await page.fill('#prompt', '');
  await waitRound(page, 0);
  // A covered site that focuses its own input gets focus taken back.
  await page.focus('#history-btn');
  await stubEval(page, 'claude', () => document.querySelector('[contenteditable="true"]').focus());
  await page.waitForTimeout(300);
  check('focus: a covered site that takes focus gives it back to the cockpit', (await page.evaluate(() => document.activeElement.id)) === 'history-btn' && !(await stubEval(page, 'claude', () => document.hasFocus())));
  // Tab from the composer never enters a covered frame.
  await page.focus('#prompt');
  const seen = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(i % 2 ? 'Tab' : 'Tab');
    const tag = await page.evaluate(() => document.activeElement.tagName + (document.hasFocus() ? '' : ':out'));
    const inFrame = [];
    for (const id of FOUR) if (await stubEval(page, id, () => document.hasFocus())) inFrame.push(id);
    seen.push(tag + (inFrame.length ? `>${inFrame.join(',')}` : ''));
  }
  check('focus: Tab from the composer never moves focus into a covered frame', seen.every(t => !t.startsWith('IFRAME') && !t.includes('>')), seen.join(' '));
  // From the Sites view the editors also get focus while typing.
  await page.click('[data-view-btn="sites"]');
  await page.fill('#prompt', 'Show the markup test, please.');
  await page.click('#send');
  await page.waitForTimeout(1000);
  const typedS = {};
  for (const id of CE) typedS[id] = await stubEval(page, id, () => window.__typing[window.__typing.length - 1]);
  check('focus: from Sites, each site editor had focus while the prompt was typed', CE.every(id => typedS[id]?.active && typedS[id]?.hasFocus) && CE.every(id => typedS[id] !== typedA[id]), JSON.stringify(typedS));
  check('focus: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('reading')) {
  // chatgpt: no stop button, pauses 5 s mid-answer; claude: writes on 6 s
  // after it looked finished; gemini: starts after 35 s; grok: normal.
  const scenarios = { chatgpt: 'nostop', claude: 'resume', gemini: 'late' };
  const { page, problems, ctx } = await openCockpit(browser, { storage: answersState, scenarios });
  await waitReady(page, FOUR);
  await page.waitForTimeout(500);
  await sendPrompt(page, Q1);
  const t0 = Date.now();
  const history = { chatgpt: [], claude: [], gemini: [], grok: [] };
  const stateOf = () => page.$$eval('#conversation .round .round-answers > .answer', as => Object.fromEntries(as.map(a => [a.dataset.provider, a.dataset.state])));
  while (Date.now() - t0 < 52000) {
    const st = await stateOf();
    for (const id of FOUR) if (history[id][history[id].length - 1] !== st[id]) history[id].push(st[id]);
    if (Date.now() - t0 > 4800 && Date.now() - t0 < 6500) {
      const c = st.chatgpt;
      if (!history.chatgptMid) history.chatgptMid = c;
    }
    await page.waitForTimeout(250);
  }
  const final = await answers(page, 0);
  const get = id => final.find(a => a.id === id);
  check('reading: a site without a stop button that pauses 5 s is not finished early', history.chatgptMid === 'writing' && !history.chatgpt.slice(0, history.chatgpt.indexOf('finished')).includes('finished') && history.chatgpt.filter(x => x === 'finished').length === 1 && get('chatgpt').text.includes('Use slicing when you need a copy.'), JSON.stringify({ h: history.chatgpt, mid: history.chatgptMid, end: get('chatgpt').text.slice(-60) }));
  check('reading: a site that writes on after looking finished is reopened and ends with the full text', history.claude.join(',').includes('finished,writing') && get('claude').state === 'finished' && get('claude').text.includes('do not assign its result') && get('claude').text.includes('Use slicing'), JSON.stringify({ h: history.claude, text: get('claude').text }));
  check('reading: a reply that appears after 35 s ends "finished"', history.gemini.includes('failed') && get('gemini').state === 'finished' && get('gemini').text.includes('reversed(items)'), JSON.stringify({ h: history.gemini, note: get('gemini').note }));
  const saved = ((await getStorage(page))['multai.history'] || [])[0];
  check('reading: the stored round has the reopened and late answers in full', saved && saved.answers.find(a => a.id === 'claude').text.includes('do not assign its result') && saved.answers.find(a => a.id === 'gemini').state === 'finished', JSON.stringify(saved?.answers.map(a => [a.id, a.state])));
  const peeks = () => stubEval(page, 'grok', () => window.__received.filter(t => t === 'multai:peek-reply').length);
  const q1 = await peeks(); await page.waitForTimeout(2500); const q2 = await peeks();
  check('reading: after the slow watch ends nothing polls the site', q1 === q2, `${q1} -> ${q2}`);
  // Read again repairs a column the test has cut.
  const grokBody = '#conversation .answer[data-provider="grok"] .answer-body';
  await page.$eval(grokBody, b => { b.textContent = 'cut'; });
  const copiesBefore = await stubEval(page, 'grok', () => window.__copies);
  await page.click('#conversation .answer[data-provider="grok"] [data-act="read-again"]');
  await page.waitForTimeout(800);
  const repaired = await page.$eval(grokBody, b => b.textContent);
  check('reading: Read again reads the site now and repairs the column (one copy click)', repaired.includes('Short answer') && repaired.includes('items.reverse()') && (await stubEval(page, 'grok', () => window.__copies)) === copiesBefore + 1, repaired.slice(0, 80));
  check('reading: every answer has a Read again action', (await page.$$('#conversation .answer [data-act="read-again"]')).length === 4);
  check('reading: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('long')) {
  const { page, problems, ctx } = await openCockpit(browser, { storage: answersState, scenarios: { chatgpt: 'long', claude: 'long' } });
  await waitReady(page, FOUR);
  await page.waitForTimeout(500);
  await sendPrompt(page, Q1);
  await page.waitForTimeout(4200);
  const still = await page.$eval('#conversation .answer[data-provider="chatgpt"]', a => ({ state: a.dataset.state, top: a.scrollTop, tall: a.closest('.round').classList.contains('is-tall'), more: a.classList.contains('has-more'), stats: a.querySelector('.answer-stats').textContent }));
  check('long: while written, a long column stays at its start and shows the word count', still.state === 'writing' && still.tall && still.top === 0 && still.more && /^\d[\d,]* words$/.test(still.stats), JSON.stringify(still));
  await waitRound(page, 0, 40000);
  const tops = await page.$$eval('#conversation .round-answers > .answer', as => as.map(a => a.scrollTop));
  check('long: after the round finishes no column has scrolled by itself', tops.every(t => t === 0), JSON.stringify(tops));
  await page.evaluate(() => document.querySelector('#conversation .round').scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(200);
  const fits = await page.evaluate(() => {
    const st = document.getElementById('answers').getBoundingClientRect();
    const composerTop = document.getElementById('composer').getBoundingClientRect().top;
    const r = document.querySelector('#conversation .round');
    return {
      composerTop,
      foots: [...r.querySelectorAll('.round-answers .answer-actions')].map(f => Math.round(f.getBoundingClientRect().bottom)),
      judge: Math.round(r.querySelector('[data-act="judge"]').getBoundingClientRect().bottom),
      heads: [...r.querySelectorAll('.answer-head')].map(h => { const b = h.getBoundingClientRect(); return b.top >= st.top - 1 && b.bottom <= st.bottom + 1; })
    };
  });
  check('long: with the round at the top, every column footer and the judge button are above the composer and every head is inside the stage', fits.foots.length === 4 && fits.foots.every(b => b <= fits.composerTop) && fits.judge <= fits.composerTop && fits.heads.every(Boolean), JSON.stringify(fits));
  const info = await page.evaluate(() => {
    const st = document.getElementById('answers').getBoundingClientRect();
    const cols = [...document.querySelectorAll('#conversation .round-answers > .answer')];
    return { stageH: st.height, heights: cols.map(c => Math.round(c.getBoundingClientRect().height)), more: cols.map(c => c.classList.contains('has-more')) };
  });
  check('long: columns are limited to the stage height, with a "more below" cue on the long ones', info.heights.every(hh => hh <= info.stageH) && info.more[0] && info.more[1] && !info.more[3], JSON.stringify(info));
  await page.screenshot({ path: path.join(OUT, 'answers-long-1440x900.png') });
  const claudeTop = await page.$eval('#conversation .answer[data-provider="claude"]', a => a.scrollTop);
  await page.$eval('#conversation .answer[data-provider="chatgpt"]', a => { a.scrollTop = a.scrollHeight; });
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => ({
    heads: [...document.querySelectorAll('#conversation .answer-head')].map(h => { const r = h.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }),
    claude: document.querySelector('#conversation .answer[data-provider="claude"]').scrollTop,
    end: (() => { const a = document.querySelector('#conversation .answer[data-provider="chatgpt"]'); return a.scrollTop + a.clientHeight >= a.scrollHeight - 2; })(),
    composer: document.getElementById('composer').getBoundingClientRect().bottom <= innerHeight
  }));
  check('long: after scrolling a column to its end all column headers stay in the viewport', after.end && after.heads.every(([t, b]) => t >= 0 && b <= 900), JSON.stringify(after.heads));
  check('long: the other columns keep their scroll position; the composer stays visible', after.claude === claudeTop && after.composer, JSON.stringify(after));
  await page.screenshot({ path: path.join(OUT, 'answers-long-scrolled-1440x900.png') });
  const lp = await layoutProblems(page);
  check('long: no layout problems', lp.length === 0, lp.join('; '));
  check('long: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('keys') || run('composer')) {
  const { page, problems, ctx } = await openCockpit(browser, { storage: answersState });
  await waitReady(page, FOUR);
  const sent = () => stubEval(page, 'chatgpt', () => window.__sent.length);
  await page.click('#prompt');
  await page.keyboard.type('line one');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('line two');
  check('keys: Enter and Shift+Enter add lines, do not send', (await sent()) === 0 && (await page.inputValue('#prompt')) === 'line one\n\nline two');
  const h1 = await page.$eval('#prompt', t => t.getBoundingClientRect().height);
  check('composer: grows with the text', h1 > 60, h1);
  await page.evaluate(() => {
    const el = document.getElementById('prompt');
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }));
  });
  check('keys: Ctrl+Enter during IME composition does not send', (await sent()) === 0);
  // Ctrl+K from elsewhere
  await page.click('.topbar .brand');
  await page.keyboard.press(`${mod}+k`);
  check('keys: Ctrl+K focuses the composer', (await page.evaluate(() => document.activeElement.id)) === 'prompt');
  await page.keyboard.press(`${mod}+Enter`);
  await page.waitForSelector('#conversation .round');
  await waitRound(page, 0);
  check('keys: Ctrl+Enter sends to every selected model once', (await sent()) === 1, await sent());
  // Library
  await page.fill('#prompt', 'Summarise the thread');
  await page.keyboard.press(`${mod}+/`);
  check('keys: Ctrl+/ opens saved prompts', await page.isVisible('#library-popup'));
  page.once('dialog', d => d.accept('Summary'));
  await page.click('#library-save');
  await page.waitForTimeout(150);
  check('library: saved prompt stored', (await getStorage(page))['multai.library']?.[0]?.name === 'Summary');
  await page.keyboard.press('Escape');
  check('keys: Escape closes saved prompts and returns focus', await page.isHidden('#library-popup') && (await page.evaluate(() => document.activeElement.id)) === 'library-btn');
  await page.fill('#prompt', '');
  await page.keyboard.press(`${mod}+/`);
  await page.click('.library-insert');
  check('library: insert fills the composer and closes', (await page.inputValue('#prompt')) === 'Summarise the thread' && await page.isHidden('#library-popup'));
  await page.fill('#prompt', '');
  // Attachments
  await page.setInputFiles('#file-input', [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }, { name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('b') }]);
  check('attachments: two chips shown', (await page.$$('.attachment-chip')).length === 2);
  await page.click('.attachment-chip:nth-child(2) .remove');
  check('attachments: remove drops one chip', (await page.$$('.attachment-chip')).length === 1);
  await page.evaluate(() => {
    const big = new File([new Uint8Array(1)], 'huge.bin');
    Object.defineProperty(big, 'size', { value: 40 * 1024 * 1024 });
    const dt = new DataTransfer(); dt.items.add(big);
    const input = document.getElementById('file-input');
    Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
    input.dispatchEvent(new Event('change'));
  });
  check('attachments: a file over 32 MB is refused with a message', (await page.$$('.attachment-chip')).length === 1 && /32 MB/.test(await page.textContent('#banner')));
  await sendPrompt(page, 'with a file');
  await page.waitForTimeout(1200);
  check('attachments: the file reached the site file input', ((await stubEval(page, 'chatgpt', () => window.__files)) || []).includes('notes.txt'));
  check('attachments: chips cleared after send and the round names the file', (await page.$$('.attachment-chip')).length === 0 && /1 file attached/.test(await page.textContent('#conversation .round:nth-child(2) .round-meta')));
  await waitRound(page, 1);
  // Views and reading by keyboard.
  await page.click('.topbar .brand');
  await page.keyboard.press(`${mod}+Shift+C`);
  check('keys: Ctrl+Shift+C switches to Sites', (await page.getAttribute('body', 'data-view')) === 'sites');
  await page.keyboard.press(`${mod}+Shift+C`);
  check('keys: Ctrl+Shift+C switches back to Answers', (await page.getAttribute('body', 'data-view')) === 'answers');
  await page.keyboard.press('Alt+Digit2');
  check('keys: Alt+2 in Answers reads the second answer of the latest round alone', (await page.$eval('#conversation .round:last-child', r => r.dataset.reading)) === 'claude');
  check('keys: in the single-answer view the open answer has no "Read alone" link', await page.isHidden('#conversation .round:last-child .answer.is-reading [data-act="read"]'));
  await page.keyboard.press('Escape');
  check('keys: Escape returns to all answers', !(await page.$eval('#conversation .round:last-child', r => r.dataset.reading || '')));
  // Tab order: from the composer backwards we reach round actions; buttons
  // are real buttons and show a focus ring.
  await page.focus('#conversation .round:last-child .answer[data-provider="gemini"] [data-act="read"]');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => ({ text: document.activeElement.textContent, shadow: getComputedStyle(document.activeElement).boxShadow }));
  check('keys: answer actions are reachable by Tab and show a focus ring', ring.text === 'Read alone' && ring.shadow !== 'none', JSON.stringify(ring));
  await page.keyboard.press('Enter');
  check('keys: Enter on "Read alone" opens the answer; focus moves to "Back to all answers"', (await page.$eval('#conversation .round:last-child', r => r.dataset.reading)) === 'gemini' && (await page.evaluate(() => document.activeElement.textContent)) === 'Back to all answers');
  await page.keyboard.press('Enter');
  check('keys: Enter on "Back to all answers" closes it and returns focus', !(await page.$eval('#conversation .round:last-child', r => r.dataset.reading || '')) && (await page.evaluate(() => document.activeElement.textContent)) === 'Read alone');
  const tabbable = await page.$$eval('#conversation .round:last-child button', bs => bs.every(b => b.tabIndex === 0));
  check('keys: every control in a round is a tabbable button', tabbable);
  // Chips by keyboard
  await page.focus('#chips .chip[data-provider="meta"]');
  await page.keyboard.press('Space');
  check('keys: a chip toggles with the keyboard', (await page.getAttribute('#chips .chip[data-provider="meta"]', 'aria-pressed')) === 'true');
  check('keys/composer: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('layout')) {
  const cases = [
    { w: 1440, h: 900, crew: FOUR, name: 'answers-4-1440x900-layout' },
    { w: 1440, h: 900, crew: ALL.filter(id => id !== 'meta'), name: 'answers-7-1440x900-layout', all7: true },
    { w: 800, h: 600, crew: ['chatgpt', 'claude', 'gemini'], name: 'answers-3-800x600' },
    { w: 390, h: 844, crew: ['chatgpt', 'claude', 'gemini'], name: 'answers-3-390x844' },
    { w: 1440, h: 900, crew: FOUR, name: 'answers-4-1440x900-dark', colorScheme: 'dark' },
    { w: 1280, h: 800, crew: FOUR, name: 'answers-4-1280x800' },
    { w: 800, h: 600, crew: ALL, name: 'chips-7-800x600', chipsOnly: true },
    { w: 390, h: 844, crew: ALL, name: 'chips-7-390x844', chipsOnly: true }
  ];
  for (const c of cases) {
    const crew = c.all7 ? ALL : c.crew;
    const scenarios = c.all7 ? { qwen: 'loggedout' } : {};
    const { page, problems, ctx } = await openCockpit(browser, { width: c.w, height: c.h, storage: { 'multai.state': { crew, view: 'answers' } }, scenarios, colorScheme: c.colorScheme });
    if (c.chipsOnly) {
      await page.click('#chips .chip[data-provider="meta"]');   // one chip off, so both chip styles show
      await page.waitForTimeout(300);
      const ch = await page.evaluate(() => {
        const box = document.getElementById('chips');
        const outside = [...box.querySelectorAll('.chip')].filter(x => { const r = x.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight; }).map(x => x.dataset.provider);
        const c = document.getElementById('composer').getBoundingClientRect();
        return { outside, scroll: box.scrollWidth <= box.clientWidth, composer: c.top >= 0 && c.bottom <= innerHeight + 1, lines: new Set([...box.querySelectorAll('.chip')].map(x => Math.round(x.getBoundingClientRect().top))).size };
      });
      check(`layout ${c.name}: all seven chips inside the window, no sideways scrolling, composer visible`, ch.outside.length === 0 && ch.scroll && ch.composer, JSON.stringify(ch));
      await page.screenshot({ path: path.join(OUT, `${c.name}.png`) });
      check(`layout ${c.name}: no console problems`, visibleProblems(problems).length === 0, problems.join('\n'));
      await ctx.close();
      continue;
    }
    await waitReady(page, crew.filter(id => id !== 'qwen'));
    await page.waitForTimeout(600);
    await sendPrompt(page, Q1);
    await page.waitForTimeout(9000);
    const probs = await layoutProblems(page);
    check(`layout ${c.name}: no overlap, nothing clipped, composer visible`, probs.length === 0, probs.join('; '));
    if (c.w === 1440 && !c.all7 && c.colorScheme !== 'dark') {
      const look = await page.evaluate(() => ({ off: getComputedStyle(document.querySelector('#chips .chip[aria-pressed="false"]')).color, font: getComputedStyle(document.querySelector('.answer-stats')).fontFamily }));
      check('layout: unselected chips use the new subtle colour (light) and stats are not monospace', look.off === 'rgb(105, 112, 128)' && !/mono/i.test(look.font), JSON.stringify(look));
    }
    if (c.colorScheme === 'dark') {
      const off = await page.evaluate(() => getComputedStyle(document.querySelector('#chips .chip[aria-pressed="false"]')).color);
      check('layout dark: unselected chips use the new subtle colour', off === 'rgb(138, 147, 161)', off);
    }
    if (c.w === 1280) {
      const info = await page.evaluate(() => { const r = document.querySelector('#conversation .round'); return { overflow: r.dataset.overflow, cols: [...r.querySelectorAll('.round-answers > .answer')].map(a => { const b = a.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), new Set([...a.querySelectorAll('.answer-actions button')].map(x => Math.round(x.getBoundingClientRect().top + x.getBoundingClientRect().height / 2))).size]; }) }; });
      check('layout 1280x800: four columns side by side inside the window, actions on one line', info.overflow === 'false' && info.cols.length === 4 && info.cols.every(([l, r, lines]) => l >= 0 && r <= 1280 && lines === 1), JSON.stringify(info));
    }
    if (c.w === 1440 && !c.all7) {
      const cols = await page.$$eval('#conversation .round .round-answers > .answer', as => as.map(a => { const r = a.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; }));
      check(`layout ${c.name}: four answers side by side, all inside the window`, cols.length === 4 && cols.every(([l, r]) => l >= 0 && r <= 1440), JSON.stringify(cols));
    }
    if (c.all7) {
      const info = await page.evaluate(() => { const r = document.querySelector('#conversation .round'); const cols = [...r.querySelectorAll('.round-answers > .answer')].map(a => a.getBoundingClientRect().width); return { overflow: r.dataset.overflow, min: Math.min(...cols), strip: getComputedStyle(r.querySelector('.round-strip')).display, count: r.querySelector('.strip-count').textContent }; });
      check('layout 7 models: no column under 300 px and a visible strip says what is shown', info.overflow === 'true' && info.min >= 300 && info.strip === 'flex' && /^Showing 1–4 of 7$/.test(info.count), JSON.stringify(info));
      await page.click('#conversation .round .strip-step:last-child');
      await page.waitForTimeout(700);
      check('layout 7 models: "Next" scrolls to the remaining answers', /^Showing 4–7 of 7$/.test(await page.textContent('#conversation .round .strip-count')), await page.textContent('#conversation .round .strip-count'));
      await page.click('#conversation .round .strip-step:nth-last-child(2)');
      await page.waitForTimeout(700);
    }
    await page.screenshot({ path: path.join(OUT, `${c.name}.png`) });
    if (c.w === 800) {
      const n = await page.$$eval('#conversation .round .round-answers > .answer', as => as.filter(a => { const r = a.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; }).length);
      check('layout 800x600: two answer columns fully visible', n === 2, n);
      await page.click('[data-view-btn="sites"]');
      await page.waitForTimeout(300);
      const sp = await layoutProblems(page);
      check('layout 800x600 Sites: no layout problems', sp.length === 0, sp.join('; '));
      await page.screenshot({ path: path.join(OUT, 'sites-3-800x600.png') });
    }
    if (c.w === 390) {
      await page.click('[data-view-btn="sites"]');
      await page.waitForTimeout(300);
      const sp = await layoutProblems(page);
      check('layout 390x844 Sites: no layout problems', sp.length === 0, sp.join('; '));
      await page.screenshot({ path: path.join(OUT, 'sites-3-390x844.png') });
    }
    check(`layout ${c.name}: no console problems`, visibleProblems(problems).length === 0, problems.join('\n'));
    await ctx.close();
  }
}

if (run('options')) {
  const { page, problems, ctx } = await openCockpit(browser, { storage: {} });
  const opts = await ctx.newPage();
  for (const [w, h] of [[1440, 900], [800, 600], [390, 844]]) {
    await opts.setViewportSize({ width: w, height: h });
    await opts.goto(`${BASE}/src/options/options.html`, { waitUntil: 'domcontentloaded' });
    await opts.waitForSelector('.toggle[data-provider]');
    check(`options ${w}x${h}: defaults shown (4 on), no horizontal scroll`, (await opts.$$('.toggle[data-provider].is-on')).length === 4 && (await opts.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
    await opts.screenshot({ path: path.join(OUT, `options-${w}x${h}.png`), fullPage: true });
  }
  const type = await opts.evaluate(() => { const t = getComputedStyle(document.querySelector('.page-header h1')); const s = getComputedStyle(document.querySelector('section h2')); const sub = getComputedStyle(document.querySelector('.page-header .muted')); return [t.fontSize, t.fontWeight, s.fontSize, s.fontWeight, sub.fontStyle].join(); });
  check('options: page title 24px/650, section titles 17px/650, the line under the title upright', type === '24px,650,17px,650,normal', type);
  await opts.click('.toggle[data-provider="qwen"]');
  await page.waitForTimeout(300);
  check('options: toggle stores the models and the open cockpit follows', (await getStorage(opts))['multai.state'].crew.includes('qwen') && (await page.getAttribute('#chips .chip[data-provider="qwen"]', 'aria-pressed')) === 'true');
  await page.click('#chips .chip[data-provider="qwen"]');
  await opts.waitForTimeout(300);
  check('options: page follows a change made in the cockpit', (await opts.getAttribute('.toggle[data-provider="qwen"]', 'aria-checked')) === 'false');
  const keys = await opts.textContent('.shortcuts');
  check('options: shortcut list names the new targets', /Switch between Answers and Sites/.test(keys) && !/Compare/.test(keys), keys);
  await opts.click('#reset-crew');
  check('options: reset restores the default models', JSON.stringify((await getStorage(opts))['multai.state'].crew) === JSON.stringify(['chatgpt', 'claude', 'gemini', 'grok']));
  opts.once('dialog', d => d.dismiss());
  await opts.click('#clear-data');
  check('options: cancelling Clear keeps data', !!(await getStorage(opts))['multai.state']);
  opts.once('dialog', d => d.accept());
  await opts.click('#clear-data');
  await opts.waitForTimeout(200);
  check('options: Clear removes all data', Object.keys(await getStorage(opts)).length === 0);
  check('options: no console problems', visibleProblems(problems).length === 0, problems.join('\n'));
  await ctx.close();
}

if (run('firstrun') && !only.length) {
  // Provider content scripts are unchanged by this version.
  const diff = execSync('git diff --stat HEAD -- src/providers/*/content.js', { cwd: REPO }).toString().trim();
  check('content scripts: git diff of src/providers/*/content.js is empty', diff === '', diff);
}

} finally {
  await browser.close();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
