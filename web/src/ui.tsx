import type { ComponentChildren, ComponentType, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, type useData } from './api.ts';
import { ago } from './format.ts';
import { go, say } from './store.ts';

const ICONS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', calendar: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4', record: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-5 4-7 8-7s7 2 8 7', users: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c.5-4 3-6 6.500-6s6 2 6.500 6M16 4.500a3.500 3.500 0 010 6.500M17.500 14.500c2.500.5 3.700 2.500 4 5.500',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3', audio: 'M6 3h3l2 5-2.500 2a12 12 0 005.500 5.500l2-2.500 5 2v3a3 3 0 01-3 3C10 21 3 14 3 6a3 3 0 013-3z',
  chat: 'M4 5h16v11H11l-5 4v-4H4z', send: 'M4 12L20 4l-5 16-3-7z', mic: 'M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3', micOff: 'M9 9v2a3 3 0 005 2M15 10V6a3 3 0 00-6-1M5 11a7 7 0 0011 5.500M19 11a7 7 0 01-.500 2.500M12 18v3M4 4l16 16',
  camOff: 'M3 6h3M10 6h5v5M15 14v4H3V6M15 10l6-3v10l-3-1.500M3 3l18 18', flip: 'M4 9a8 8 0 0114-3l2 2M20 4v4h-4M20 15a8 8 0 01-14 3l-2-2M4 20v-4h4', bell: 'M6 17V11a6 6 0 0112 0v6l2 1H4zM10 21h4',
  x: 'M6 6l12 12M18 6L6 18', check: 'M5 13l5 5L20 7', alert: 'M12 4l9 16H3zM12 10v5M12 17.500v.5', pill: 'M5 13l8-8a4.200 4.200 0 016 6l-8 8a4.200 4.200 0 01-6-6zM9 9l6 6', clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l5 5', plus: 'M12 5v14M5 12h14', chart: 'M4 20h16M7 17v-5M12 17V6M17 17v-8', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5zM9 19.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z',
  camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 16.500a3 3 0 100-6 3 3 0 000 6z', back: 'M14 5l-7 7 7 7', right: 'M9 5l7 7-7 7', download: 'M12 4v11M7 11l5 5 5-5M4 20h16', noNet: 'M3 3l18 18M8.500 15.500a5 5 0 017 0M5 12a10 10 0 015-2.700M14 9.300a10 10 0 015 2.700M2 8.500a15 15 0 015-3M11 4.500a15 15 0 0111 4M12 19.500h.01', small: 'M20 4l-7 7M13 5v6h6M4 20l7-7M11 19v-6H5', out: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9', lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3', heart: 'M12 20S4 15 4 9a4 4 0 018-1 4 4 0 018 1c0 6-8 11-8 11z',
} as const;
export type IconName = keyof typeof ICONS;
export const Icon = ({ name, size = 24 }: { name: IconName; size?: number }) => (
  <svg class="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

export function Link({ to, children, ...rest }: { to: string; children: ComponentChildren; class?: string; 'aria-current'?: 'page' | undefined; 'aria-label'?: string }) {
  return <a href={to} {...rest} onClick={(e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); go(to); }}>{children}</a>;
}

type BtnProps = { icon?: IconName; kind?: 'main' | 'soft' | 'danger' | 'plain'; busy?: boolean; big?: boolean; wide?: boolean; children?: ComponentChildren; type?: 'button' | 'submit'; onClick?: (e: MouseEvent) => void; disabled?: boolean; 'aria-label'?: string; 'aria-pressed'?: boolean; class?: string };
export const Button = ({ icon, kind = 'main', busy, big, wide, children, type = 'button', class: c = '', ...rest }: BtnProps) => (
  <button type={type} class={`btn ${kind} ${big ? 'big' : ''} ${wide ? 'wide' : ''} ${c}`} disabled={busy || rest.disabled} aria-busy={busy} {...rest}>
    {busy ? <span class="spin" /> : icon && <Icon name={icon} size={big ? 26 : 20} />}{children && <span>{children}</span>}
  </button>
);

