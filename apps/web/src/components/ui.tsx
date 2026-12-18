/** Design-system components (FC-P6-001 §5.5), styled by the tokens in styles.css. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { describeError } from '../lib/api.ts';
import type { Level } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';

// ---------------------------------------------------------------- icons
const PATHS: Record<string, string> = {
  dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  olt: 'M3 5h18v6H3zM3 13h18v6H3zM7 8h.01M7 16h.01',
  onu: 'M4 7h16v10H4zM8 17v3M16 17v3M8 11h.01M12 11h.01',
  plus: 'M12 5v14M5 12h14',
  alarm: 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zM10 19a2 2 0 0 0 4 0',
  jobs: 'M4 6h16M4 12h10M4 18h7M18 14l2 2 3-4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chevron: 'M9 6l6 6-6 6',
  close: 'M6 6l12 12M18 6L6 18',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  moon: 'M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  collapse: 'M15 6l-6 6 6 6',
  backup: 'M12 3v12M7 10l5 5 5-5M4 19h16',
  tree: 'M12 3v5M12 8l-6 5M12 8l6 5M6 13v4M18 13v4M4 17h4v4H4zM16 17h4v4h-4zM10 3h4',
  webhook: 'M9 15a4 4 0 1 1 4-6M15 9a4 4 0 1 1-2 7.5M12 12l-3 6h7',
  report: 'M5 3h10l4 4v14H5zM9 13h6M9 17h6M9 9h2',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 3a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3',
  audit: 'M9 4h6v3H9zM6 6h12v15H6zM9 12h6M9 16h4',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 13.7H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  template: 'M4 4h16v4H4zM4 12h7v8H4zM15 12h5M15 16h5M15 20h3',
  key: 'M15 7a4 4 0 1 1-3.9 5H3v3h3v3h3v-3h2.1A4 4 0 0 1 15 7zM16 10h.01',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14',
  phone: 'M7 2h10v20H7zM11 18h2',
  antenna: 'M12 12v9M8 21h8M8.5 8.5a5 5 0 0 1 7 0M5.6 5.6a9 9 0 0 1 12.8 0M12 12h.01',
  signin: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
};

export function Icon({ name, size = 18, label }: { name: keyof typeof PATHS | string; size?: number; label?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

// ---------------------------------------------------------------- status language
/** Shape per level, so status is never colour alone (§5.3). */
export function Shape({ level, size = 10 }: { level: Level; size?: number }) {
  const c = `var(--st-${level})`;
  const s = size;
  switch (level) {
    case 'good': return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.5" fill={c} /></svg>;
    case 'warning': return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden="true"><path d="M5 .5 9.7 9.5H.3z" fill={c} /></svg>;
    case 'serious': return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden="true"><path d="M5 0 10 5 5 10 0 5z" fill={c} /></svg>;
    case 'critical': return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden="true"><rect x=".5" y=".5" width="9" height="9" rx="1" fill={c} /></svg>;
    default: return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="3.6" fill="none" stroke={c} strokeWidth="1.8" /></svg>;
  }
}

export function Badge({ level, label, plain }: { level: Level; label: string; plain?: boolean }) {
  return <span className={`st ${level}${plain ? ' plain' : ''}`}><Shape level={level} />{t(label)}</span>;
}

// ---------------------------------------------------------------- layout
export function Card({ title, tools, children, body = true, className, labelledBy }: { title?: ReactNode; tools?: ReactNode; children: ReactNode; body?: boolean; className?: string; labelledBy?: string }) {
  const id = useId();
  return (
    <section className={`card${className ? ` ${className}` : ''}`} aria-labelledby={title ? (labelledBy ?? id) : undefined}>
      {title !== undefined && <div className="card-head"><h2 id={labelledBy ?? id}>{title}</h2>{tools && <div className="tools">{tools}</div>}</div>}
      {body ? <div className="card-body">{children}</div> : children}
    </section>
  );
}

export function PageHead({ title, sub, crumbs, actions }: { title: ReactNode; sub?: ReactNode; crumbs?: ReactNode; actions?: ReactNode }) {
  return (
    <>
      {crumbs && <nav className="crumbs" aria-label="Breadcrumb">{crumbs}</nav>}
      <div className="page-head">
        <h1>{title}</h1>
        {sub && <span className="sub">{sub}</span>}
        {actions && <div className="actions">{actions}</div>}
      </div>
    </>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Loading({ label }: { label?: string }) {
  return <div className="empty" role="status" aria-live="polite">{label ?? t('Loading…')}</div>;
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  const d = describeError(error);
  return (
    <div className="errbox" role="alert">
      <strong>{d.title}</strong>
      {d.detail && <p>{d.detail}</p>}
      <div className="errbox-foot">
        {retry && <button type="button" className="btn sm" onClick={retry}>{t('Try again')}</button>}
        {d.requestId && <span className="muted">{t('Trace ID')} <code className="mono">{d.requestId}</code></span>}
      </div>
    </div>
  );
}

export function KV({ items }: { items: [ReactNode, ReactNode][] }) {
  return <dl className="kv">{items.map(([k, v], i) => <div key={i} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v ?? '—'}</dd></div>)}</dl>;
}

/**
 * Button that is visible but disabled with the reason (D40: the device cannot do it).
 * `reason` doubles as the tooltip and the accessible description.
 */
export function Button({ children, kind, size, reason, busy, onClick, type = 'button', ...rest }: {
  children: ReactNode; kind?: 'primary' | 'danger' | 'ghost'; size?: 'sm'; reason?: string | null; busy?: boolean;
  onClick?: () => void; type?: 'button' | 'submit'; 'aria-label'?: string; form?: string;
}) {
  const id = useId();
  const disabled = !!reason || !!busy;
  return (
    <>
      <button type={type} className={['btn', kind, size].filter(Boolean).join(' ')} aria-disabled={disabled || undefined}
        aria-describedby={reason ? id : undefined} title={reason ?? undefined} aria-busy={busy || undefined}
        onClick={(e) => { if (disabled) { e.preventDefault(); return; } onClick?.(); }} {...rest}>
        {children}
      </button>
      {reason && <span id={id} className="sr-only">{reason}</span>}
    </>
  );
}

// ---------------------------------------------------------------- overlays
function useFocusReturn(open: boolean) {
  const prev = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) prev.current = document.activeElement as HTMLElement | null;
    else if (prev.current?.isConnected) prev.current.focus();
  }, [open]);
}

