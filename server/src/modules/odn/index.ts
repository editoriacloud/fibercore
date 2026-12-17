/**
 * Module 8c: ODN (FC-P8-008). The fibre network map, the documented PON
 * tree with optical paths, splitter-level fault localisation (in the
 * faults engine, which reads the tree), and the physical plant: ODF and
 * patch-panel ports, splices and fibre traces (FC-P10-002).
 */
import type { FcModule } from '../../platform/modules.ts';
import { Cursors } from '../../platform/pagination.ts';
import { plantRoutes } from './plant.ts';
import { odnRoutes } from './routes.ts';

export { opticalPath, SPLITTER_LOSS_DB } from './loss.ts';

export const odnModule: FcModule = {
  name: 'odn',
  register(ctx) {
    ctx.routes(odnRoutes(ctx.db, new Cursors(ctx.cfg.masterKey!)));
    ctx.routes(plantRoutes(ctx.db));
  },
};
