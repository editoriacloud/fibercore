/** Realtime event family → query keys to mark stale (FC-P6-001 §9). Pure: unit-tested. */
export type Key = readonly unknown[];

/** Which cached queries an event makes stale. Exported for tests. */
export function keysFor(type: string): Key[] {
  const fam = type.split('.')[0];
  switch (fam) {
    case 'onu': return type === 'onu.discovered' ? [['unauthorized'], ['dashboard']] : [['onus'], ['onu'], ['dashboard'], ['search'], ...(type.startsWith('onu.provision') ? [['unauthorized']] : [])];
    case 'olt': return [['olts'], ['olt'], ['dashboard']];
    case 'alarm': return [['alarms'], ['alarm-summary'], ['dashboard']];
    case 'incident': return [['incidents'], ['alarm-summary'], ['dashboard']];
    case 'discovery': return [['unauthorized'], ['dashboard']];
    case 'job': return [['jobs'], ['job']];
    case 'configuration': return [['backups']];
    default: return [];
  }
}