/** Right-hand drawer: modal, traps focus via inert background, Esc closes, focus returns. */
export function Drawer({ open, title, onClose, children, footer }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useFocusReturn(open);
  // Callers pass inline arrows; keep the latest in a ref so a parent re-render
  // (a background refetch) never re-runs the effect and steals focus mid-typing.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const root = document.getElementById('app-shell');
    root?.setAttribute('inert', '');
    // Move focus in once the drawer has painted, unless the user is already in it:
    // a quick click into a field must not be pulled back to the first field mid-typing.
    const t = setTimeout(() => {
      const d = ref.current;
      if (!d || d.contains(document.activeElement)) return;
      (d.querySelector<HTMLElement>('[autofocus], input, select, textarea, button:not(.drawer-x)') ?? d).focus();
    }, 30);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    document.addEventListener('keydown', key);
    return () => { clearTimeout(t); root?.removeAttribute('inert'); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!open) return null;
  // Portalled to <body>: the shell behind it is made inert, the drawer must not be inside it.
  return createPortal(
    <>
      <div className="scrim on" onClick={() => close.current()} />
      <div className="drawer on" role="dialog" aria-modal="true" aria-labelledby={id} ref={ref} tabIndex={-1}>
        <div className="drawer-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-btn drawer-x" style={{ marginInlineStart: 'auto' }} onClick={onClose} aria-label={t('Close')}><Icon name="close" /></button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </>,
    document.body,
  );
}

/** Confirmation scaled to risk (§8.2): a plain confirm, or type-to-confirm when `typeToConfirm` is set. */
export function Confirm({ open, title, body, action, danger, typeToConfirm, onConfirm, onClose }: {
  open: boolean; title: string; body: ReactNode; action: string; danger?: boolean; typeToConfirm?: string; onConfirm: () => void | Promise<void>; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { setTyped(''); setErr(null); d.showModal(); }
    if (!open && d.open) d.close();
  }, [open]);
  const ok = !typeToConfirm || typed.trim() === typeToConfirm;
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onCancel={onClose}>
      <form method="dialog" onSubmit={async (e) => {
        e.preventDefault();
        if (!ok || busy) return;
        setBusy(true);
        try { await onConfirm(); onClose(); } catch (x) { setErr(x); } finally { setBusy(false); }
      }}>
        <div className="dh"><h2 id={id}>{title}</h2></div>
        <div className="db">
          {body}
          {typeToConfirm && (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor={`${id}-t`}>{t('Type this to confirm:')} <code className="mono">{typeToConfirm}</code></label>
              <input id={`${id}-t`} className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
            </div>
          )}
          {err !== null && <ErrorBox error={err} />}
        </div>
        <div className="df">
          <button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button>
          <Button type="submit" kind={danger ? 'danger' : 'primary'} reason={ok ? null : t('Type the confirmation text first.')} busy={busy}>{action}</Button>
        </div>
      </form>
    </dialog>
  );
}

// ---------------------------------------------------------------- toasts
export interface Toast { id: number; level: Level; text: ReactNode; action?: ReactNode }
let toastSeq = 0;
const toastSubs = new Set<(t: Toast[]) => void>();
let toastList: Toast[] = [];
export function toast(level: Level, text: ReactNode, action?: ReactNode, ms = 6000) {
  const item: Toast = { id: ++toastSeq, level, text, action };
  toastList = [...toastList.slice(-3), item];
  for (const s of toastSubs) s(toastList);
  setTimeout(() => { toastList = toastList.filter((x) => x.id !== item.id); for (const s of toastSubs) s(toastList); }, ms);
}
export function Toasts() {
  const [list, setList] = useState<Toast[]>(toastList);
  useEffect(() => { toastSubs.add(setList); return () => { toastSubs.delete(setList); }; }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((x) => <div key={x.id} className="toast"><Shape level={x.level} /><div style={{ flex: 1 }}>{x.text}{x.action && <div style={{ marginTop: 4 }}>{x.action}</div>}</div></div>)}
    </div>
  );
}
