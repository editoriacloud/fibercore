#!/usr/bin/env node
// End-to-end check of the built UI against a running FiberCore (FC-P9-001 §6).
//
//   FC_E2E_URL=http://localhost:3000 FC_E2E_EMAIL=… FC_E2E_PASSWORD=… node test/e2e.mjs [--shots dir] [--authorize] [--changes] [--wizard host:port]
//
// Needs Playwright with Chromium (resolvable from here or globally) and axe-core
// (a devDependency). For every route in light, dark and phone layouts it checks:
// no console errors, no CSP violations, no horizontal page overflow, and no
// axe-core WCAG 2.0/2.1/2.2 A/AA violations. It then runs the flows: sign-in,
// command palette, capability gating, type-to-confirm, keyboard chart readout
// and, with --authorize, a real authorize (preview, then job to success).
// --changes runs the increment-2 flows that change data (FC-P9-002): edit an
// ONU, bulk reboot two ONUs, create a template and a rule (with its live test),
// back up an OLT and compare snapshots. --wizard host:port adds an OLT through
// the wizard (use a simulator: node server.js simulate-olt --ssh-port 2223).
// --admin runs the increment-3 flows (FC-P9-003): users (and a forced password
// change as that user), roles, API keys, collectors, webhooks (--hook <url> of a receiver
// for the test delivery), audit verify and export, thresholds, maintenance,
// two-step sign-in set-up and removal on My account.
// --field runs the increment-4 flows (FC-P9-004) on a documented PON (see the
// demo seeding in the FC-P9-004 doc): place and remove an ONU in the tree,
// mismatches, the fibre path, the map (markers, keyboard zoom, list view), the
// field view (search, fresh reading), columns and a shared saved view, French
// and Arabic (right-to-left, with an axe run), and the installable app.
// --plant runs the Phase 10 flows (FC-P10-002): a warehouse and a technician,
// receiving scanned serials and a quantity, issuing and the item history, then
// patch-panel ports, a splice in a closure and the fibre trace (it seeds its
// own ODF, closure and cables through the API).
// --sso runs the Phase 10 single sign-on flows (FC-P10-011) against a test
// OpenID Connect provider it starts itself (the server needs FC_PUBLIC_URL set
// to the address it is reached at): add the provider on the admin page and
// test it, sign in with its button and by email (a new user is created), see a
// refused sign-in explained, then delete the provider.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newCollectorKeys, signRequest } from '../../../server/src/modules/collector/identity.ts';
import { keyFingerprint } from '../../../server/src/platform/crypto.ts';
import { startIdp } from '../../../server/test/helpers/oidc-idp.mjs';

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
const doChanges = process.argv.includes('--changes');
const wizardAt = process.argv.indexOf('--wizard');
const wizardTarget = wizardAt > 0 ? process.argv[wizardAt + 1] : null;
const zteAt = process.argv.indexOf('--zte');
const zteTarget = zteAt > 0 ? process.argv[zteAt + 1] : null;
const hookAt = process.argv.indexOf('--hook');
const hookUrl = hookAt > 0 ? process.argv[hookAt + 1] : null;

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
// Start in English whatever an interrupted earlier run left behind.
await fetch(`${BASE}/api/v1/auth/me`, { method: 'PATCH', headers: { authorization: `Bearer ${login.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ locale: null }) });
const onu = (await api('/onus?limit=1', login.access_token)).data?.[0];
const olt = (await api('/olts?limit=1', login.access_token)).data?.[0];
const placedOnu = (await api('/odn/mismatches', login.access_token)).data?.[0]?.onu_id;
const routes = ['/', '/onus', '/onus?cols=customer,status,rx,olt_rx,distance,tags', '/onus?oper_state=los,offline,dying_gasp,power_off', ...(onu ? [`/onus/${onu.id}`, `/onus/${onu.id}?tab=details`] : []),
  '/unconfigured', '/olts', '/olts/new', ...(olt ? [`/olts/${olt.id}`, `/olts/${olt.id}?tab=backups`] : []), '/templates', '/templates?tab=rules', '/admin/users', '/admin/users?tab=roles', '/admin/api-keys', '/admin/webhooks', '/admin/collectors', '/admin/sso', '/admin/audit', '/settings/alarms', '/account', '/alarms', '/alarms?tab=incidents', '/jobs',
  '/network', '/network?tab=mismatches', '/network?tab=plant', '/stock', '/stock?tab=movements', '/stock?tab=warehouses', '/stock?tab=technicians', '/stock?tab=sfp', '/map', '/map?list=1', '/field', '/field?q=HWTC', ...(placedOnu ? [`/field?onu=${placedOnu}`, `/onus/${placedOnu}?tab=path`] : []), '/no-such-page'];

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

const diag = { page: null, layout: '', console: [], failed: [], pending: new Map() };

async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.empty[role="status"], .empty [role="status"]'), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(150);
}

for (const l of layouts) {
  console.log(`\n== ${l.name}`);
  const ctx = await browser.newContext(l.ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  watch(page, l.name);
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
        await page.getByLabel(/Customer reference/).fill(`E2E-${Date.now().toString(36)}`);
        if (shots) await page.screenshot({ path: join(shots, 'authorize-preview.png') });
        await page.locator('.drawer-foot').getByRole('button', { name: 'Authorize', exact: true }).click();
        await page.locator('.drawer .st', { hasText: /^Succeeded/ }).waitFor({ timeout: 30_000 }).then(() => pass('authorize: job runs to success with live steps'), async (e) => fail('authorize job', `${e.message} ${await page.locator('.drawer-body').textContent()}`));
        if (shots) await page.screenshot({ path: join(shots, 'authorize-done.png') });
        const open = page.getByRole('link', { name: 'Open ONU' });
        if (await open.count()) { await open.click(); await page.waitForURL('**/onus/*'); pass('authorize: Open ONU'); } else fail('authorize', 'no Open ONU link');
      }
    }
    if (doChanges) await changes(page);
    if (wizardTarget) await wizard(page);
    if (zteTarget) await zte(page);
    if (process.argv.includes('--admin')) await admin(page);
    if (process.argv.includes('--field')) await field(page);
    if (process.argv.includes('--plant')) await plant(page);
    if (process.argv.includes('--sso')) await sso(browser);
  }
  await ctx.close();
}
await browser.close();
// Evidence for a failed step: what the page showed, console errors, and requests that failed or never finished.
function watch(page, layout) {
  Object.assign(diag, { page, layout, console: [], failed: [], pending: new Map() });
  page.on('console', (m) => { if (m.type() === 'error') diag.console.push(m.text()); });
  page.on('pageerror', (e) => diag.console.push(String(e)));
  page.on('request', (r) => { if (r.url().includes('/api/')) diag.pending.set(r, `${r.method()} ${new URL(r.url()).pathname}`); });
  page.on('requestfinished', (r) => diag.pending.delete(r));
  page.on('requestfailed', (r) => { const d = diag.pending.get(r); diag.pending.delete(r); if (d) diag.failed.push(`${d} (${r.failure()?.errorText ?? 'failed'})`); });
}
async function evidence(name) {
  const p = diag.page; if (!p) return '';
  const parts = [];
  const shown = await p.locator('[role=alert], .problem, .error').allInnerTexts().catch(() => []);
  if (shown.length) parts.push(`on screen: ${shown.map((t) => t.trim()).filter(Boolean).join(' | ').slice(0, 300)}`);
  if (diag.console.length) parts.push(`console: ${diag.console.slice(-3).join(' | ').slice(0, 300)}`);
  if (diag.failed.length) parts.push(`failed requests: ${diag.failed.slice(-5).join(', ')}`);
  if (diag.pending.size) parts.push(`unfinished requests: ${[...diag.pending.values()].slice(-5).join(', ')}`);
  parts.push(`url: ${new URL(p.url()).pathname}`);
  if (shots) await p.screenshot({ path: join(shots, `fail-${diag.layout}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.png`) }).catch(() => {});
  return parts.length ? ` [${parts.join('; ')}]` : '';
}
async function step(name, fn) {
  diag.console = []; diag.failed = []; diag.pending.clear();
  try { await fn(); pass(name); } catch (e) { fail(name, e.message.split('\n')[0] + await evidence(name)); }
}

async function changes(page) {
  const stamp = Date.now().toString(36);
  if (onu) await step('ONU edit: drawer saves with If-Match and the page updates', async () => {
    await page.goto(`${BASE}/onus/${onu.id}?tab=details`); await settle(page);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Description').fill(`E2E edit ${stamp}`);
    await page.getByLabel('Tags').fill('e2e, vip');
    if (shots) await page.screenshot({ path: join(shots, 'onu-edit.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.locator('.kv', { hasText: `E2E edit ${stamp}` }).waitFor({ timeout: 5000 });
  });
  await step('bulk: select two ONUs, reboot, one job each', async () => {
    await page.goto(`${BASE}/onus?oper_state=online`); await settle(page);
    const boxes = page.locator('.vt-body .c-chk input');
    await boxes.nth(0).check(); await boxes.nth(1).check();
    await page.getByRole('region', { name: 'Bulk actions' }).getByText('2 selected').waitFor();
    if (shots) await page.screenshot({ path: join(shots, 'onus-bulk.png') });
    await page.getByRole('region', { name: 'Bulk actions' }).getByRole('button', { name: /^Reboot/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reboot' }).click();
    await page.getByText(/Reboot: 2 of 2 queued/).first().waitFor({ timeout: 15_000 });
  });
  await step('template: create through the editor', async () => {
    await page.goto(`${BASE}/templates`); await settle(page);
    await page.getByRole('button', { name: 'New template' }).click();
    await page.locator('#t-name').fill(`E2E ${stamp}`);
    await page.getByLabel(/OLT line profile/).fill('FTTH_LINE');
    await page.getByLabel(/OLT service profile/).fill('FTTH_SRV');
    if (shots) await page.screenshot({ path: join(shots, 'template-editor.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Create' }).click();
    await page.getByRole('cell', { name: `E2E ${stamp}` }).first().waitFor({ timeout: 5000 });
  });
  await step('rule: live test against discovered ONUs, then save', async () => { try {
    const un = (await api('/discovery/unauthorized-onus?status=all&limit=1', login.access_token)).data?.[0];
    await page.goto(`${BASE}/templates?tab=rules`); await settle(page);
    await page.getByRole('button', { name: 'New rule' }).click();
    await page.locator('.drawer').getByLabel('Name', { exact: true }).fill(`E2E rule ${stamp}`);
    await page.getByLabel(/Serial number starts with/).fill((un?.serial_number ?? 'HWTC').slice(0, 4));
    if (un) await page.locator('.rule-test', { hasText: /match/ }).waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'rule-editor.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('cell', { name: `E2E rule ${stamp}` }).first().waitFor({ timeout: 5000 });
    } catch (e) { if (shots) await page.screenshot({ path: join(shots, 'rule-fail.png') }); throw e; }
  });
  if (olt) await step('backups: back up now, then compare two snapshots', async () => {
    await page.goto(`${BASE}/olts/${olt.id}?tab=backups`); await settle(page);
    for (let i = 0; i < 2 && !(await page.getByText('Compare snapshots').count()); i++) {
      await page.getByRole('button', { name: 'Back up now' }).click();
      await page.locator('.st', { hasText: /^Succeeded/ }).first().waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await page.waitForTimeout(800);
    }
    await page.getByText('Compare snapshots').waitFor({ timeout: 5000 });
    await page.locator('pre.diff, :text("The two snapshots are identical")').first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'View' }).first().click();
    await page.getByRole('region', { name: 'Configuration text' }).or(page.getByLabel('Configuration text')).first().waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'olt-backups.png'), fullPage: true });
  });
}

function totp(secretB32) {
  const { createHmac } = require('node:crypto');
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secretB32.replace(/[\s=]/g, '').toUpperCase()) bits += alpha.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function admin(page) {
  const stamp = Date.now().toString(36);
  const email = `e2e-${stamp}@example.net`;
  const temp = `Temp-Pass-${stamp}-1`;
  await step('users: add an auditor with a temporary password', async () => {
    await page.goto(`${BASE}/admin/users`); await settle(page);
    await page.getByRole('button', { name: 'Add user' }).click();
    await page.locator('#u-name').fill(`E2E Auditor ${stamp}`);
    await page.locator('#u-email').fill(email);
    await page.locator('#u-pw').fill(temp);
    await page.locator('.drawer').getByLabel(/^Auditor/).check();
    if (shots) await page.screenshot({ path: join(shots, 'user-new.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Add user' }).click();
    await page.getByRole('cell', { name: new RegExp(`E2E Auditor ${stamp}`) }).first().waitFor({ timeout: 5000 });
  });
  await step('first sign-in: forced password change, then a menu limited to the role', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const p2 = await ctx2.newPage();
    await p2.goto(BASE + '/');
    await p2.getByLabel('Email').fill(email); await p2.getByLabel('Password').fill(temp);
    await p2.getByRole('button', { name: 'Sign in' }).click();
    await p2.getByRole('heading', { name: 'Choose your own password' }).waitFor({ timeout: 10_000 });
    if (shots) await p2.screenshot({ path: join(shots, 'restricted-password.png') });
    await p2.getByLabel('Current password').fill(temp);
    await p2.getByLabel('New password', { exact: true }).fill(`${temp}-own`);
    await p2.getByLabel('New password again').fill(`${temp}-own`);
    await p2.getByRole('button', { name: 'Save and continue' }).click();
    await p2.locator('#main.content').waitFor({ timeout: 10_000 });
    const nav = await p2.locator('.nav').first().textContent();
    if (!/Audit log/.test(nav)) throw new Error(`unexpected menu: ${nav}`);
    for (const [path, button] of [['/admin/users', 'Add user'], ['/admin/api-keys', 'New API key'], ['/olts', 'Add OLT']]) {
      await p2.goto(BASE + path); await p2.locator('.page-head, h1').first().waitFor(); await p2.waitForTimeout(600);
      if (await p2.getByRole('button', { name: button }).or(p2.getByRole('link', { name: button })).count()) throw new Error(`auditor sees ${button} on ${path}`);
    }
    await ctx2.close();
  });
  await step('roles: create a custom role from permission families', async () => {
    await page.goto(`${BASE}/admin/users?tab=roles`); await settle(page);
    await page.getByRole('button', { name: 'New role' }).click();
    await page.locator('#r-n').fill(`E2E Role ${stamp}`);
    await page.locator('.perm-picker legend').filter({ hasText: /^onu/ }).getByRole('checkbox').check();
    if (shots) await page.screenshot({ path: join(shots, 'role-editor.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('cell', { name: new RegExp(`E2E Role ${stamp}`) }).first().waitFor({ timeout: 5000 });
  });
  await step('API keys: create with a preset, secret shown once, then revoke', async () => {
    await page.goto(`${BASE}/admin/api-keys`); await settle(page);
    await page.getByRole('button', { name: 'New API key' }).click();
    await page.locator('#k-name').fill(`E2E key ${stamp}`);
    await page.getByRole('button', { name: 'Monitoring (read-only)' }).click();
    await page.locator('.drawer-foot').getByRole('button', { name: 'Create key' }).click();
    const secret = await page.locator('.secret-row code').textContent({ timeout: 5000 });
    if (!/^fc_live_/.test(secret ?? '')) throw new Error(`secret ${secret}`);
    const r = await fetch(`${BASE}/api/v1/olts?limit=1`, { headers: { authorization: `Bearer ${secret}` } });
    if (r.status !== 200) throw new Error(`key does not work: ${r.status}`);
    if (shots) await page.screenshot({ path: join(shots, 'api-key-secret.png') });
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: `Revoke E2E key ${stamp}` }).click();
    await page.getByRole('dialog').getByRole('textbox').fill(`E2E key ${stamp}`);
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
    await page.waitForTimeout(800);
    const r2 = await fetch(`${BASE}/api/v1/olts?limit=1`, { headers: { authorization: `Bearer ${secret}` } });
    if (r2.status !== 401) throw new Error(`revoked key still answers ${r2.status}`);
  });
  await step('collectors: create with the token shown once, it enrolls its key and calls in, another key is refused and shown, offered on the OLT page, new token forgets the key, then revoke', async () => {
    await page.goto(`${BASE}/admin/collectors`); await settle(page);
    await page.getByRole('button', { name: 'New collector' }).click();
    await page.locator('#c-name').fill(`E2E edge ${stamp}`);
    await page.locator('.drawer-foot').getByRole('button', { name: 'Create collector' }).click();
    const token = await page.locator('.secret-row code').textContent({ timeout: 5000 });
    if (!/^fcc_[0-9a-f-]{36}\./.test(token ?? '')) throw new Error(`token ${token}`);
    if (shots) await page.screenshot({ path: join(shots, 'collector-token.png') });
    await page.getByRole('button', { name: 'Done' }).click();
    // A collector enrolling its keys and calling in with the polling capability, signed as the agent signs (FC-P10-012).
    const id = /^fcc_([0-9a-f-]{36})\./.exec(token)[1];
    const collectorCall = (tok, keys, op, body) => { const text = JSON.stringify(body); return fetch(`${BASE}/api/v1/collector/${op}`, { method: 'POST', body: text,
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'fc-signature': signRequest(keys, id, op, text, Date.now()) } }); };
    const mine = newCollectorKeys(), other = newCollectorKeys();
    const en = await collectorCall(token, mine, 'enroll', { signing_key: mine.signPublicKey, public_key: mine.publicKey, hostname: 'edge-box' });
    if (en.status !== 200) throw new Error(`enroll ${en.status} ${await en.text()}`);
    const hb = await collectorCall(token, mine, 'heartbeat', { version: 'e2e', hostname: 'edge-box', capabilities: { traps: true, polling: true } });
    if (hb.status !== 200) throw new Error(`heartbeat ${hb.status}`);
    // The same token with another key (a stolen token): refused, and the page says so.
    const thief = await collectorCall(token, other, 'enroll', { signing_key: other.signPublicKey, public_key: other.publicKey, hostname: 'elsewhere' });
    if (thief.status !== 409) throw new Error(`another key got ${thief.status}`);
    await page.reload(); await settle(page);
    const row = page.getByRole('row', { name: new RegExp(`E2E edge ${stamp}.*Connected.*traps, polling.*edge-box`) });
    await row.waitFor({ timeout: 5000 });
    for (const want of [keyFingerprint(mine.signPublicKey), 'Another key refused', keyFingerprint(other.signPublicKey)]) if (!(await row.textContent()).includes(want)) throw new Error(`row lacks ${want}`);
    if (shots) await page.screenshot({ path: join(shots, 'collector-keys.png') });
    if (olt) {
      await page.goto(`${BASE}/olts/${olt.id}`); await settle(page);
      await page.getByRole('button', { name: 'Collector', exact: true }).click();
      const opts = await page.locator('#rt-via option').allTextContents();
      if (!opts.includes('This server (direct)') || !opts.includes(`E2E edge ${stamp}`)) throw new Error(`options ${JSON.stringify(opts)}`);
      if (shots) await page.screenshot({ path: join(shots, 'olt-collector.png') });
      await page.locator('.drawer-foot').getByRole('button', { name: 'Cancel' }).click();
    }
    await page.goto(`${BASE}/admin/collectors`); await settle(page);
    // A new token forgets the enrolled key, and the old token stops working.
    await page.getByRole('button', { name: `New token for E2E edge ${stamp}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Issue token' }).click();
    const token2 = await page.locator('.secret-row code').textContent({ timeout: 5000 });
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('row', { name: new RegExp(`E2E edge ${stamp}.*Not yet connected.*Not enrolled yet`) }).waitFor({ timeout: 5000 });
    if ((await collectorCall(token, mine, 'heartbeat', {})).status !== 401) throw new Error('the old token still works');
    if ((await collectorCall(token2, other, 'enroll', { signing_key: other.signPublicKey, public_key: other.publicKey })).status !== 200) throw new Error('the new token does not enroll a new key');
    await page.getByRole('button', { name: `Revoke E2E edge ${stamp}` }).click();
    await page.getByRole('dialog').getByRole('textbox').fill(`E2E edge ${stamp}`);
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
    await page.waitForTimeout(800);
    const hb2 = await collectorCall(token2, other, 'heartbeat', {});
    if (hb2.status !== 401) throw new Error(`revoked collector still answers ${hb2.status}`);
  });
  await step('drawer: typing straight into a later field keeps focus there', async () => {
    await page.goto(`${BASE}/admin/webhooks`); await settle(page);
    await page.getByRole('button', { name: 'New webhook' }).click();
    await page.locator('#h-url').focus(); await page.keyboard.press('End'); await page.keyboard.type('x', { delay: 0 });
    await page.waitForTimeout(120); await page.keyboard.type('y');
    const [n, u] = [await page.locator('#h-name').inputValue(), await page.locator('#h-url').inputValue()];
    if (n !== '' || u !== 'https://xy') throw new Error(`focus moved: name=${JSON.stringify(n)} url=${JSON.stringify(u)}`);
    await page.locator('.drawer-foot').getByRole('button', { name: 'Cancel' }).click();
  });
  if (hookUrl) await step('webhooks: create, test delivery, attempt details', async () => { try {
    await page.goto(`${BASE}/admin/webhooks`); await settle(page);
    await page.getByRole('button', { name: 'New webhook' }).click();
    await page.locator('#h-name').fill(`E2E hook ${stamp}`);
    await page.locator('#h-url').fill(hookUrl);
    await page.getByLabel(/Allow plain http/).check();
    await page.getByLabel(/Allow a private/).check();
    if (shots) await page.screenshot({ path: join(shots, 'webhook-editor.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.locator('.secret-row code').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: `Deliveries of E2E hook ${stamp}` }).click();
    await page.getByRole('button', { name: 'Send test event' }).click();
    await page.locator('.deliveries').getByText('fibercore.ping').first().click({ timeout: 10_000 });
    await page.locator('.attempts').getByText(/HTTP 200/).first().waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'webhook-deliveries.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Close' }).click();
    } catch (e) {
      // Say what the screen showed: a form error or a disabled reason is more useful than a timeout.
      const shown = (await page.locator('.drawer [role=alert], .drawer .problem, .drawer .error').allTextContents().catch(() => [])).join(' / ');
      if (shots) await page.screenshot({ path: join(shots, 'webhook-fail.png') });
      throw new Error(`${e.message.split('\n')[0]}${shown ? ` (on screen: ${shown})` : ''}`);
    }
  });
  await step('audit: verify the chain, filter, export CSV', async () => {
    await page.goto(`${BASE}/admin/audit`); await settle(page);
    await page.getByRole('button', { name: 'Verify chain' }).click();
    await page.getByText('Chain intact').waitFor({ timeout: 10_000 });
    await page.locator('#a-out').selectOption('success'); await settle(page);
    const dl = page.waitForEvent('download', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Export CSV' }).click();
    if (!/\.csv$/.test((await dl).suggestedFilename())) throw new Error('no csv');
    await page.locator('tbody .linkish').first().click();
    if (shots) await page.screenshot({ path: join(shots, 'audit.png') });
  });
  if (olt) await step('alarm settings: OLT threshold override and a maintenance window', async () => {
    await page.goto(`${BASE}/settings/alarms`); await settle(page);
    const old = page.getByRole('button', { name: new RegExp(`^Remove .* for OLT ${olt.name}$`) });
    if (await old.count()) { await old.first().click(); await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click(); await page.waitForTimeout(800); }
    await page.getByRole('button', { name: 'Add OLT override' }).click();
    await page.locator('#t-o').selectOption(olt.id);
    await page.locator('#t-w').fill('-24'); await page.locator('#t-c').fill('-26.5');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('cell', { name: `OLT ${olt.name}` }).first().waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Plan maintenance' }).click();
    await page.locator('#mw-n').fill(`E2E splice ${stamp}`);
    await page.locator('.drawer').getByLabel(olt.name).check();
    await page.locator('.drawer-foot').getByRole('button', { name: 'Plan' }).click();
    await page.getByRole('cell', { name: `E2E splice ${stamp}` }).first().waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'alarm-settings.png'), fullPage: true });
  });
  await step('my account: turn two-step sign-in on with a real code, then off', async () => {
    await page.goto(`${BASE}/account`); await settle(page);
    await page.getByRole('button', { name: 'Set up', exact: true }).click();
    await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    const key = await page.getByLabel('Setup key').textContent({ timeout: 5000 });
    await page.locator('#totp-code').fill(totp(key));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await page.getByRole('group', { name: 'Recovery codes' }).waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'totp-codes.png') });
    await page.getByRole('button', { name: 'I have saved my codes' }).click();
    await page.getByRole('button', { name: 'Turn off…' }).click();
    await page.locator('#mfa-pw').fill(PASSWORD);
    await page.getByRole('button', { name: 'Turn off', exact: true }).click();
    await page.getByRole('button', { name: 'Set up', exact: true }).waitFor({ timeout: 5000 });
  });
}

