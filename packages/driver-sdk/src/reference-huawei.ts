/**
 * Reference Huawei GPON planner: how a driver turns a vendor-neutral intent
 * into a Plan. It shows the patterns every driver follows (allocation,
 * typed tokens, a compensation for each step, an `expect` block for verify);
 * it is not the full Huawei driver, which is built in Phase 8.
 *
 * ILLUSTRATIVE COMMANDS: syntax follows Huawei MA56xx/MA58xx documentation
 * (`ont add ... sn-auth ... omci ont-lineprofile-name ...`,
 * `service-port ... gemport ... multi-service user-vlan ...`). Exact forms
 * per firmware are pinned by golden fixtures before certification.
 */

import type { LifecycleFacet, OnuAction, OnuConfigSnapshot, OnuTarget, Plan, PlanningContext, PlanStep, ProvisionIntent } from './types.ts';
import { DriverError } from './types.ts';
import { cmd, description, ident, int, serial, vlan } from './tokens.ts';
import { huaweiMode } from './dialects.ts';

const ONU_ID_MAX = 127; // GPON: 0..127 per PON on most MA5800 boards.

function ponKey(t: { pon: { frame: number; slot: number; port: number } }): string {
  return `${t.pon.frame}/${t.pon.slot}/${t.pon.port}`;
}

