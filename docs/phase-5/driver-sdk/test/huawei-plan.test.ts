import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHuaweiLifecycle } from '../src/reference-huawei.ts';
import { KeyedMutex, MemoryExecutionStore, PlanExecutor } from '../src/executor.ts';
import { CliEngine } from '../src/cli-session.ts';
import { CliActionRunner } from '../src/runner.ts';
import { huaweiDialect } from '../src/dialects.ts';
import { ScriptedDevice } from '../src/simulator.ts';
import type { OnuConfigSnapshot, PlanningContext, ProvisionIntent } from '../src/types.ts';
import { DriverError } from '../src/types.ts';

/** Allocator stub: lowest free value per (kind, scope), like prov.resource_allocation. */
function planningContext(): PlanningContext {
  const used = new Map<string, Set<number>>();
  return {
    olt_id: 'olt-1',
    known: {},
    async allocate(kind, scope, preferred) {
      const key = `${kind}:${scope}`;
      const set = used.get(key) ?? new Set<number>();
      used.set(key, set);
      let v = preferred ?? (kind === 'service_port' ? 100 : 0);
      if (preferred !== undefined && set.has(preferred)) throw new DriverError('resource_exhausted', `${kind} ${preferred} in use`);
      while (set.has(v)) v++;
      set.add(v);
      return v;
    },
  };
}

const intent: ProvisionIntent = {
  target: { pon: { frame: 0, slot: 1, port: 0 }, serial: 'hwtc1a2b3c4d' },
  auth: { method: 'sn' },
  description: 'Cust 1042',
  service: {
    line_profile: 'FTTH_LINE',
    service_profile: 'FTTH_SRV',
    flows: [
      { name: 'internet', mode: 'routing', svlan: 100, cvlan: 100, gemport: 1 },
      { name: 'voip', mode: 'routing', svlan: 200, cvlan: 200, gemport: 2 },
    ],
  },
};

function prompt(mode: string): string {
  if (mode === 'privileged') return 'OLT#';
  if (mode === 'config') return 'OLT(config)#';
  const m = /^interface gpon (\d+)\/(\d+)$/.exec(mode);
  return m ? `OLT(config-if-gpon-${m[1]}/${m[2]})#` : 'OLT>';
}

function device(failServicePort?: string) {
  return new ScriptedDevice({
    mode: 'privileged',
    prompt,
    handle(line, mode) {
      if (line === 'config') return { mode: 'config' };
      const ifm = /^interface gpon (\d+\/\d+)$/.exec(line);
      if (ifm) return { mode: `interface gpon ${ifm[1]}` };
      if (line === 'quit') return { mode: mode.startsWith('interface') ? 'config' : 'privileged' };
      if (line.startsWith('ont add')) return { output: '  Number of ONTs that can be added: 1, success: 1\n  PortID :0, ONTID :0' };
      if (line.startsWith('ont delete')) return { confirm: { prompt: '  Are you sure to release the ONT? (y/n)[n]:', yes: { output: '  Number of ONTs that can be deleted: 1, success: 1' }, no: { output: '' } } };
      if (failServicePort && line.startsWith(`service-port ${failServicePort}`)) return { output: '  Failure: The VLAN does not exist' };
      if (line.startsWith('service-port') || line.startsWith('undo service-port')) return { output: '' };
      return { output: "  % Unknown command, the error locates at '^'" };
    },
  });
}

test('plan has typed commands, a compensation per step and an expect block', async () => {
  const lc = createHuaweiLifecycle(async () => ({ exists: false, flows: [] }));
  const plan = await lc.planProvision(intent, planningContext());
  assert.deepEqual(plan.steps.map((s) => s.id), ['ont.add', 'service_port.internet', 'service_port.voip']);
  assert.equal(
    plan.steps[0]!.action.type === 'cli' && plan.steps[0]!.action.commands[0]!.text,
    'ont add 0 0 sn-auth HWTC1A2B3C4D omci ont-lineprofile-name FTTH_LINE ont-srvprofile-name FTTH_SRV desc "Cust 1042"',
  );
  assert.ok(plan.steps.every((s) => s.compensation));
  assert.deepEqual(plan.allocations.map((a) => `${a.kind}=${a.value}`), ['onu_id=0', 'service_port=100', 'service_port=101']);
  assert.equal(plan.expect?.serial, 'HWTC1A2B3C4D');
});

