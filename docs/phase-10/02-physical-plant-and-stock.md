# FiberCore OSS — Phase 10 step 2: physical plant and stock

| Field     | Value |
|-----------|-------|
| Document  | FC-P10-002 |
| Phase     | 10 — Completing the platform against the brief and the SRS |
| Status    | **Submitted for approval** (D142–D147) |
| Date      | 2026-12-17 |
| Inputs    | Project brief (inventory: "ODFs, patch panels, SFPs, warehouses, technicians, splicing records, asset history"), SRS FR-INV-021…025 and FR-ODN-004, API design FC-P4-001 §12.2 (Stock), FC-P10-001 §4 |
| Artifacts | [`290_stock_plant.sql`](../../server/migrations/290_stock_plant.sql), [`inventory/stock.ts`](../../server/src/modules/inventory/stock.ts), [`odn/plant.ts`](../../server/src/modules/odn/plant.ts), [`test/plant.test.ts`](../../server/test/plant.test.ts), [`fibercore-v1.yaml`](../phase-4/openapi/fibercore-v1.yaml), [`routes/stock.tsx`](../../apps/web/src/routes/stock.tsx), [`routes/plant.tsx`](../../apps/web/src/routes/plant.tsx), [`lib/stock.ts`](../../apps/web/src/lib/stock.ts) |

---

## 1. Why this step

Your brief lists, under inventory, ODFs, patch panels, SFPs, warehouses, technicians, splicing records and asset history. The database tables for these were created in Phase 3, but nothing used them: there were no API operations and no screens. FC-P10-001 §4 named this as the next gap.

This step closes the following SRS requirements:

| Requirement | What it asks | Now |
|---|---|---|
| FR-INV-021 | ODFs and patch panels with ports and connector type; closures; SFP modules and spare ONUs as assets | Panel ports on ODF, cabinet, FDT, FAT and building nodes; SFP modules listed with their history; spare ONUs and SFPs are stock items |
| FR-INV-022 | Warehouses and stock, by serial or by quantity; movements: receive, transfer, issue to technician, install, return, RMA, scrap | All seven movements, in one ledger |
| FR-INV-023 | Technicians, optionally linked to users, and what is issued to them | Technicians with phone, optional user link, active flag and items held |
| FR-INV-024 | An immutable asset history | Stock items: the movement ledger, which cannot be changed. SFP modules: the existing asset events |
| FR-INV-025 | Installing an ONU from stock links the stock item to the ONU automatically, by serial | Done when an ONU is provisioned or imported, and also for SFPs found by an OLT sync |
| FR-ODN-004 | Splice records: cable A fibre n to cable B fibre m, with loss, date and technician | Splices in closures, plus a trace of a fibre through its splices |

## 2. Architecture decisions, explained before the detail

**One ledger for stock (D142).** Every change to a stock item is a movement row: where it moved, its status, its quantity. The movement table cannot be updated; a database trigger refuses updates, as it does for the audit log. An item's history is its movements. The API has no way to set an item's place, status or quantity directly; only a movement changes them. This makes the stock count auditable: any number on the screen can be traced back to the movements that produced it.

**The place follows from the status (D143).** The status alone says where an item is, and a database constraint holds the two together:

| Status | Where the item is |
|---|---|
| In stock | In a warehouse |
| Issued | With a technician |
| Installed | Not in stock; `installed_ref` points to the ONU or SFP module it is installed on |
| RMA | At the vendor |
| Scrapped | Gone |

There are two kinds of item:

- **Serialised items** (an ONU, an SFP) have quantity 1 and always move whole.
- **Quantity stock** (connectors, patch cords, drop cable) is one row per SKU per place. Moving part of it takes the quantity from the source row and adds it to the destination row for that SKU, creating that row if it does not exist. Installed or scrapped quantity leaves the ledger, because it is consumed. Only serialised items can go to RMA.

**A fibre end is used once at a node (D144).** A fibre runs between its cable's two end nodes. At each end it is either spliced to exactly one other fibre or terminated on exactly one panel port, never both. Splices and terminations are only allowed where the fibre's cable actually ends. Recording a splice or termination on a free fibre marks it used. Removing one does not mark it free again, because the planner may still be using it. An OLT port is patched to at most one panel port. These rules make the trace (D147) unambiguous.

**Stock follows the hardware by serial number (D145).** When an ONU is provisioned or imported, the stock item with that serial number, if it is in stock or with a technician, is marked installed on that ONU. The same happens when an OLT sync finds an SFP. This is recorded as a movement with `automatic: true` and the actor who caused it.

Deleting an ONU does not return its stock item to a warehouse, because the box may still be at the customer's premises. A technician records the return.

