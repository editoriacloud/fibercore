// Automated checks for the Phase 6 prototype (FC-P6-001 §12).
//
//   node check.mjs [--shots <dir>]
//
// Needs Playwright (with Chromium) and axe-core resolvable from the current
// directory, or AXE_CORE=/path/to/axe.min.js. For every route in light, dark
// and phone layouts it checks: no console errors or page errors, no
// horizontal page overflow, and no axe-core WCAG 2.2 A/AA violations. It then
// drives the key flows: command palette search, the 100k-row virtual list,
// authorize-in-≤3-clicks with live job steps, the type-to-confirm delete and
// capability-disabled actions.

import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(process.cwd(), 'noop.js'));
// CommonJS resolution so a globally installed Playwright (NODE_PATH) also works.
const { chromium } = require('playwright');
const axeSource = readFileSync(process.env.AXE_CORE ?? require.resolve('axe-core/axe.min.js'), 'utf8');
const url = pathToFileURL(join(here, 'index.html')).href;
const shotsIdx = process.argv.indexOf('--shots');
const shots = shotsIdx > 0 ? process.argv[shotsIdx + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });

const ROUTES = ['', 'onus', 'onus/1234', 'onus/24000', 'discovery', 'alarms', 'design', 'olts', 'nope'];
const MODES = [
  { name: 'desktop-light', viewport: { width: 1440, height: 900 }, scheme: 'light' },
  { name: 'desktop-dark', viewport: { width: 1440, height: 900 }, scheme: 'dark' },
  { name: 'phone', viewport: { width: 390, height: 844 }, scheme: 'light', mobile: true },
];

let failures = 0;
const fail = (msg) => { failures++; console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);

const browser = await chromium.launch();
for (const mode of MODES) {
  console.log(`\n[${mode.name}]`);
  const ctx = await browser.newContext({ viewport: mode.viewport, colorScheme: mode.scheme, isMobile: !!mode.mobile, hasTouch: !!mode.mobile, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  for (const r of ROUTES) {
    errors.length = 0;
    await page.goto(`${url}#/${r}`);
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.addScriptTag({ content: axeSource });
    const res = await page.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const out = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
      return out.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ') + ' :: ' + (n.failureSummary || '').split('\n').slice(0, 2).join(' ')) }));
    });
    const label = `#/${r || ''}`.padEnd(14);
    if (errors.length) fail(`${label} console errors: ${errors.slice(0, 3).join(' | ')}`);
    if (overflow > 1) fail(`${label} horizontal overflow ${overflow}px`);
    if (res.length) fail(`${label} axe: ${res.map((v) => `${v.id}(${v.impact}) x${v.n} [${v.sample.join(' ; ')}]`).join(' || ')}`);
    if (!errors.length && overflow <= 1 && !res.length) ok(`${label} no console errors, no overflow, axe clean`);
    if (shots && ['', 'onus', 'onus/1234', 'discovery', 'alarms', 'design'].includes(r)) await page.screenshot({ path: join(shots, `${mode.name}-${r.replace(/\//g, '_') || 'dashboard'}.png`), fullPage: !mode.mobile });
  }
  await ctx.close();
}

// ---------- Flows (desktop light) ----------
console.log('\n[flows]');
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

// Command palette: find an ONU from any page (FR-UI-006).
await page.goto(`${url}#/alarms`);
await page.keyboard.press('Control+k');
await page.keyboard.type('CUST-104242');
await page.waitForTimeout(150);
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
(await page.evaluate(() => location.hash)) === '#/onus/4242' ? ok('palette: Ctrl+K → "CUST-104242" → Enter opens ONU 4242') : fail(`palette navigated to ${await page.evaluate(() => location.hash)}`);