export function Page({ title, back, actions, children, narrow }: { title: string; back?: string; actions?: ComponentChildren; children: ComponentChildren; narrow?: boolean }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = title; h.current?.focus({ preventScroll: true }); }, [title]);
  return (
    <main class={`page ${narrow ? 'narrow' : ''}`}>
      <header class="page-head">
        {back && <Link to={back} class="iconbtn" aria-label="Back"><Icon name="back" /></Link>}
        <h1 ref={h} tabIndex={-1}>{title}</h1>
        {actions && <div class="actions">{actions}</div>}
      </header>
      {children}
    </main>
  );
}
export const Card = ({ title, action, children, class: c = '' }: { title?: string; action?: ComponentChildren; children: ComponentChildren; class?: string }) => (
  <section class={`card ${c}`}>{title && <header class="card-head"><h2>{title}</h2>{action}</header>}{children}</section>
);
export const Tag = ({ tone = '', children }: { tone?: '' | 'good' | 'warn' | 'bad' | 'info'; children: ComponentChildren }) => <span class={`tag ${tone}`}>{children}</span>;
/** Always a word as well as a colour and a lock, so staff cannot miss it. */
export const PrivateTag = () => <Tag tone="warn"><Icon name="lock" size={15} />Private</Tag>;
export const Notice = ({ tone = 'info', icon = 'alert', children }: { tone?: 'info' | 'warn' | 'bad' | 'good'; icon?: IconName; children: ComponentChildren }) => <div class={`notice ${tone}`} role={tone === 'bad' ? 'alert' : undefined}><Icon name={icon} /><div>{children}</div></div>;
export const Empty = ({ icon, children, action }: { icon: IconName; children: ComponentChildren; action?: ComponentChildren }) => <div class="empty"><Icon name={icon} size={32} /><p>{children}</p>{action}</div>;

/** Shows saved data at once, says how old it is when there is no network, and offers to try again. */
export function Data<T>({ of: d, children, blank }: { of: ReturnType<typeof useData<T>>; children: (data: T) => ComponentChildren; blank?: ComponentChildren }) {
  if (d.data === undefined) {
    if (d.error) return <Empty icon={d.error.offline ? 'noNet' : 'alert'} action={<Button kind="soft" onClick={d.reload}>Try again</Button>}>{d.error.offline ? 'No network, and this page is not saved on your phone yet.' : d.error.message}</Empty>;
    return <div class="loading" role="status" aria-label="Loading"><i /><i /><i /></div>;
  }
  return <>{d.error?.offline && d.at && <p class="saved"><Icon name="noNet" size={18} /> Saved on this phone {ago(d.at)}{ago(d.at) === 'just now' ? '' : ' ago'}</p>}
    {Array.isArray(d.data) && !d.data.length && blank ? blank : children(d.data)}</>;
}

