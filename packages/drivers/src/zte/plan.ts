/**
 * ZTE ZXA10 GPON planner: vendor-neutral intents → Plans of CLI steps.
 *
 * ILLUSTRATIVE COMMANDS (ZXA10 C300/C320 V2.x and C600 documentation):
 *   interface gpon-olt_R/S/P   onu N type <onu-type> sn <serial>     |  no onu N
 *   interface gpon-onu_R/S/P:N description, tcont, gemport, service-port
 *   pon-onu-mng gpon-onu_R/S/P:N   service …, vlan port eth_0/U …, reboot
 * Exact forms per firmware are pinned by golden fixtures before a family is
 * certified.
 *
 * Template mapping (D157): the template's line profile names the T-CONT
 * bandwidth profile; ZTE has no service profile, so it is not used. The ONU
 * type comes from the intent (the ONU model, D156) or the OLT's
 * `default_onu_type` driver setting.
 */
import {
  cmd, description, DriverError, ident, int, serial, vlan, zteName,
  type LifecycleFacet, type SafeCommand, type OnuAction, type OnuConfigSnapshot, type OnuTarget, type Plan, type PlanningContext, type PlanStep, type PonRef, type ProvisionIntent,
} from '../../../driver-sdk/src/index.ts';
import { vendorSerial } from '../../../driver-sdk/src/index.ts';

export const ZTE_ONU_ID = { min: 1, max: 128 } as const;

/** Interface naming per family: C300/C320 `gpon-olt_1/1/1`, C600 `gpon_olt-1/1/1` (D155). */
export interface ZteNaming { readonly olt: 'gpon-olt_' | 'gpon_olt-'; readonly onu: 'gpon-onu_' | 'gpon_onu-' }
export const ZTE_NAMING: Record<'c300' | 'c600', ZteNaming> = {
  c300: { olt: 'gpon-olt_', onu: 'gpon-onu_' },
  c600: { olt: 'gpon_olt-', onu: 'gpon_onu-' },
};

export function zteNames(n: ZteNaming) {
  const fsp = (p: PonRef) => `${p.frame}/${p.slot}/${p.port}`;
  return {
    olt: (p: PonRef) => `${n.olt}${fsp(p)}`,
    onu: (p: PonRef, id: number) => `${n.onu}${fsp(p)}:${id}`,
    /** Logical CLI modes (dialect.transition validates the names). */
    oltMode: (p: PonRef) => `interface ${n.olt}${fsp(p)}`,
    onuMode: (p: PonRef, id: number) => `interface ${n.onu}${fsp(p)}:${id}`,
    mngMode: (p: PonRef, id: number) => `pon-onu-mng ${n.onu}${fsp(p)}:${id}`,
  };
}

const ponKey = (p: PonRef) => `${p.frame}/${p.slot}/${p.port}`;
const onuIdToken = (v: number) => int(v, ZTE_ONU_ID.min, ZTE_ONU_ID.max, 'onu_id');