async function wizard(page) {
  const name = await addOltByWizard(page, wizardTarget, 'wizard');
  await removeOlt(name, 'wizard');
}

/** The add-OLT wizard against a simulator at host:port; returns the new OLT's name. */
async function addOltByWizard(page, target, label, driver) {
  const [host, port] = target.split(':');
  const name = `E2E-OLT-${Date.now().toString(36)}`;
  await step(`${label}: connection test detects the driver`, async () => {
    await page.goto(`${BASE}/olts/new`); await settle(page);
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Management address').fill(host);
    await page.locator('#w-port').fill(port);
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('admin');
    await page.getByRole('button', { name: 'Test connection' }).click();
    const next = page.getByRole('button', { name: 'Next' });
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Next' && b.getAttribute('aria-disabled') !== 'true'), null, { timeout: 30_000 });
    if (driver && !(await page.getByText(driver).count())) throw new Error(`expected driver ${driver}`);
    if (shots) await page.screenshot({ path: join(shots, `${label}-detect.png`), fullPage: true });
    await next.click();
    if (shots) await page.screenshot({ path: join(shots, `${label}-capabilities.png`), fullPage: true });
    await page.getByRole('button', { name: 'Next' }).click().catch(() => {});
  });
  await step(`${label}: create the OLT and import its ONUs`, async () => {
    await page.getByRole('button', { name: new RegExp(`^Add ${name}`) }).click();
    await page.getByRole('button', { name: 'Open OLT' }).waitFor({ timeout: 60_000 });
    await page.locator('.st', { hasText: /^Succeeded/ }).first().waitFor({ timeout: 60_000 });
    if (shots) await page.screenshot({ path: join(shots, `${label}-done.png`), fullPage: true });
  });
  return name;
}

