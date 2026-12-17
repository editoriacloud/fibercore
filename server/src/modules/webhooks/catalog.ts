/** The event catalogue served at GET /event-types (FC-P4-001 §10.2). New types are additive. */
const E = (type: string, description: string) => ({ type, description, data_schema: '#/components/schemas/EventData' });

export const EVENT_TYPES = [
  E('onu.online', 'An ONU came online.'), E('onu.offline', 'An ONU went down (data.cause: los, dying_gasp, offline...).'),
  E('onu.state_changed', 'Any ONU operational state change, with from/to and the source.'),
  E('onu.los', 'Loss of signal on an ONU.'), E('onu.dying_gasp', 'An ONU lost power (dying gasp).'),
  E('onu.discovered', 'An unconfigured ONU was found on a PON port.'), E('onu.provisioning_started', 'Provisioning of an ONU began.'),
  E('onu.provisioned', 'An ONU was provisioned.'), E('onu.provisioning_failed', 'Provisioning failed and was rolled back.'),
  E('onu.imported', 'An ONU already on the OLT was imported.'), E('onu.updated', 'ONU details changed.'), E('onu.deleted', 'An ONU was deleted.'),
  E('onu.enabled', 'An ONU was enabled.'), E('onu.disabled', 'An ONU was disabled.'), E('onu.suspended', 'An ONU was suspended.'), E('onu.resumed', 'An ONU was resumed.'),
  E('onu.rebooted', 'An ONU was rebooted.'), E('onu.service.changed', 'An ONU\'s service changed.'),
  E('onu.signal.low', 'ONU receive power crossed the warning threshold.'), E('onu.signal.critical', 'ONU receive power crossed the critical threshold.'),
  E('onu.signal.overload', 'ONU receive power is too high.'), E('onu.signal.ok', 'ONU receive power is back in range.'),
  E('olt.created', 'An OLT was added.'), E('olt.updated', 'OLT details changed.'), E('olt.deleted', 'An OLT was removed.'),
  E('olt.online', 'An OLT answers again.'), E('olt.offline', 'An OLT stopped answering.'), E('olt.reachability_changed', 'OLT reachability changed.'),
  E('olt.lifecycle_changed', 'OLT lifecycle changed.'), E('olt.inventory_synced', 'An inventory sync finished.'), E('olt.inventory_changed', 'Boards or ports changed.'),
  E('olt.trap', 'An SNMP trap was received.'), E('olt.restarted', 'An OLT restarted.'), E('olt.link_down', 'An OLT port went down.'), E('olt.link_up', 'An OLT port came up.'),
  E('configuration.changed', 'An OLT configuration backup differs from the previous one.'),
  E('alarm.created', 'An alarm was raised.'), E('alarm.updated', 'An alarm changed severity or type.'), E('alarm.acknowledged', 'An alarm was acknowledged.'), E('alarm.cleared', 'An alarm cleared.'),
  E('incident.created', 'A correlated incident opened (PON, splitter or OLT outage).'), E('incident.updated', 'An incident changed.'), E('incident.cleared', 'An incident resolved.'),
  E('job.succeeded', 'A job succeeded.'), E('job.failed', 'A job failed.'),
  E('site.created', 'A site was added.'), E('site.updated', 'A site changed.'), E('site.deleted', 'A site was removed.'),
  E('odn.tree_changed', 'A splitter or ONU was attached to or detached from a PON tree.'),
  E('stock.moved', 'Stock was received, transferred, issued, returned, installed, sent to RMA or scrapped (data.type).'),
  E('webhook.disabled', 'A webhook endpoint was disabled after failing for 24 hours.'),
  E('fibercore.ping', 'Test delivery.'),
] as const;