export function createZteLifecycle(naming: ZteNaming, readOnuConfig: (t: OnuTarget) => Promise<OnuConfigSnapshot>, defaults: { onu_type?: string } = {}): LifecycleFacet {
  const names = zteNames(naming);
  return {
    readOnuConfig,

    async planProvision(intent: ProvisionIntent, ctx: PlanningContext): Promise<Plan> {
      const { pon } = intent.target;
      if (intent.auth.method !== 'sn') throw new DriverError('unsupported', `ZTE provisioning supports serial-number authentication; got ${intent.auth.method}`, { retryable: false });
      const typeName = intent.onu_type ?? defaults.onu_type;
      if (!typeName) {
        throw new DriverError('invalid_parameter', 'ZTE registers an ONU with its ONU type. Give the ONU a model that has a ZTE ONU type, or set the OLT\'s default_onu_type driver setting.', { retryable: false });
      }
      if (!intent.service.line_profile) {
        throw new DriverError('invalid_parameter', 'ZTE provisioning needs a T-CONT profile: set the template\'s line profile to the name of a T-CONT profile on the OLT.', { retryable: false });
      }
      const type = ident(typeName, 'onu_type');
      const tcontProfile = ident(intent.service.line_profile, 'tcont_profile');
      const sn = serial(vendorSerial(intent.target.serial));
      zteName(names.olt(pon)); // validates the PON address before anything is reserved

      const idValue = await ctx.allocate('onu_id', ponKey(pon), intent.target.onu_id);
      const id = onuIdToken(idValue);
      const allocations = [{ kind: 'onu_id', scope_key: ponKey(pon), value: idValue }];
      const oltMode = names.oltMode(pon), onuMode = names.onuMode(pon, idValue), mngMode = names.mngMode(pon, idValue);

      const ifCommands: SafeCommand[] = intent.description ? [cmd`description ${description(intent.description)}`] : [];
      const mngCommands: SafeCommand[] = [];
      const tconts = new Set<number>();
      const flows = intent.service.flows.map((f, i) => {
        if (f.cvlan === undefined) throw new DriverError('unsupported', `flow ${f.name}: ZTE provisioning needs a user VLAN (cvlan)`, { retryable: false });
        return { ...f, cvlan: f.cvlan, gemport: f.gemport ?? i + 1, tcont: f.tcont ?? 1, index: i + 1 };
      });
      for (const f of flows) {
        const t = int(f.tcont, 1, 8, 'tcont'), g = int(f.gemport, 1, 32, 'gemport');
        if (!tconts.has(f.tcont)) { tconts.add(f.tcont); ifCommands.push(cmd`tcont ${t} profile ${tcontProfile}`); }
        ifCommands.push(cmd`gemport ${g} tcont ${t}`);
        ifCommands.push(cmd`service-port ${int(f.index, 1, 128, 'service_port')} vport ${g} user-vlan ${vlan(f.cvlan)} vlan ${vlan(f.svlan)}`);
        mngCommands.push(cmd`service ${ident(f.name, 'flow name', 32)} gemport ${g} vlan ${vlan(f.cvlan)}`);
        for (const u of f.uni_ports ?? [1]) mngCommands.push(cmd`vlan port eth_0/${int(u, 1, 8, 'uni_port')} mode tag vlan ${vlan(f.cvlan)}`);
      }

      const steps: PlanStep[] = [
        {
          id: 'onu.add',
          description: `Register ONU ${sn.text} (${typeName}) as ${names.onu(pon, idValue)}`,
          action: { type: 'cli', mode: oltMode, commands: [cmd`onu ${id} type ${type} sn ${sn}`] },
          // Removing the ONU also removes everything configured under it, so this one undo covers the later steps.
          compensation: { type: 'cli', mode: oltMode, commands: [cmd`no onu ${id}`] },
          idempotent: false,
        },
      ];
      if (ifCommands.length) steps.push({ id: 'onu.interface', description: 'T-CONT, GEM ports and service ports', action: { type: 'cli', mode: onuMode, commands: ifCommands }, idempotent: false });
      if (mngCommands.length) steps.push({ id: 'onu.services', description: 'ONU services and UNI VLANs (OMCI)', action: { type: 'cli', mode: mngMode, commands: mngCommands }, idempotent: true });

      return {
        kind: 'onu.provision', olt_id: ctx.olt_id, steps, allocations,
        expect: { exists: true, serial: sn.text, line_profile: intent.service.line_profile, flows: flows.map((f) => ({ svlan: f.svlan, cvlan: f.cvlan, gemport: f.gemport })) },
        allow_offline: true,
      };
    },

    async planDelete(target: OnuTarget, ctx: PlanningContext): Promise<Plan> {
      const id = onuIdToken(target.onu_id);
      return {
        kind: 'onu.delete', olt_id: ctx.olt_id, allocations: [], expect: { exists: false },
        steps: [{ id: 'onu.delete', description: `Delete ONU ${names.onu(target.pon, target.onu_id)}`, action: { type: 'cli', mode: names.oltMode(target.pon), commands: [cmd`no onu ${id}`] }, idempotent: true }],
      };
    },

    async planAction(target: OnuTarget, action: OnuAction, ctx: PlanningContext): Promise<Plan> {
      onuIdToken(target.onu_id);
      const onuMode = names.onuMode(target.pon, target.onu_id);
      const up = cmd`no shutdown`, down = cmd`shutdown`;
      const base = { olt_id: ctx.olt_id, allocations: [] };
      switch (action) {
        case 'enable':
          return { ...base, kind: 'onu.enable', expect: { admin_up: true }, steps: [{ id: 'onu.enable', description: 'Enable ONU', action: { type: 'cli', mode: onuMode, commands: [up] }, compensation: { type: 'cli', mode: onuMode, commands: [down] }, idempotent: true }] };
        case 'disable':
          return { ...base, kind: 'onu.disable', expect: { admin_up: false }, steps: [{ id: 'onu.disable', description: 'Disable ONU', action: { type: 'cli', mode: onuMode, commands: [down] }, compensation: { type: 'cli', mode: onuMode, commands: [up] }, idempotent: true }] };
        case 'reboot':
          return { ...base, kind: 'onu.reboot', allow_offline: true, steps: [{ id: 'onu.reboot', description: 'Reboot ONU', action: { type: 'cli', mode: names.mngMode(target.pon, target.onu_id), commands: [cmd`reboot`], confirm: 'yes' }, idempotent: true }] };
        case 'factory_reset':
          throw new DriverError('unsupported', 'Factory reset is not implemented for ZTE yet.', { retryable: false });
      }
    },
  };
}
