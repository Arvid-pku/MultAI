// Screenshots of the core views with sample content from the stub providers.
//   node tests/shots.mjs            -> PNGs in $MULTAI_TEST_OUT (tests/out by default)
//   node tests/shots.mjs --figures  -> also regenerates figures/*.png for the READMEs
import fs from 'fs';
import path from 'path';
import { launch, openCockpit, waitReady, BASE, OUT, REPO } from './lib.mjs';

const FIG = process.argv.includes('--figures');
const FOUR = ['chatgpt', 'claude', 'gemini', 'grok'];
fs.mkdirSync(OUT, { recursive: true });
const browser = await launch();
let problemCount = 0;
const report = (name, problems) => {
  const real = problems.filter(p => !/ERR_ABORTED/.test(p));
  for (const p of real) console.log(name, p);
  problemCount += real.length;
};
const save = async (page, name, fig, fullPage = false) => {
  await page.screenshot({ path: path.join(OUT, name), fullPage });
  if (FIG && fig) await page.screenshot({ path: path.join(REPO, 'figures', fig), fullPage });
  console.log('wrote', name, fig && FIG ? `and figures/${fig}` : '');
};
const finished = (page) => page.waitForFunction(() => {
  const as = document.querySelectorAll('#conversation .answer, #conversation .verdict');
  return as.length && [...as].every(a => ['finished', 'failed', 'signin', 'unreadable'].includes(a.dataset.state));
}, null, { timeout: 30000 });

try {
  // Answers with four models, then judge.
  {
    const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew: FOUR, view: 'answers' } } });
    await waitReady(page, FOUR);
    await page.waitForTimeout(500);
    await page.fill('#prompt', 'How do I reverse a list in Python?');
    await page.press('#prompt', 'Control+Enter');
    await finished(page);
    await page.mouse.move(0, 0);
    await save(page, 'shot-answers-4-1440x900.png', 'answers.png');
    await page.click('#conversation .round [data-act="judge"]');
    await page.uncheck('#conversation .judge-editor input[value="gemini"]');
    await page.uncheck('#conversation .judge-editor input[value="grok"]');
    await page.selectOption('#conversation .judge-editor select', 'grok');
    await page.evaluate(() => document.querySelector('#conversation .judge-editor').scrollIntoView({ block: 'end' }));
    await save(page, 'shot-judge-editor-1440x900.png', null);
    await page.click('#conversation .judge-editor .btn-primary');
    await finished(page);
    await page.evaluate(() => document.querySelector('#conversation .verdict').scrollIntoView({ block: 'center' }));
    await save(page, 'shot-verdict-1440x900.png', 'judge.png');
    await page.click('#history-btn');
    await page.waitForSelector('#history-list .history-item');
    await page.click('#history-list .history-open');
    await page.waitForTimeout(300);
    await page.click('#history-btn');
    await page.waitForTimeout(200);
    await save(page, 'shot-history-1440x900.png', 'history.png');
    report('answers', problems);
    await ctx.close();
  }
  // Seven models, one signed out.
  {
    const crew = ['chatgpt', 'claude', 'gemini', 'grok', 'meta', 'deepseek', 'qwen'];
    const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew, view: 'answers' } }, scenarios: { qwen: 'loggedout' } });
    await waitReady(page, crew);
    await page.waitForTimeout(800);
    await page.fill('#prompt', 'How do I reverse a list in Python?');
    await page.press('#prompt', 'Control+Enter');
    await finished(page);
    await page.mouse.move(0, 0);
    await save(page, 'shot-answers-7-1440x900.png', null);
    report('seven', problems);
    await ctx.close();
  }
  // Sites view.
  {
    const { page, problems, ctx } = await openCockpit(browser, { storage: { 'multai.state': { crew: FOUR, view: 'sites', maxPerRow: 2 } } });
    await waitReady(page, FOUR);
    await save(page, 'shot-sites-1440x900.png', 'sites.png');
    report('sites', problems);
    await ctx.close();
  }
  // Settings.
  {
    const { ctx, page, problems } = await openCockpit(browser, { storage: {} });
    await page.goto(`${BASE}/src/options/options.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.toggle[data-provider]');
    await page.setViewportSize({ width: 1100, height: 900 });
    await save(page, 'shot-settings.png', 'settings.png', true);
    report('settings', problems);
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log('problems:', problemCount);