// Virtual list: 100k rows, few DOM nodes, scroll renders the right rows.
await page.goto(`${url}#/onus`);
await page.waitForTimeout(300);
const vt = await page.evaluate(() => ({ rows: document.querySelectorAll('.vt-row').length, count: document.querySelector('.vt').getAttribute('aria-rowcount') }));
vt.count === '100001' && vt.rows < 80 ? ok(`virtual list: aria-rowcount ${vt.count}, only ${vt.rows} row nodes in DOM`) : fail(`virtual list ${JSON.stringify(vt)}`);
await page.evaluate(() => { const b = document.querySelector('.vt-body'); b.scrollTop = 44 * 50000; b.dispatchEvent(new Event('scroll')); });
await page.waitForTimeout(250);
const midRow = await page.evaluate(() => [...document.querySelectorAll('.vt-row .c-name a')].map((a) => a.textContent).find((t) => t === 'CUST-150000'));
midRow ? ok('virtual list: scrolled to row 50,000 renders CUST-150000') : fail('virtual list did not render row 50,000');
await page.fill('input[aria-label="Filter ONUs"]', 'Harbour-02');
await page.selectOption('select[aria-label="Status"]', 'los');
await page.waitForTimeout(400);
const filtered = await page.evaluate(() => document.querySelector('.vt').getAttribute('aria-rowcount'));
Number(filtered) - 1 >= 28 ? ok(`filter Harbour-02 + LOS → ${Number(filtered) - 1} rows (incident ONUs included)`) : fail(`filter gave ${filtered}`);

// Authorize in ≤ 3 clicks: list → Authorize → Authorize (template preselected).
await page.goto(`${url}#/discovery`);
const before = await page.locator('tbody tr').count();
let clicks = 0;
await page.locator('tbody tr').first().getByRole('button', { name: 'Authorize' }).click(); clicks++;
await page.locator('.drawer .btn.primary').click(); clicks++;
await page.getByText('is online').waitFor({ timeout: 8000 });
const steps = await page.locator('.drawer .steps li').count();
await page.getByRole('button', { name: 'Authorize next' }).click();
const after = await page.locator('tbody tr').count();
after === before - 1 && clicks <= 3 ? ok(`authorize: ${clicks} clicks, ${steps} live job steps, ONU left the unconfigured list (${before} → ${after})`) : fail(`authorize before=${before} after=${after} clicks=${clicks}`);

// Injection-shaped description is refused client-side (server validates again).
await page.locator('tbody tr').first().getByRole('button', { name: 'Authorize' }).click();
await page.fill('#f-desc', 'x"; reboot');
await page.locator('.drawer .btn.primary').click();
(await page.getByRole('alert').textContent()).includes('not allowed') ? ok('authorize: description with quotes refused with an actionable message') : fail('description validation missing');
await page.keyboard.press('Escape');

// Dry-run preview shows commands without sending.
await page.locator('tbody tr').first().getByRole('button', { name: 'Authorize' }).click();
await page.getByRole('button', { name: 'Preview commands' }).click();
(await page.locator('.drawer').textContent()).includes('nothing has been sent') ? ok('authorize: preview renders the plan (dry run)') : fail('preview missing');
await page.keyboard.press('Escape');

// Capability gating + type-to-confirm delete on a Huawei ONU.
await page.goto(`${url}#/onus/0`);
const fr = page.getByRole('button', { name: 'Factory reset' });
(await fr.getAttribute('aria-disabled')) === 'true' && (await page.locator('#why-factory_reset').textContent()).includes('onu.factory_reset') ? ok('ONU detail: factory reset disabled with capability reason (Huawei)') : fail('capability gating');
await page.getByRole('button', { name: 'Delete' }).click();
const del = page.locator('dialog .btn.danger');
const disabledBefore = await del.getAttribute('aria-disabled');
await page.fill('dialog input', 'CUST-100000');
const disabledAfter = await del.getAttribute('aria-disabled');
disabledBefore === 'true' && disabledAfter === 'false' ? ok('delete: confirm stays disabled until the customer reference is typed') : fail(`delete confirm ${disabledBefore} → ${disabledAfter}`);
await page.keyboard.press('Escape');

// Chart keyboard access: focus the line chart, arrow keys move the tooltip.
await page.goto(`${url}#/`);
await page.locator('.chart svg[tabindex="0"]').first().focus();
await page.keyboard.press('ArrowLeft');
const tipVisible = await page.evaluate(() => getComputedStyle(document.getElementById('tip')).display === 'block' && document.getElementById('tip').textContent.includes('Online ONUs'));
tipVisible ? ok('chart: keyboard focus + arrow keys show the tooltip') : fail('chart keyboard tooltip');

errs.length ? fail(`flow errors: ${errs.join(' | ')}`) : ok('no errors during flows');
await browser.close();
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