export function createHuaweiLifecycle(readOnuConfig: (t: OnuTarget) => Promise<OnuConfigSnapshot>): LifecycleFacet {
  return {
    readOnuConfig,

    async planProvision(intent: ProvisionIntent, ctx: PlanningContext): Promise<Plan> {
      const { pon } = intent.target;
      const frame = int(pon.frame, 0, 7, 'frame');
      const slot = int(pon.slot, 0, 31, 'slot');
      const port = int(pon.port, 0, 15, 'port');
      const sn = serial(intent.target.serial);
      const ifMode = huaweiMode.gpon(pon.frame, pon.slot);

      if (intent.auth.method !== 'sn') {
        throw new DriverError('unsupported', `reference planner supports sn auth only, got ${intent.auth.method}`, { retryable: false });
      }
      if (!intent.service.line_profile || !intent.service.service_profile) {
        throw new DriverError('invalid_parameter', 'Huawei provisioning needs line and service profiles', { retryable: false });
      }
      const lp = ident(intent.service.line_profile, 'line_profile');
      const sp = ident(intent.service.service_profile, 'service_profile');

      const onuIdValue = await ctx.allocate('onu_id', ponKey(intent.target), intent.target.onu_id);
      const onuId = int(onuIdValue, 0, ONU_ID_MAX, 'onu_id');
      const allocations = [{ kind: 'onu_id', scope_key: ponKey(intent.target), value: onuIdValue }];

      const desc = intent.description !== undefined ? description(intent.description) : null;
      const steps: PlanStep[] = [
        {
          id: 'ont.add',
          description: `Register ONU ${sn.text} as ${ponKey(intent.target)}:${onuIdValue}`,
          action: {
            type: 'cli',
            mode: ifMode,
            commands: [
              desc
                ? cmd`ont add ${port} ${onuId} sn-auth ${sn} omci ont-lineprofile-name ${lp} ont-srvprofile-name ${sp} desc ${desc}`
                : cmd`ont add ${port} ${onuId} sn-auth ${sn} omci ont-lineprofile-name ${lp} ont-srvprofile-name ${sp}`,
            ],
          },
          compensation: { type: 'cli', mode: ifMode, commands: [cmd`ont delete ${port} ${onuId}`], confirm: 'yes' },
          // Re-running "ont add" for an existing ONU fails, so it is not idempotent.
          idempotent: false,
        },
      ];

      for (const flow of intent.service.flows) {
        const gem = int(flow.gemport ?? 1, 0, 1023, 'gemport');
        const idx = await ctx.allocate('service_port', 'olt', undefined);
        allocations.push({ kind: 'service_port', scope_key: 'olt', value: idx });
        const sidx = int(idx, 0, 65535, 'service_port');
        const sv = vlan(flow.svlan);
        if (flow.cvlan === undefined) {
          // Untagged UNI handling differs per firmware; left to the full driver.
          throw new DriverError('unsupported', `flow ${flow.name}: reference planner needs a user VLAN (cvlan)`, { retryable: false });
        }
        const command = cmd`service-port ${sidx} vlan ${sv} gpon ${frame}/${slot}/${port} ont ${onuId} gemport ${gem} multi-service user-vlan ${vlan(flow.cvlan)} tag-transform translate`;
        steps.push({
          id: `service_port.${flow.name}`,
          description: `Service port ${idx} for ${flow.name} (VLAN ${flow.svlan})`,
          action: { type: 'cli', mode: huaweiMode.config, commands: [command] },
          compensation: { type: 'cli', mode: huaweiMode.config, commands: [cmd`undo service-port ${sidx}`] },
          idempotent: false,
        });
      }

      return {
        kind: 'onu.provision',
        olt_id: ctx.olt_id,
        steps,
        allocations,
        expect: {
          exists: true,
          serial: sn.text,
          line_profile: intent.service.line_profile,
          service_profile: intent.service.service_profile,
          flows: intent.service.flows.map((f) => ({ svlan: f.svlan, cvlan: f.cvlan, gemport: f.gemport ?? 1 })),
        },
        allow_offline: true,
      };
    },

    async planDelete(target: OnuTarget, ctx: PlanningContext): Promise<Plan> {
      const port = int(target.pon.port, 0, 15, 'port');
      const onuId = int(target.onu_id, 0, ONU_ID_MAX, 'onu_id');
      const frame = int(target.pon.frame, 0, 7, 'frame');
      const slot = int(target.pon.slot, 0, 31, 'slot');
      return {
        kind: 'onu.delete',
        olt_id: ctx.olt_id,
        steps: [
          {
            id: 'service_ports.delete',
            description: 'Remove service ports of the ONU',
            action: { type: 'cli', mode: huaweiMode.config, commands: [cmd`undo service-port port ${frame}/${slot}/${port} ont ${onuId}`], confirm: 'yes' },
            idempotent: true,
          },
          {
            id: 'ont.delete',
            description: `Delete ONU ${ponKey(target)}:${target.onu_id}`,
            action: { type: 'cli', mode: huaweiMode.gpon(target.pon.frame, target.pon.slot), commands: [cmd`ont delete ${port} ${onuId}`], confirm: 'yes' },
            idempotent: true,
          },
        ],
        allocations: [],
        expect: { exists: false },
      };
    },

    async planAction(target: OnuTarget, action: OnuAction, ctx: PlanningContext): Promise<Plan> {
      const port = int(target.pon.port, 0, 15, 'port');
      const onuId = int(target.onu_id, 0, ONU_ID_MAX, 'onu_id');
      const mode = huaweiMode.gpon(target.pon.frame, target.pon.slot);
      const activate = cmd`ont activate ${port} ${onuId}`;
      const deactivate = cmd`ont deactivate ${port} ${onuId}`;
      const base = { olt_id: ctx.olt_id, allocations: [] };
      switch (action) {
        case 'enable':
          return { ...base, kind: 'onu.enable', expect: { admin_up: true }, steps: [{ id: 'ont.activate', description: 'Enable ONU', action: { type: 'cli', mode, commands: [activate] }, compensation: { type: 'cli', mode, commands: [deactivate] }, idempotent: true }] };
        case 'disable':
          return { ...base, kind: 'onu.disable', expect: { admin_up: false }, steps: [{ id: 'ont.deactivate', description: 'Disable ONU', action: { type: 'cli', mode, commands: [deactivate] }, compensation: { type: 'cli', mode, commands: [activate] }, idempotent: true }] };
        case 'reboot':
          return { ...base, kind: 'onu.reboot', allow_offline: true, steps: [{ id: 'ont.reset', description: 'Reboot ONU', action: { type: 'cli', mode, commands: [cmd`ont reset ${port} ${onuId}`], confirm: 'yes' }, idempotent: true }] };
        case 'factory_reset':
          // Not declared in the reference capabilities until confirmed on fixtures.
          throw new DriverError('unsupported', 'factory reset is not implemented in the reference planner', { retryable: false });
      }
    },
  };
}
