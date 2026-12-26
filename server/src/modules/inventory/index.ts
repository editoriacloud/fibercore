/**
 * Module 4: inventory (FC-P8-004). Sites and regions, encrypted credential
 * sets, OLTs with their boards, ports and SFPs, the ONU model catalogue,
 * ONU records, and stock: technicians, warehouses and the movement ledger. Device I/O (test connection, detect, sync) arrives with the
 * driver runtime (module 5), which calls applyInventorySnapshot(),
 * openCredential() and setOnuOperState() from here.
 */
import type { FcModule } from '../../platform/modules.ts';
import { Cursors } from '../../platform/pagination.ts';
import { credentialRoutes, SEALED_CREDENTIALS } from './credentials.ts';
import { modelRoutes, syncBuiltinModels } from './models.ts';
import { oltRoutes } from './olts.ts';
import { onuRoutes } from './onus.ts';
import { siteRoutes } from './sites.ts';
import { stockRoutes } from './stock.ts';

export { applyInventorySnapshot, type InventorySnapshot } from './sync.ts';
export { openCredential } from './credentials.ts';
export { setOnuOperState, importOnus, loadOnu, onuScope, type ExistingOnu, type OperState } from './onus.ts';
export { matchModel, normalizeSerial } from './models.ts';
export { linkStockBySerial } from './stock.ts';
export { deviceHostProblem } from './olts.ts';

export const inventoryModule: FcModule = {
  name: 'inventory',
  sealed: { columns: [SEALED_CREDENTIALS] },
  async register(ctx) {
    const master = ctx.cfg.masterKey!;
    await syncBuiltinModels(ctx.db);
    const cursors = new Cursors(master);
    ctx.routes(siteRoutes(ctx.db, cursors));
    ctx.routes(credentialRoutes(ctx.db, master));
    ctx.routes(oltRoutes(ctx.db, cursors));
    ctx.routes(modelRoutes(ctx.db));
    ctx.routes(onuRoutes(ctx.db, cursors));
    ctx.routes(stockRoutes(ctx.db, cursors));
  },
};
