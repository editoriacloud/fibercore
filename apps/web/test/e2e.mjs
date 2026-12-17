#!/usr/bin/env node
// End-to-end check of the built UI against a running FiberCore (FC-P9-001 §6).
//
//   FC_E2E_URL=http://localhost:3000 FC_E2E_EMAIL=… FC_E2E_PASSWORD=… node test/e2e.mjs [--shots dir] [--authorize]
//
// Needs Playwright with Chromium (resolvable from here or globally) and axe-core
// (a devDependency). For every route in light, dark and phone layouts it checks:
// no console errors, no CSP violations, no horizontal page overflow, and no
// axe-core WCAG 2.0/2.1/2.2 A/AA violations. It then runs the flows: sign-in,
// command palette, capability gating, type-to-confirm, keyboard chart readout
// and, with --authorize, a real authorize (preview, then job to success).
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = createRequire(join(process.execPath, '../../lib/node_modules/noop.js'))('playwright'); }
const { chromium } = playwright;
const axe = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const BASE = process.env.FC_E2E_URL ?? 'http://localhost:3000';
const EMAIL = process.env.FC_E2E_EMAIL;
const PASSWORD = process.env.FC_E2E_PASSWORD;
if (!EMAIL || !PASSWORD) { console.error('Set FC_E2E_EMAIL and FC_E2E_PASSWORD.'); process.exit(2); }
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const doAuthorize = process.argv.includes('--authorize');

const failures = [];
const passes = [];
const fail = (what, detail) => { failures.push(`${what}: ${detail}`); console.log(`  FAIL ${what}: ${detail}`); };
const pass = (what) => { passes.push(what); console.log(`  ok   ${what}`); };

