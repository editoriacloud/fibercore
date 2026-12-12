/**
 * ActionRunner over a CLI engine: how the core executes `cli` plan actions.
 * SNMP and driver-op actions are routed to their own runners by the core.
 */

import type { ActionRunner } from './executor.ts';
import type { CliEngine } from './cli-session.ts';
import type { PlanAction } from './types.ts';
import { DriverError } from './types.ts';

export class CliActionRunner implements ActionRunner {
  private readonly engine: CliEngine;

  constructor(engine: CliEngine) {
    this.engine = engine;
  }

  async run(_oltId: string, action: PlanAction, signal: AbortSignal): Promise<string> {
    if (action.type !== 'cli') throw new DriverError('unsupported', `CliActionRunner cannot run ${action.type} actions`, { retryable: false });
    const outputs: string[] = [];
    for (const command of action.commands) {
      if (signal.aborted) throw new DriverError('timeout', 'job cancelled', { retryable: false });
      outputs.push(await this.engine.run(command, { mode: action.mode, confirm: action.confirm }));
    }
    return outputs.join('\n');
  }
}