**Stock permissions are granted for the whole tenant (D146).** There are two new permissions, `stock:read` and `stock:write`. A warehouse can belong to a site, but stock moves between sites and to technicians, so a site-scoped grant cannot say clearly what it covers. In this release a stock grant scoped to a site or an OLT is refused with a clear message, rather than half-applied.

Role changes:

| Role | Change |
|---|---|
| Storekeeper | New built-in role: stock, read access to sites, OLTs, ONUs and the fibre network |
| Network engineer | Gains `stock:write` |
| Field technician, planner | Gain `stock:read`, so they can see stock and pick technicians for splices |
| Every role that reads everything | Gains `stock:read` |

**Traces are computed, not stored (D147).** `GET /odn/fibers/{id}/trace` walks from the fibre through its splices, closure by closure, to a panel port, an open end, or a cable end with no node. Nothing is stored that could go stale.

The loss estimate adds up:

- cable length × attenuation;
- each recorded splice loss, or 0.1 dB where none was recorded;
- 0.5 dB per panel connector.

These are the same constants as the optical path of FC-P8-008.

## 3. What was built

### 3.1 API (26 operations, all in the OpenAPI document and enforced by the contract test)

| Area | Operations | Permission |
|---|---|---|
| Warehouses | `GET/POST /warehouses`, `GET/PATCH/DELETE /warehouses/{id}` (delete only if never used) | `stock:read` / `stock:write` |
| Technicians | `GET/POST /technicians`, `GET/PATCH/DELETE /technicians/{id}` (deactivate only if they hold nothing; delete only if never referenced) | `stock:read` / `stock:write` |
| Stock items | `GET /stock-items` (filters: serial or SKU, type, status, warehouse, technician, installed on), `GET /stock-items/{id}` (with movements, ETag), `PATCH /stock-items/{id}` (SKU, model, notes; If-Match) | `stock:read` / `stock:write` |
| Movements | `GET /stock-movements` (the ledger, filterable), `POST /stock-movements` (one of the seven types; a receive takes up to 500 lines) | `stock:read` / `stock:write` |
| SFP modules | `GET /sfp-modules`, `GET /sfp-modules/{id}` (with asset history and linked stock item) | `olt:read`, OLT scope applies |
| Panel ports | `GET /odn/odf-ports?node_id=`, `POST /odn/odf-ports` (a run of ports on a panel), `PATCH/DELETE /odn/odf-ports/{id}` | `odn:read` / `odn:write` on the node's site |
| Splices | `GET /odn/splices?node_id|fiber_id|cable_id`, `POST /odn/splices`, `PATCH/DELETE /odn/splices/{id}` | `odn:read` / `odn:write` on the node's site |
| Trace | `GET /odn/fibers/{id}/trace` | `odn:read` |

New webhook events: `stock.moved` (every movement, with its type) and `odn.tree_changed` (already emitted since Phase 8 but missing from the event catalogue).

Every write is recorded in the audit log.

The TypeScript SDK types were regenerated from the document.

### 3.2 Screens

- **Stock** (new sidebar entry, needs `stock:read`). It has five tabs:
  - **Items:** filter by serial or SKU, type, status and warehouse.
  - **Movements:** the ledger.
  - **Warehouses.**
  - **Technicians.**
  - **SFP modules** in OLT ports, showing whether each is linked to a stock item.

  Actions on the Items tab:
  - **Receive stock:** choose a warehouse and a delivery note, then either scan or type serial numbers (one per line, duplicates flagged before sending) or enter a quantity.
  - **Move:** offers only the movements the item's status allows.
  - Opening an item shows its history.
- **Network › Panels and splices** (new tab):
  - Choose an ODF, cabinet or closure.
  - **Patch panels** are shown as port grids; each port shows its PON port, fibre and label.
  - Opening a port lets you terminate a fibre, patch an OLT port, and set the label, connector and status.
  - **Splices** is a table with *Record splice*. The fibre choices list only fibres whose end at this node is still free.
  - **Trace** shows the fibre's path end to end, with length and estimated loss.

All new text is translated into French, Swahili and Arabic.

### 3.3 Correction to step 1

While adding to the API document I found that the brace-spacing tool used in step 1 had also changed 42 `pattern` regular expressions: `{8}` became `{ 8 }`, which changes what they match. All 42 are restored, and the tool now leaves patterns alone. The server's own validation was never affected; only the published document was wrong.

## 4. Verification