// --- Forms
export interface FormState { busy: boolean; error: ApiError | null; submit: (e: Event) => void; run: (f?: HTMLFormElement) => Promise<void> }
export function useForm(fn: (v: Record<string, string>, form?: HTMLFormElement) => Promise<unknown>): FormState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const latest = useRef(fn);
  latest.current = fn;
  const run = async (form?: HTMLFormElement) => {
    setBusy(true); setError(null);
    try { await latest.current(form ? (Object.fromEntries(new FormData(form)) as Record<string, string>) : {}, form); }
    catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(500, { error: 'app', message: 'Something went wrong. Please try again.' });
      if (!(e instanceof ApiError)) console.error(e);
      setError(err);
      if (err.field) (form?.elements.namedItem(err.field) as HTMLElement | null)?.focus?.();
    } finally { setBusy(false); }
  };
  return { busy, error, run, submit: (e) => { e.preventDefault(); void run(e.currentTarget as HTMLFormElement); } };
}
export const FormError = ({ form }: { form: FormState }) => (form.error ? <Notice tone="bad">{form.error.message}</Notice> : null);
/** For buttons outside forms: runs, and says what went wrong. */
export async function attempt(fn: () => Promise<unknown>) { try { await fn(); } catch (e) { say(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.', true); } }

type InputProps = Omit<JSX.IntrinsicElements['input'], 'label'> & { label: string; hint?: string; form?: any };
export function Field({ label, hint, ...p }: InputProps) {
  const id = `f-${p.name}`;
  return <div class="field"><label for={id}>{label}</label>{hint && <small id={`${id}-h`}>{hint}</small>}<input id={id} aria-describedby={hint ? `${id}-h` : undefined} {...(p as any)} /></div>;
}
export function Area({ label, hint, ...p }: { label: string; hint?: string; name: string; rows?: number; required?: boolean; value?: string; placeholder?: string; maxLength?: number; onInput?: (e: any) => void }) {
  const id = `f-${p.name}`;
  return <div class="field"><label for={id}>{label}</label>{hint && <small id={`${id}-h`}>{hint}</small>}<textarea id={id} rows={3} aria-describedby={hint ? `${id}-h` : undefined} {...p} /></div>;
}
export function Select({ label, options, hint, blank, ...p }: { label: string; hint?: string; options: readonly string[] | Record<string, string>; name: string; blank?: string; required?: boolean; value?: string; onInput?: (e: any) => void }) {
  const id = `f-${p.name}`;
  const entries = Array.isArray(options) ? options.map((o) => [o, o]) : Object.entries(options);
  return <div class="field"><label for={id}>{label}</label>{hint && <small>{hint}</small>}<select id={id} {...p}>{blank !== undefined && <option value="">{blank}</option>}{entries.map(([v, l]) => <option value={v} key={v} selected={p.value === undefined ? undefined : p.value === v}>{l}</option>)}</select></div>;
}
export function Choices<T extends string>({ label, name, options, value, onChange }: { label: string; name: string; options: { value: T; label: string; icon?: IconName; note?: string }[]; value?: T; onChange?: (v: T) => void }) {
  return <fieldset class="field"><legend>{label}</legend><div class={`choices ${options.some((o) => o.icon) ? 'rows' : ''}`}>{options.map((o) => (
    <label class="choice" key={o.value}><input type="radio" name={name} value={o.value} required checked={value === undefined ? undefined : value === o.value} onChange={() => onChange?.(o.value)} />
      <span>{o.icon && <Icon name={o.icon} />}<b>{o.label}</b>{o.note && <small>{o.note}</small>}</span></label>))}</div></fieldset>;
}
export const MODES = [
  { value: 'audio' as const, label: 'Voice call', icon: 'audio' as const, note: 'Works on most networks' },
  { value: 'chat' as const, label: 'Chat', icon: 'chat' as const, note: 'Uses the least data' },
  { value: 'video' as const, label: 'Video', icon: 'video' as const, note: 'Needs strong network' },
];
export function Password({ label, name, hint, auto = 'current-password' }: { label: string; name: string; hint?: string; auto?: string }) {
  const [show, setShow] = useState(false);
  return <div class="field"><label for={`f-${name}`}>{label}</label>{hint && <small>{hint}</small>}
    <div class="withbtn"><input id={`f-${name}`} name={name} type={(show ? 'text' : 'password') as 'password'} required autocomplete={auto} autocapitalize="none" spellcheck={false} /><button type="button" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></div></div>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key !== 'Tab') return;
      const f = [...box.current!.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href]')].filter((x) => !(x as any).disabled);
      const [a, b] = [f[0], f[f.length - 1]];
      if (e.shiftKey && (document.activeElement === a || document.activeElement === box.current)) { e.preventDefault(); b?.focus(); }
      else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a?.focus(); }
    };
    document.addEventListener('keydown', key);
    document.body.classList.add('locked');
    return () => { document.removeEventListener('keydown', key); document.body.classList.remove('locked'); before?.focus?.(); };
  }, []);
  return <div class="veil" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}><div class="dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}>
    <header class="card-head"><h2>{title}</h2><button type="button" class="iconbtn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>{children}</div></div>;
}
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; icon?: IconName; dot?: boolean }[]; value: T; onChange: (t: T) => void }) {
  return <div class="tabs" role="tablist">{tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}>{t.icon && <Icon name={t.icon} size={20} />}<span>{t.label}</span>{t.dot && <i class="dot" aria-label="new" />}</button>)}</div>;
}
export const initials = (n: string) => n.replace(/^Dr\.?\s+/i, '').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
export const Avatar = ({ name }: { name: string }) => <span class="avatar" aria-hidden="true">{initials(name)}</span>;

/** Loads a screen's code only when someone opens it, so patients never download staff tools. */
export function lazy<P extends object>(get: () => Promise<ComponentType<P>>): ComponentType<P> {
  let Loaded: ComponentType<P> | undefined;
  return function Lazy(props: P) {
    const [, tick] = useState(0);
    const [failed, setFailed] = useState(false);
    const fetchIt = () => { setFailed(false); get().then((c) => { Loaded = c; tick((n) => n + 1); }, () => setFailed(true)); };
    useEffect(() => { if (!Loaded) fetchIt(); }, []);
    if (Loaded) return <Loaded {...props} />;
    return failed ? <Empty icon="noNet" action={<Button kind="soft" onClick={() => location.reload()}>Try again</Button>}>This part of the app needs a network the first time you open it.</Empty> : <div class="loading" role="status" aria-label="Loading"><i /><i /><i /></div>;
  };
}
