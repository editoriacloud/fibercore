import { inventoryModule } from './inventory/index.ts';
import { auditModule } from './audit/index.ts';
import { iamModule } from './iam/index.ts';
import { jobsModule } from './jobs/index.ts';
import { driversModule } from './drivers/index.ts';
import { provisioningModule } from './provisioning/index.ts';
import { telemetryModule } from './telemetry/index.ts';
import { faultsModule } from './faults/index.ts';
import { configModule } from './config/index.ts';
import { webhooksModule } from './webhooks/index.ts';
import { odnModule } from './odn/index.ts';
import { searchModule, reportsModule } from './reports/index.ts';
import { collectorModule } from './collector/index.ts';
import { apiDocsModule } from './apidocs/index.ts';
/**
 * Installed modules, in dependency order. Phase 8 adds one at a time
 * (FC-P7-001 §15): iam, audit, inventory, jobs, drivers, provisioning,
 * faults, telemetry, config, webhooks, odn, search, reports, collector;
 * then apidocs (the API document and Swagger UI, FC-P10-001).
 */
import type { FcModule } from '../platform/modules.ts';

export const MODULES: readonly FcModule[] = [iamModule, auditModule, inventoryModule, jobsModule, driversModule, provisioningModule, faultsModule, telemetryModule, configModule, webhooksModule, odnModule, searchModule, reportsModule, collectorModule, apiDocsModule];