// Leave nothing behind: a leftover OLT would become the default on later runs' pages.
async function removeOlt(name, label) {
  await step(`${label}: remove the test OLT and its ONUs through the API`, async () => {
    const created = (await api(`/olts?q=${encodeURIComponent(name)}`, login.access_token)).data?.find((o) => o.name === name);
    if (!created) throw new Error(`OLT ${name} not found`);
    for (const o of (await api(`/onus?olt_id=${created.id}&limit=200`, login.access_token)).data ?? []) await del(`/onus/${o.id}?wait=60`);
    await del(`/olts/${created.id}`);
  });
}

/** A ZTE C320 simulator (simulate-olt --vendor zte): wizard, driver settings, authorize with a ZTE template. */
async function zte(page) {
  const name = await addOltByWizard(page, zteTarget, 'zte', '@fibercore/driver-zte');
  const olt = () => api(`/olts?q=${encodeURIComponent(name)}`, login.access_token).then((r) => r.data.find((o) => o.name === name));
  await step('zte: driver settings drawer refuses an invalid ONU type, then saves a valid one', async () => {
    const o = await olt();
    await page.goto(`${BASE}/olts/${o.id}`); await settle(page);
    await page.getByRole('button', { name: 'Driver settings' }).click();
    await page.locator('#ds-default_onu_type').fill('not a type!');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.locator('.drawer', { hasText: 'driver_settings/default_onu_type: must match' }).waitFor({ timeout: 8000 });
    await page.locator('#ds-default_onu_type').fill('ZTE-F660');
    if (shots) await page.screenshot({ path: join(shots, 'zte-driver-settings.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.locator('.drawer').waitFor({ state: 'detached', timeout: 8000 });
    const saved = (await api(`/olts/${o.id}`, login.access_token)).driver_settings;
    if (saved?.default_onu_type !== 'ZTE-F660') throw new Error(`saved ${JSON.stringify(saved)}`);
  });
  await step('zte: authorize the unconfigured ZTE ONU with a T-CONT profile template', async () => {
    const existing = (await api('/service-templates?limit=200', login.access_token)).data?.find((t) => t.key === 'e2e-zte');
    if (!existing) await post('/service-templates', { key: 'e2e-zte', name: 'E2E ZTE 100M', spec: { technology: 'gpon', olt_profiles: { line: '100M' }, services: [{ name: 'internet', kind: 'internet', vlan: 100, user_vlan: 100 }] } });
    await page.goto(`${BASE}/olts/${(await olt()).id}`); await settle(page);
    await page.getByRole('button', { name: 'Discover ONUs' }).click();
    await page.locator('.st', { hasText: /^Succeeded/ }).first().waitFor({ timeout: 30_000 });
    await page.goto(`${BASE}/unconfigured`); await settle(page);
    await page.getByRole('button', { name: 'Authorize ZTEGC0FFEE10' }).click();
    await page.locator('#az-tpl').selectOption({ label: 'E2E ZTE 100M' });
    await page.getByRole('button', { name: 'Preview commands' }).click();
    await page.locator('.drawer .steps code', { hasText: /onu \d+ type ZTE-F660 sn ZTEGC0FFEE10/ }).waitFor({ timeout: 15_000 });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Authorize', exact: true }).click();
    await page.locator('.drawer .st', { hasText: /^Succeeded/ }).waitFor({ timeout: 30_000 });
    if (shots) await page.screenshot({ path: join(shots, 'zte-authorized.png') });
  });
  await removeOlt(name, 'zte');
}

console.log(`\n${passes.length} passed, ${failures.length} failed`);
console.log(failures.length ? 'CHECKS FAILED' : 'ALL CHECKS PASSED');
process.exit(failures.length ? 1 : 0);

async function field(page) {
  const stamp = Date.now().toString(36);
  await step('network: the documented tree with splitters, ports and down counts', async () => {
    await page.goto(BASE + '/network'); await settle(page);
    await page.locator('.odn-row', { hasText: 'CAB-01/S1' }).first().waitFor({ timeout: 8000 });
    if (!(await page.locator('.odn-row', { hasText: '1 of 4 ports used' }).count()) && !(await page.locator('.odn-row', { hasText: /of 4 ports used/ }).count())) throw new Error('no port usage on the 1:4 splitter');
    if (shots) await page.screenshot({ path: join(shots, 'flow-network-tree.png') });
  });
  await step('network: place an undocumented ONU on a splitter port, then remove it', async () => {
    const before = await page.locator('.plain-list li').count();
    if (!before) throw new Error('no undocumented ONU to place');
    const name = (await page.locator('.plain-list li a').first().textContent()).trim();
    await page.locator('.plain-list li').first().getByRole('button', { name: /^Place / }).click();
    await page.getByLabel('Connected to').selectOption(await page.getByLabel('Connected to').locator('option', { hasText: 'FAT-2/S1' }).first().getAttribute('value'));
    await page.getByLabel('Splitter output port').selectOption({ index: 0 });
    if (shots) await page.screenshot({ path: join(shots, 'flow-network-place.png') });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.locator('.odn-row.onu', { hasText: name }).first().waitFor({ timeout: 8000 });
    await page.getByText('All ONUs placed').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: `Remove ${name} from the tree` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await page.locator('.plain-list li', { hasText: name }).waitFor({ timeout: 8000 });
  });
  await step('network: mismatches list the ONU reporting from another PON port', async () => {
    await page.getByRole('tab', { name: /Mismatches/ }).click();
    await page.locator('table.t tbody tr').first().waitFor({ timeout: 5000 });
  });
  if (placedOnu) await step('ONU fibre path: hops, budget margin, expected and measured Rx', async () => {
    await page.goto(BASE + `/onus/${placedOnu}?tab=path`); await settle(page);
    await page.locator('.fibre-path .hop').nth(2).waitFor({ timeout: 5000 });
    await page.getByText('Expected ONU Rx').waitFor();
    await page.getByText(/B\+ budget margin/).waitFor();
    if (shots) await page.screenshot({ path: join(shots, 'flow-fibre-path.png') });
  });
  await step('map: markers, select one, keyboard zoom in the URL, list view', async () => {
    await page.goto(BASE + '/map'); await settle(page);
    await page.locator('.mk').first().waitFor({ timeout: 8000 });
    await page.waitForURL(/z=\d+/, { timeout: 5000 });
    const z = Number(new URL(page.url()).searchParams.get('z'));
    await page.locator('.map').focus(); await page.keyboard.press('+');
    await page.waitForURL((u) => Number(new URL(u).searchParams.get('z')) === z + 1, { timeout: 5000 });
    await page.locator('.mk.olt').first().click();
    await page.locator('.map-sel', { hasText: 'Harbour-01' }).waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'flow-map.png') });
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await page.getByRole("button", { name: /^Show on map: / }).first().click();
    await page.locator('.map-sel').waitFor({ timeout: 5000 });
  });
  await step('field: find by serial, open, take a fresh reading', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    await signIn(p);
    await p.goto(BASE + '/field'); await settle(p);
    await p.getByLabel('Serial number or customer reference').fill('HWTCA1B2');
    await p.locator('.field-hits a').first().click();
    await p.locator('.rx-value').waitFor({ timeout: 8000 });
    await p.getByRole('button', { name: 'Read again now' }).click();
    await p.getByRole('button', { name: 'Read again now' }).waitFor({ timeout: 35_000 });
    if (!/\d/.test(await p.locator('.rx-value').textContent())) throw new Error('no Rx value after the reading');
    if (shots) await p.screenshot({ path: join(shots, 'flow-field-phone.png'), fullPage: true });
    await ctx.close();
  });
  await step('columns and a shared saved view: show a column, save, select, delete', async () => {
    await page.goto(BASE + '/onus'); await settle(page);
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('button', { name: 'Show Distance' }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('columnheader', { name: 'Distance' }).waitFor({ timeout: 5000 });
    if (!/cols=/.test(page.url())) throw new Error('columns not in the URL');
    await page.getByRole('combobox', { name: 'Signal' }).selectOption('warning,critical');
    await page.getByRole('button', { name: 'Save view' }).click();
    await page.getByLabel('Name').fill(`E2E ${stamp}`);
    await page.getByLabel(/Share with everyone/).check();
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('tab', { name: new RegExp(`E2E ${stamp}`), selected: true }).waitFor({ timeout: 5000 });
    await page.getByRole('tab', { name: 'All' }).click();
    await page.getByRole('tab', { name: new RegExp(`E2E ${stamp}`) }).click();
    await page.waitForURL(/signal_level=warning%2Ccritical|signal_level=warning,critical/, { timeout: 5000 });
    await page.getByRole('button', { name: 'Edit view' }).click();
    await page.locator('.drawer-foot').getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog', { name: /Delete view/ }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('tab', { name: new RegExp(`E2E ${stamp}`) }).waitFor({ state: 'detached', timeout: 5000 });
  });
  await step('language: French, then Arabic right-to-left with no axe violations, then back', async () => {
    await page.goto(BASE + '/account'); await settle(page);
    await page.getByLabel('Language of the interface').selectOption('fr');
    await page.getByRole('link', { name: 'Tableau de bord' }).waitFor({ timeout: 8000 });
    await page.getByLabel('Langue de l\'interface').selectOption('ar');
    await page.waitForFunction(() => document.documentElement.dir === 'rtl', null, { timeout: 8000 });
    await page.goto(BASE + '/network'); await settle(page);
    const box = await page.locator('.sidebar').boundingBox();
    if (!box || box.x < 600) throw new Error(`sidebar not on the right in RTL (x=${box?.x})`);
    const res = await page.evaluate(async (src) => { if (!window.axe) (0, eval)(src); const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }); return out.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`); }, axe);
    if (res.length) throw new Error(res.join(' | '));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) throw new Error(`overflow ${overflow}px in RTL`);
    if (shots) await page.screenshot({ path: join(shots, 'flow-rtl-arabic.png') });
    await page.goto(BASE + '/account'); await settle(page);
    await page.locator('#acc-lang').selectOption('');
    await page.waitForFunction(() => document.documentElement.dir === 'ltr', null, { timeout: 8000 });
  });
  await step('installable app: manifest, icons and a service worker that skips the API', async () => {
    const m = await fetch(BASE + '/manifest.webmanifest');
    if (!m.ok || !/manifest\+json/.test(m.headers.get('content-type') ?? '')) throw new Error(`manifest ${m.status} ${m.headers.get('content-type')}`);
    for (const i of (await m.json()).icons) if (!(await fetch(BASE + i.src)).ok) throw new Error(`icon ${i.src}`);
    const reg = await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return r ? r.scope : null; });
    if (!reg) throw new Error('no service worker registered');
  });
}

async function sso(browser) {
  const stamp = Date.now().toString(36);
  const idp = await startIdp({ clientId: `fc-e2e-${stamp}`, clientSecret: `secret-${stamp}` });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  watch(page, 'sso');
  const name = `E2E SSO ${stamp}`;
  const domain = `e2e-${stamp}.test`;
  try {
    await step('single sign-on: add a provider with a default role, then test it', async () => {
      await signIn(page);
      await page.goto(`${BASE}/admin/sso`); await settle(page);
      await page.getByRole('button', { name: 'Add provider' }).click();
      await page.locator('#idp-name').fill(name);
      await page.locator('#idp-key').fill(`e2e-${stamp}`);
      await page.locator('#idp-issuer').fill(idp.issuer);
      await page.locator('#idp-client').fill(`fc-e2e-${stamp}`);
      await page.locator('#idp-secret').fill(`secret-${stamp}`);
      await page.locator('#idp-domains').fill(domain);
      await page.getByLabel('Create a user at the first sign-in').check();
      await page.locator('#idp-default').selectOption({ label: 'NOC operator' });
      if (shots) await page.screenshot({ path: join(shots, 'sso-provider.png') });
      await page.locator('.drawer-foot').getByRole('button', { name: 'Add provider' }).click();
      await page.getByRole('row', { name: new RegExp(`${name}.*${domain}.*Creates users`) }).waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: `Test ${name}` }).click();
      await page.getByText(new RegExp(`reached ${idp.issuer.replace(/[.]/g, '\\.')}, 1 signing key`)).waitFor({ timeout: 5000 });
    });
    const anon = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const p2 = await anon.newPage();
    watch(p2, 'sso');
    await step('single sign-on: the button on the sign-in page signs a new user in (axe clean)', async () => {
      idp.always({ sub: `e2e-${stamp}`, email: `person@${domain}`, email_verified: true, name: `SSO Person ${stamp}` });
      await p2.goto(`${BASE}/onus`);
      const btn = p2.getByRole('link', { name: `Sign in with ${name}` });
      await btn.waitFor({ timeout: 5000 });
      const res = await p2.evaluate(async (src) => { if (!window.axe) (0, eval)(src); const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }); return out.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`); }, axe);
      if (res.length) throw new Error(`axe: ${res.join(' | ')}`);
      if (shots) await p2.screenshot({ path: join(shots, 'sso-sign-in.png') });
      await btn.click();
      await p2.locator('#main.content').waitFor({ timeout: 10_000 });
      if (new URL(p2.url()).pathname !== '/onus') throw new Error(`landed on ${p2.url()}, not where the sign-in started`);
      await p2.getByText(`SSO Person ${stamp}`).first().waitFor({ timeout: 5000 });
    });
    await step('single sign-on: by email (home-realm discovery), after signing out', async () => {
      await anon.clearCookies();
      await p2.goto(`${BASE}/`);
      await p2.getByRole('button', { name: 'Use single sign-on' }).click();
      await p2.locator('#sso-email').fill(`person@${domain}`);
      await p2.getByRole('button', { name: 'Continue' }).click();
      await p2.locator('#main.content').waitFor({ timeout: 10_000 });
      if (!idp.log.some((l) => l.startsWith('POST /token'))) throw new Error('the provider was never asked for a token');
    });
    await step('single sign-on: a refused sign-in is explained and leaves a clean address', async () => {
      await anon.clearCookies();
      idp.always({ error: 'access_denied' });
      await p2.goto(`${BASE}/`);
      await p2.getByRole('link', { name: `Sign in with ${name}` }).click();
      await p2.getByText('The sign-in was cancelled at the identity provider.').waitFor({ timeout: 10_000 });
      if (new URL(p2.url()).search) throw new Error(`address still has ${new URL(p2.url()).search}`);
    });
    await anon.close();
    await step('single sign-on: delete the provider (type its short name)', async () => {
      await page.goto(`${BASE}/admin/sso`); await settle(page);
      await page.getByRole('row', { name: new RegExp(`${name}.*\\b1\\b`) }).waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: `Delete ${name}` }).click();
      await page.getByRole('dialog').getByRole('textbox').fill(`e2e-${stamp}`);
      await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await page.getByText('Identity provider deleted.').waitFor({ timeout: 5000 });
    });
  } finally { await ctx.close(); await idp.stop(); }
}