test('injection through the description is rejected before any plan exists', async () => {
  const lc = createHuaweiLifecycle(async () => ({ exists: false, flows: [] }));
  await assert.rejects(lc.planProvision({ ...intent, description: 'x"\nont delete 0 all' }, planningContext()), (e: unknown) => e instanceof DriverError && e.code === 'invalid_parameter');
});

test('end to end: provision over the simulated CLI and verify', async () => {
  const dev = device();
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const good: OnuConfigSnapshot = { exists: true, serial: 'HWTC1A2B3C4D', line_profile: 'FTTH_LINE', service_profile: 'FTTH_SRV', flows: [{ svlan: 100, cvlan: 100, gemport: 1 }, { svlan: 200, cvlan: 200, gemport: 2 }], online: false };
  const lc = createHuaweiLifecycle(async () => good);
  const plan = await lc.planProvision(intent, planningContext());
  const exec = new PlanExecutor({ runner: new CliActionRunner(cli), store: new MemoryExecutionStore(), lock: new KeyedMutex() });
  const r = await exec.execute(plan, { job_id: 'e2e-1', verify: () => lc.readOnuConfig(intent.target as never) });
  assert.equal(r.status, 'succeeded'); // offline allowed for provisioning
  assert.deepEqual(dev.received, [
    'config',
    'interface gpon 0/1',
    'ont add 0 0 sn-auth HWTC1A2B3C4D omci ont-lineprofile-name FTTH_LINE ont-srvprofile-name FTTH_SRV desc "Cust 1042"',
    'quit',
    'service-port 100 vlan 100 gpon 0/1/0 ont 0 gemport 1 multi-service user-vlan 100 tag-transform translate',
    'service-port 101 vlan 200 gpon 0/1/0 ont 0 gemport 2 multi-service user-vlan 200 tag-transform translate',
  ]);
});

test('end to end: device rejection mid-plan rolls back on the device', async () => {
  const dev = device('101');
  const cli = new CliEngine(dev, huaweiDialect, { default_timeout_ms: 2000 });
  await cli.ready();
  const lc = createHuaweiLifecycle(async () => ({ exists: false, flows: [] }));
  const plan = await lc.planProvision(intent, planningContext());
  const exec = new PlanExecutor({ runner: new CliActionRunner(cli), store: new MemoryExecutionStore(), lock: new KeyedMutex() });
  const r = await exec.execute(plan, { job_id: 'e2e-2' });
  assert.equal(r.status, 'rolled_back');
  assert.equal(r.drift, false);
  assert.deepEqual(dev.received.slice(-5), [
    'service-port 101 vlan 200 gpon 0/1/0 ont 0 gemport 2 multi-service user-vlan 200 tag-transform translate',
    'undo service-port 101',
    'undo service-port 100',
    'interface gpon 0/1',
    'ont delete 0 0',
  ]);
});

test('unsupported features fail clearly instead of guessing', async () => {
  const lc = createHuaweiLifecycle(async () => ({ exists: false, flows: [] }));
  await assert.rejects(lc.planAction({ pon: { frame: 0, slot: 1, port: 0 }, onu_id: 1, serial: 'HWTC1A2B3C4D' }, 'factory_reset', planningContext()), /not implemented/);
  await assert.rejects(lc.planProvision({ ...intent, service: { ...intent.service, flows: [{ name: 'iptv', mode: 'bridging', svlan: 300 }] } }, planningContext()), /needs a user VLAN/);
});