| Check | Result |
|---|---|
| Server tests (`npm test`, PostgreSQL) | 158 pass, 0 fail. The new `plant.test.ts` covers: every movement rule, including the refusals; quantity merging; RMA and scrap; receiving a scrapped serial again; the ledger refusing updates; ETag/If-Match; FR-INV-025 linking through a real OLT import; SFP linking; panel ports, splices and their refusals; the trace with its loss figure; the tenant-wide rule; a field technician's read-only stock access |
| Contract test | Passes: all 26 new operations documented with the right permissions and request fields |
| Redocly lint | Valid |
| SDK | Regenerated; 6 tests pass; typecheck clean |
| Web unit tests | 35 pass, including the movement rules, scanned-serial parsing and every catalogue complete in fr/sw/ar |
| Browser end-to-end (`e2e.mjs --plant`) | 128 checks pass: every page, including the 6 new views, in light, dark and phone, with no console errors, no CSP violations, no overflow and no axe-core WCAG A/AA violations; plus the stock flow (warehouse, technician, receive with a duplicate flagged, issue serialised and partial quantity, history) and the plant flow (ports, patch, splice, trace) |
| Regression (`e2e.mjs --field`) | Increment 4 flows pass after the Network page gained its new tab |
| Fixed along the way | On phones, a hidden explanation attached to a disabled button inside a table could push the page sideways; tables now contain it |

## 5. How to use it

1. Under **Stock › Warehouses**, add a store and, if you like, one per van. Under **Technicians**, add your field staff.
2. When a delivery arrives, use **Receive stock**: scan the serial numbers of ONUs and SFPs, and enter quantities for consumables.
3. Issue ONUs to a technician. When the technician authorises one on site, it is marked installed on that ONU automatically.
4. In **Network › Panels and splices**, add the ports of each ODF, terminate the feeder fibres and patch the PON ports. Record splices in closures as they are made. Use **Trace** to see where a fibre goes.

Integrators can do the same through the API: for example, a warehouse system can post `receive` movements, and a ticketing system can post `issue` and `return`.

## 6. Gaps and next steps

| Item | State | Proposed |
|---|---|---|
| Site-scoped stock (a storekeeper per depot) | Refused for now (D146) | Add when asked for, with a clear rule for movements between sites |
| Splitter ports to ODF ports, fibre paths built from traces | Fibre paths for the optical budget (FC-P8-008) are still entered separately | Offer to save a trace as the fibre path of a PON tree edge |
| Stock reports (counts per warehouse, ageing, RMA turnaround) | The ledger has the data; the API lists it | Add to the reports module |
| Documentation set in the brief | The manuals and guides are not written yet (FC-P10-001 §4) | **Next:** Phase 10 step 3 |

## 7. Screens

| | |
|---|---|
| ![Stock items after an issue](screens/stock-items.png) | ![A stock item's history](screens/stock-history.png) |
| ![Patch-panel ports of an ODF](screens/plant-panel.png) | ![A fibre trace through a closure](screens/plant-trace.png) |

---

## 8. Decisions for approval

| ID | Decision | Alternative considered | Why |
|---|---|---|---|
| D142 | Stock is a ledger: every change of place, status or quantity is an immutable movement, and an item's history is its movements. Items are never edited into a new place | Editable item rows with an audit trail | Counts stay explainable and reconcilable; the audit log records who did what, the ledger records where things are |
| D143 | An item's place follows from its status, enforced by the database. Serialised items move whole; quantity stock is one row per SKU and place and merges on arrival; installed or scrapped quantity leaves the ledger; RMA is for serialised items only | Free-form location fields | No item can be "in stock" with no warehouse, or with a technician and in a warehouse at once |
| D144 | At each node a fibre end is spliced once or terminated on one panel port, never both, and only where its cable ends; splicing or terminating a free fibre marks it used; an OLT port is patched to one panel port | Allow any combination and warn | The trace and future loss calculations need one answer to "where does this fibre go next?" |
| D145 | Provisioning or importing an ONU, or an OLT sync finding an SFP, installs the stock item with that serial (in stock or issued) automatically, as an `automatic` movement by the actor; deleting an ONU does not return its item | Link only when a user asks; return on delete | Delivers FR-INV-025 without extra clicks; a deleted record does not mean the box is back on the shelf |
| D146 | New permissions `stock:read` and `stock:write`, granted tenant-wide only in this release (a scoped grant is refused with a message); new built-in Storekeeper role; network engineers get `stock:write`, field technicians and planners `stock:read` | Scope stock by the warehouse's site | Stock moves between sites and to people; a partial scope rule would be easy to misread. Refusing is safe and clear until a real need defines the rule |
| D147 | Fibre traces are computed on request by walking splices to panel ports or open ends, with a loss estimate from cable attenuation, recorded splice loss (0.1 dB if none) and 0.5 dB per panel connector | Store fibre paths and keep them in sync | Nothing to go stale; the same loss constants as the optical path (FC-P8-008) |
