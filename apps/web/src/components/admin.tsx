/** Pieces shared by the administration screens (FC-P9-003): one-time secrets, permission picker, section tabs, downloads. */
import { useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { groupPermissions } from '../lib/admin.ts';
import { toast } from './ui.tsx';

/** A secret the server shows once (API key, webhook signing secret, recovery codes). */
export function OneTimeSecret({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { toast('warning', 'Copying is blocked here; select the text and copy it.'); }
  };
  return (
    <div className="secret" role="group" aria-label={label}>
      <div className="secret-head"><strong>{label}</strong><span className="muted">Shown once. Store it now; it cannot be shown again.</span></div>
      <div className="secret-row">
        <code className="mono" tabIndex={0}>{value}</code>
        <button type="button" className="btn sm" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      {children}
    </div>
  );
}

/** Checkbox list of permissions grouped by family ("onu", "olt"…), with a whole-family toggle. */
export function PermissionPicker({ all, value, onChange, idPrefix, wildcard }: {
  all: { key: string; description: string }[]; value: string[]; onChange: (v: string[]) => void; idPrefix: string; wildcard?: boolean;
}) {
  const set = new Set(value);
  const groups = groupPermissions(all);
  const toggle = (keys: string[], on: boolean) => {
    const n = new Set(set);
    keys.forEach((k) => (on ? n.add(k) : n.delete(k)));
    // A family:* wildcard (API keys) is replaced by explicit keys when the family is edited one by one.
    onChange([...n].sort());
  };
  return (
    <div className="perm-picker">
      {groups.map(([fam, items]) => {
        const keys = items.map((i) => i.key);
        const star = `${fam}:*`;
        const allOn = set.has(star) || keys.every((k) => set.has(k));
        const some = !allOn && keys.some((k) => set.has(k));
        return (
          <fieldset key={fam}>
            <legend>
              <label className="check"><input type="checkbox" checked={allOn} ref={(el) => { if (el) el.indeterminate = some; }}
                onChange={(e) => { const n = new Set([...set].filter((k) => k !== star && !keys.includes(k))); if (e.target.checked) (wildcard ? [star] : keys).forEach((k) => n.add(k)); onChange([...n].sort()); }} />
                <span className="mono">{fam}</span>{wildcard && set.has(star) ? <span className="muted"> (all, including future ones)</span> : null}</label>
            </legend>
            <div className="perm-grid">
              {items.map((p) => (
                <label className="check" key={p.key} htmlFor={`${idPrefix}-${p.key}`} title={p.description}>
                  <input id={`${idPrefix}-${p.key}`} type="checkbox" checked={set.has(star) || set.has(p.key)} disabled={set.has(star)} onChange={(e) => toggle([p.key], e.target.checked)} />
                  <span><span className="mono">{p.key.split(':')[1]}</span> <span className="muted">{p.description}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

/** Tabs that live in the URL (`?tab=`), like the rest of the UI (D39). */
export function UrlTabs({ to, tab, tabs, label }: { to: string; tab: string; tabs: [string, string][]; label: string }) {
  const nav = useNavigate();
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map(([k, l], i) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => void nav({ to, search: i === 0 ? {} : { tab: k }, replace: true })}>{l}</button>)}
    </div>
  );
}

/** Save text as a file in the browser (the API needs the bearer token, so a plain link cannot be used). */
export function saveText(text: string, name: string, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