async function del(path) {
  const r = await fetch(`${BASE}/api/v1${path}`, { method: 'DELETE', headers: { authorization: `Bearer ${login.access_token}` } });
  if (!r.ok) throw new Error(`DELETE ${path}: ${r.status} ${await r.text()}`);
}

async function post(path, body) {
  const r = await fetch(`${BASE}/api/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${login.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
}

async function plant(page) {
  const stamp = Date.now().toString(36).toUpperCase();
  const sn = (i) => `E2E${stamp.slice(-1)}${(Date.now() % 1e7).toString(16).toUpperCase().padStart(7, '0')}${i}`.slice(0, 12);
  await step('stock: add a warehouse and a technician', async () => {
    await page.goto(BASE + '/stock?tab=warehouses'); await settle(page);
    await page.getByRole('button', { name: 'Add warehouse' }).click();
    await page.getByLabel('Name').fill(`E2E store ${stamp}`);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('link', { name: `E2E store ${stamp}` }).waitFor({ timeout: 5000 });
    await page.goto(BASE + '/stock?tab=technicians'); await settle(page);
    await page.getByRole('button', { name: 'Add technician' }).click();
    await page.getByLabel('Name').fill(`E2E tech ${stamp}`);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('cell', { name: `E2E tech ${stamp}` }).waitFor({ timeout: 5000 });
  });
  const serials = [sn(1), sn(2)];
  await step('stock: receive two scanned serials and a quantity', async () => {
    await page.goto(BASE + '/stock'); await settle(page);
    await page.getByRole('button', { name: 'Receive stock' }).click();
    let d = page.getByRole('dialog');
    await page.locator('#rcv-wh').selectOption({ label: `E2E store ${stamp}` });
    await d.getByLabel('Type').selectOption('sfp');
    await d.getByLabel('SKU').fill('GPON-C+');
    await d.getByLabel('Serial numbers').fill(`${serials[0]}\n${serials[1]}\n${serials[0]}`);
    const why = await page.locator('#rcv-form').evaluate(() => document.querySelector('.drawer-foot .btn.primary')?.getAttribute('title'));
    if (!/twice/.test(why ?? '')) throw new Error(`duplicate not flagged: ${why}`);
    await d.getByLabel('Serial numbers').fill(serials.join('\n'));
    await d.getByLabel('Delivery note or PO').fill(`DN-${stamp}`);
    await page.locator('.drawer-foot').getByRole('button', { name: 'Receive' }).click();
    await page.getByText('2 items received.').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Receive stock' }).click();
    d = page.getByRole('dialog');
    await page.locator('#rcv-wh').selectOption({ label: `E2E store ${stamp}` });
    await d.getByLabel('Type').selectOption('connector');
    await d.getByLabel('SKU').fill(`SC-${stamp}`);
    await page.locator('#rcv-qty').fill('50');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Receive' }).click();
    await page.getByText('1 item received.').waitFor({ timeout: 5000 });
  });
  await step('stock: issue a serialised item to the technician; its history shows both movements', async () => {
    await page.goto(BASE + `/stock?q=${serials[0]}`); await settle(page);
    await page.getByRole('button', { name: `Move ${serials[0]}` }).click();
    let d = page.getByRole('dialog');
    await d.getByLabel('Issue to technician').check();
    await d.getByLabel('Technician', { exact: true }).selectOption({ label: `E2E tech ${stamp}` });
    await page.locator('.drawer-foot').getByRole('button', { name: 'Issue to technician' }).click();
    await page.getByText('Issue to technician: done.').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'GPON-C+' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByText(`E2E store ${stamp} → E2E tech ${stamp}`).waitFor({ timeout: 5000 });
    await dlg.getByText(`DN-${stamp}`).waitFor();
    if (shots) await page.screenshot({ path: join(shots, 'flow-stock-history.png') });
    await dlg.getByRole('button', { name: 'Close' }).last().click();
    await page.goto(BASE + `/stock?q=SC-${stamp}`); await settle(page);
    await page.getByRole('button', { name: `Move SC-${stamp}` }).click();
    d = page.getByRole('dialog');
    await d.getByLabel('Issue to technician').check();
    await d.getByLabel('Technician', { exact: true }).selectOption({ label: `E2E tech ${stamp}` });
    await page.locator('#mv-qty').fill('12');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Issue to technician' }).click();
    await page.getByText('Issue to technician: done.').waitFor({ timeout: 5000 });
    const rows = await page.locator('tbody tr').count();
    if (rows !== 2) throw new Error(`expected the store row and the technician row, got ${rows}`);
    if (shots) await page.screenshot({ path: join(shots, 'flow-stock-items.png') });
  });
  // Plant: an ODF and a closure joined by a feeder, a drop cable out of the closure.
  const odf = await post('/odn/nodes', { kind: 'odf', code: `ODF-${stamp}`, name: 'E2E central office' });
  const clo = await post('/odn/nodes', { kind: 'closure', code: `CLO-${stamp}` });
  const cables = [];
  cables.push(await post('/odn/cables', { code: `F-${stamp}`, cable_role: 'feeder', fiber_count: 12, length_m: 1800, a_node_id: odf.id, b_node_id: clo.id }));
  cables.push(await post('/odn/cables', { code: `D-${stamp}`, cable_role: 'distribution', fiber_count: 12, length_m: 400, a_node_id: clo.id }));
  await step('plant: add ports to the ODF and terminate a fibre and a PON port on one', async () => {
    await page.goto(BASE + `/network?tab=plant&node=${odf.id}`); await settle(page);
    await page.getByRole('button', { name: 'Add ports' }).click();
    await page.getByLabel('Number of ports').fill('12');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Add ports' }).click();
    await page.getByText('12 ports added.').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /^Port 1:/ }).click();
    await page.getByLabel('Outside-plant fibre').selectOption({ label: `F-${stamp} · 1 (blue)` });
    if (olt) {
      await page.getByLabel('Patched to OLT').selectOption(olt.id);
      await page.locator('#po-pon option').nth(1).waitFor({ state: 'attached', timeout: 5000 });
      await page.locator('#po-pon').selectOption({ index: 1 });
    }
    await page.getByLabel('Label').fill('E2E feeder 1');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: /^Port 1:.*E2E feeder 1/ }).waitFor({ timeout: 5000 });
    if (shots) await page.screenshot({ path: join(shots, 'flow-plant-panel.png') });
  });
  await step('plant: record a splice in the closure and trace the fibre to the ODF port', async () => {
    await page.goto(BASE + `/network?tab=plant&node=${clo.id}`); await settle(page);
    await page.getByRole('button', { name: 'Record splice' }).click();
    await page.getByLabel('Fibre', { exact: true }).selectOption({ label: `F-${stamp} · 1 (blue) · used` });
    await page.getByLabel('Spliced to').selectOption({ label: `D-${stamp} · 5 (slate)` });
    await page.getByLabel('Measured loss (dB)').fill('0.04');
    await page.locator('.drawer-foot').getByRole('button', { name: 'Save' }).click();
    await page.getByText('Splice recorded.').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Trace' }).first().click();
    const dlg = page.getByRole('dialog');
    await dlg.getByText(`ODF-${stamp} · Panel 1, port 1`).waitFor({ timeout: 5000 });
    await dlg.getByText('Cable end not placed').waitFor();
    await dlg.getByText(/2\.20 km, 1 splice,/).waitFor();
    if (shots) await page.screenshot({ path: join(shots, 'flow-plant-trace.png') });
    await dlg.getByRole('button', { name: 'Close' }).last().click();
  });
  // Leave no patch behind: the OLT port must be free for the next run.
  for (const c of cables) await fetch(`${BASE}/api/v1/odn/cables/${c.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${login.access_token}` } });
  for (const n of [odf, clo]) await fetch(`${BASE}/api/v1/odn/nodes/${n.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${login.access_token}` } });
}