async function api(path, token) {
  const r = await fetch(`${BASE}/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } });
  return r.json();
}
const login = await (await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
if (!login.access_token) { console.error('API sign-in failed', login); process.exit(2); }
const onu = (await api('/onus?limit=1', login.access_token)).data?.[0];
const olt = (await api('/olts?limit=1', login.access_token)).data?.[0];
const routes = ['/', '/onus', '/onus?oper_state=los,offline,dying_gasp,power_off', ...(onu ? [`/onus/${onu.id}`, `/onus/${onu.id}?tab=details`] : []),
  '/unconfigured', '/olts', ...(olt ? [`/olts/${olt.id}`] : []), '/alarms', '/alarms?tab=incidents', '/jobs', '/no-such-page'];

const browser = await chromium.launch();
const layouts = [
  { name: 'light', ctx: { viewport: { width: 1366, height: 900 }, colorScheme: 'light' } },
  { name: 'dark', ctx: { viewport: { width: 1366, height: 900 }, colorScheme: 'dark' } },
  { name: 'phone', ctx: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light' } },
];

async function signIn(page) {
  await page.goto(BASE + '/');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('#main.content').waitFor({ timeout: 10_000 });
}

async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.empty[role="status"]'), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(150);
}

for (const l of layouts) {
  console.log(`\n== ${l.name}`);
  const ctx = await browser.newContext(l.ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`)));
  await signIn(page);
  pass(`${l.name}: sign-in through the form`);
  for (const r of routes) {
    errors.length = 0;
    await page.goto(BASE + r);
    await settle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) fail(`${l.name} ${r}`, `horizontal overflow ${overflow}px`);
    const res = await page.evaluate(async (src) => {
      if (!window.axe) (0, eval)(src);
      const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
      return out.violations.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes[0]?.target.join(' ')} ${v.nodes[0]?.failureSummary?.split('\n')[1] ?? ''}`);
    }, axe);
    if (res.length) fail(`${l.name} ${r} axe`, res.join(' | '));
    const real = errors.filter((e) => !/Failed to load resource: the server responded with a status of 404/.test(e) || r !== '/no-such-page');
    if (real.length) fail(`${l.name} ${r} console`, real.join(' | '));
    if (!overflow && !res.length && !real.length) pass(`${l.name} ${r}`);
    if (shots) await page.screenshot({ path: join(shots, `${l.name}${r.replace(/[/?=,&]+/g, '_') || '_'}.png`).replace(/_+\.png$/, '.png'), fullPage: false });
  }

  if (l.name === 'light') {
    // Command palette: Ctrl K, type a serial, Enter opens the ONU.
    if (onu?.serial_number) {
      await page.goto(BASE + '/olts'); await settle(page);
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox').fill(onu.serial_number.slice(0, 8));
      await page.getByRole('option', { name: new RegExp(onu.serial_number) }).first().waitFor({ timeout: 5000 });
      await page.keyboard.press('Enter');
      await page.waitForURL(`**/onus/${onu.id}`, { timeout: 5000 }).then(() => pass('palette: search by serial and open with Enter'), (e) => fail('palette', e.message));
      // Capability gating: factory reset is visible, disabled, and explains why.
      await settle(page);
      const fr = page.getByRole('button', { name: 'Factory reset' });
      const disabled = await fr.getAttribute('aria-disabled');
      const desc = await fr.evaluate((b) => document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent ?? '');
      if (disabled === 'true' && /capability onu\.factory_reset/.test(desc)) pass('capability gating: disabled with the reason as accessible description'); else fail('capability gating', `aria-disabled=${disabled} desc=${desc}`);
      // Type-to-confirm: Delete stays disabled until the text matches; then cancel.
      await page.getByRole('button', { name: 'Delete' }).click();
      const dlg = page.getByRole('dialog');
      const del = dlg.getByRole('button', { name: 'Delete' });
      const before = await del.getAttribute('aria-disabled');
      await dlg.getByRole('textbox').fill(onu.external_ref ?? onu.serial_number);
      const after = await del.getAttribute('aria-disabled');
      if (before === 'true' && after === null) pass('type-to-confirm: enabled only after typing'); else fail('type-to-confirm', `before=${before} after=${after}`);
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      // Keyboard: g then o goes to ONUs.
      await page.locator('#main').focus();
      await page.keyboard.press('g'); await page.keyboard.press('o');
      await page.waitForURL('**/onus', { timeout: 3000 }).then(() => pass('keyboard: g o opens ONUs'), (e) => fail('keyboard g o', e.message));
    }
    // Chart keyboard readout on the dashboard histogram, when there are readings.
    await page.goto(BASE + '/'); await settle(page);
    const chart = page.locator('.chart svg[tabindex="0"]').first();
    if (await chart.count()) {
      await chart.focus(); await page.keyboard.press('ArrowRight');
      const txt = await page.locator('.readout').first().textContent();
      if (/dBm/.test(txt ?? '')) pass('chart: arrow keys move the readout'); else fail('chart keyboard', `readout "${txt}"`);
      await page.getByRole('button', { name: 'Show table' }).first().click();
      if (await page.locator('.table-view table').count()) pass('chart: table view'); else fail('chart table view', 'missing');
    }
    // Authorize: preview shows the exact commands and sends nothing; then authorize and watch the job.
    if (doAuthorize) {
      await page.goto(BASE + '/unconfigured'); await settle(page);
      const btn = page.getByRole('button', { name: /^Authorize / }).first();
      if (!(await btn.count())) fail('authorize', 'no unconfigured ONU to authorize');
      else {
        await btn.click();
        await page.getByLabel('Service template').waitFor({ timeout: 10_000 });
        await page.getByRole('button', { name: 'Preview commands' }).click();
        await page.getByText('Preview only: nothing has been sent').waitFor({ timeout: 15_000 }).then(() => pass('authorize: dry-run preview with commands'), (e) => fail('authorize preview', e.message));
        if (!(await page.locator('.drawer .steps code', { hasText: 'ont add' }).count())) fail('authorize preview', 'no ont add command shown');
        await page.getByLabel(/Customer reference/).fill('E2E-0001');
        if (shots) await page.screenshot({ path: join(shots, 'authorize-preview.png') });
        await page.locator('.drawer-foot').getByRole('button', { name: 'Authorize', exact: true }).click();
        await page.locator('.drawer .st', { hasText: /^Succeeded/ }).waitFor({ timeout: 30_000 }).then(() => pass('authorize: job runs to success with live steps'), async (e) => fail('authorize job', `${e.message} ${await page.locator('.drawer-body').textContent()}`));
        if (shots) await page.screenshot({ path: join(shots, 'authorize-done.png') });
        const open = page.getByRole('link', { name: 'Open ONU' });
        if (await open.count()) { await open.click(); await page.waitForURL('**/onus/*'); pass('authorize: Open ONU'); } else fail('authorize', 'no Open ONU link');
      }
    }
  }
  await ctx.close();
}
await browser.close();
console.log(`\n${passes.length} passed, ${failures.length} failed`);
console.log(failures.length ? 'CHECKS FAILED' : 'ALL CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
