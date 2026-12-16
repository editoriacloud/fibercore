import { inventoryModule } from './inventory/index.ts';
import { auditModule } from './audit/index.ts';
import { iamModule } from './iam/index.ts';
import { jobsModule } from './jobs/index.ts';
import { driversModule } from './drivers/index.ts';
import { provisioningModule } from './provisioning/index.ts';
import { telemetryModule } from './telemetry/index.ts';
import { faultsModule } from './faults/index.ts';
/**
 * Installed modules, in dependency order. Phase 8 adds one at a time
 * (FC-P7-001 §15): iam, audit, inventory, drivers, provisioning, ...
 */
import type { FcModule } from '../platform/modules.ts';

export const MODULES: readonly FcModule[] = [iamModule, auditModule, inventoryModule, jobsModule, driversModule, provisioningModule, faultsModule, telemetryModule];
