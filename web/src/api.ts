import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Role } from '../../shared/constants.ts';
import { careFor, sharedPhone, store } from './store.ts';

export interface Me { id: string; role: Role; name: string; phone: string | null; code?: string; age?: number; title?: string; canPrescribe?: boolean; mustChange: boolean; twoFactor: boolean; mustSet2fa: boolean }
export const me = store<Me | null>(null);
/** False when the last request could not reach the server, whatever the phone's own signal bars say. */
export const online = store(navigator.onLine);

export class ApiError extends Error {
  status: number; code: string; field?: string; warnings?: { drug: string; allergy: string }[]; visitId?: string;
  constructor(status: number, b: any) { super(b.message); this.status = status; this.code = b.error; this.field = b.field; this.warnings = b.warnings; this.visitId = b.visitId; }
  get offline() { return this.status === 0; }
}
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function api<T = any>(method: string, url: string, body?: unknown, key?: string): Promise<T> {
  const ctl = new AbortController();
  const isBlob = body instanceof Blob;
  const timer = setTimeout(() => ctl.abort(), isBlob ? 120_000 : 30_000);
  let res: Response, data: any;
  try {
    res = await fetch('/api' + url, {
      method, signal: ctl.signal, credentials: 'same-origin',
      headers: { ...(body === undefined ? {} : { 'Content-Type': isBlob ? body.type.split(';')[0] : 'application/json' }), ...(key ? { 'Idempotency-Key': key } : {}) },
      body: body === undefined ? undefined : isBlob ? body : JSON.stringify(body),
    });
    data = await res.json();
  } catch {
    online.set(false);
    throw new ApiError(0, { error: 'offline', message: 'No network. Check your signal and try again.' });
  } finally { clearTimeout(timer); }
  if (!online.get()) { online.set(true); void flush(); }
  if (res.ok) return data;
  if (res.status === 401 && data.error === 'signed_out' && me.get()) { me.set(null); }
  if (data.error === 'must_change_password' || data.error === 'must_set_2fa') void loadMe();
  throw new ApiError(res.status, data);
}

// --- Storage on the phone (IndexedDB). On a shared phone it lives in memory only and is gone when the app closes.
type StoreName = 'cache' | 'outbox' | 'drafts';
const memory: Record<StoreName, Map<string, any>> = { cache: new Map(), outbox: new Map(), drafts: new Map() };
let dbp: Promise<IDBDatabase | null> | null = null;
const openDb = () => (dbp ??= new Promise((ok) => {
  try {
    const r = indexedDB.open('kolacare', 1);
    r.onupgradeneeded = () => ['cache', 'outbox', 'drafts'].forEach((s) => r.result.createObjectStore(s));
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ok(null);
  } catch { ok(null); }
}));
async function idb<T>(s: StoreName, mode: IDBTransactionMode, fn: (o: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((ok) => {
    try {
      const t = db.transaction(s, mode), r = fn(t.objectStore(s));
      t.oncomplete = () => ok(r.result as T);
      t.onerror = t.onabort = () => ok(undefined); // full or broken storage must never stop the app
    } catch { ok(undefined); }
  });
}
export async function load<T>(s: StoreName, key: string): Promise<T | undefined> {
  return memory[s].has(key) ? memory[s].get(key) : sharedPhone.get() ? undefined : idb<T>(s, 'readonly', (o) => o.get(key));
}
export async function save(s: StoreName, key: string, value: unknown) {
  memory[s].set(key, value);
  if (!sharedPhone.get()) await idb(s, 'readwrite', (o) => o.put(value, key));
}
export async function drop(s: StoreName, key: string) {
  memory[s].delete(key);
  await idb(s, 'readwrite', (o) => o.delete(key));
}
async function wipe(s: StoreName) { memory[s].clear(); await idb(s, 'readwrite', (o) => o.clear()); }

// --- Reading: show what we have at once, then refresh
const watchers = new Set<{ url: string; reload: () => void }>();
/** Reload every open screen that shows data from these addresses. */
export function refresh(...prefixes: string[]) {
  for (const w of [...watchers]) if (!prefixes.length || prefixes.some((p) => w.url.startsWith(p))) w.reload();
}
export function useData<T = any>(url: string | null) {
  const [s, set] = useState<{ url: string | null; data?: T; at?: number; error?: ApiError }>({ url });
  const current = useRef(url);
  current.current = url;
  const reload = useCallback(async () => {
    if (!url) return;
    const uid = me.get()?.id;
    try {
      const data = await api<T>('GET', url);
      if (current.current === url) set({ url, data, at: Date.now() });
      if (uid && uid === me.get()?.id) void save('cache', `${uid}:${url}`, { data, at: Date.now() });
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 404 || err.status === 403) {
        // No longer ours to see: forget the copy on this phone too.
        if (uid) { void drop('cache', `${uid}:${url}`); void drop('cache', `${uid}:${url}/messages`); }
        if (current.current === url) set({ url, error: err });
      } else if (current.current === url) set((p) => ({ ...(p.url === url ? p : { url }), error: e as ApiError }));
    }
  }, [url]);
  useEffect(() => {
    if (!url) return;
    let live = true;
    void load<{ data: T; at: number }>('cache', `${me.get()?.id}:${url}`).then((c) => {
      if (live && c) set((p) => (p.url === url && p.data !== undefined ? p : { url, data: c.data, at: c.at, error: p.url === url ? p.error : undefined }));
    });
    const w = { url, reload };
    watchers.add(w);
    void reload();
    return () => { live = false; watchers.delete(w); };
  }, [url]);
  const now = s.url === url ? s : { url, data: undefined, at: undefined, error: undefined };
  return { data: now.data as T | undefined, at: now.at, error: now.error, loading: now.data === undefined && !now.error, reload };
}

// --- Writing: things that can wait for a signal go in the outbox
export interface Waiting { id: string; uid: string; method: string; url: string; body: unknown; label: string; at: number; error?: string }
export const outbox = store<Waiting[]>([]);
const mine = async () => {
  const stored = sharedPhone.get() ? [] : (await idb<Waiting[]>('outbox', 'readonly', (o) => o.getAll())) ?? [];
  const byId = new Map([...stored, ...memory.outbox.values()].map((w: Waiting) => [w.id, w]));
  return [...byId.values()].filter((w) => w.uid === me.get()?.id).sort((a, b) => a.at - b.at);
};
const syncOutbox = async () => outbox.set(await mine());

/** Send now if we can. If there is no network, keep it on the phone and send it later, exactly once. */
export async function sendOrKeep<T = any>(method: string, url: string, body: unknown, label: string): Promise<{ sent: true; data: T } | { sent: false }> {
  const id = newKey();
  const queued = outbox.get().some((w) => !w.error && w.url === url); // keep messages in the order they were written
  if (!queued) {
    try { return { sent: true, data: await api<T>(method, url, body, id) }; }
    catch (e) { if (!(e as ApiError).offline) throw e; }
  }
  await save('outbox', id, { id, uid: me.get()!.id, method, url, body, label, at: Date.now() } satisfies Waiting);
  await syncOutbox();
  return { sent: false };
}
let flushing = false;
export async function flush() {
  if (flushing || !me.get()) return;
  flushing = true;
  try {
    for (const w of await mine()) {
      if (w.error) continue;
      try {
        await api(w.method, w.url, w.body, w.id);
        await drop('outbox', w.id);
        refresh();
      } catch (e) {
        const err = e as ApiError;
        if (err.offline || err.status >= 500 || err.status === 429 || err.status === 401) break;
        await save('outbox', w.id, { ...w, error: err.message }); // the server said no: show the person why
      }
    }
  } finally { flushing = false; await syncOutbox(); }
}
export async function discard(id: string) { await drop('outbox', id); await syncOutbox(); }

addEventListener('online', () => { online.set(true); void flush(); refresh(); });
addEventListener('offline', () => online.set(false));
setInterval(() => {
  if (!me.get() || document.hidden) return;
  if (!online.get()) void api('GET', '/health').then(() => refresh(), () => {});
  else if (outbox.get().some((w) => !w.error)) void flush();
}, 15_000);

/** Patients, their parents, and health workers sitting with them. */
export const patientSide = () => ['patient', 'worker'].includes(me.get()?.role ?? '');

// --- Family
export interface Child { id: string; name: string; code: string; age: number; grown: boolean; sex?: string; relation?: string; carers?: string[]; visit?: { id: string; status: string; startsAt: number | null } | null }

// --- Session
const remembered = {
  get: (): Me | null => {
    try {
      const r = JSON.parse(localStorage.getItem('me') || 'null');
      // Staff phones hold other people's records, so they stop opening offline after 12 hours.
      // Health workers get a week, because the places they work may have no network at all.
      return r && (r.m.role === 'patient' || Date.now() - r.at < (r.m.role === 'worker' ? 7 * 24 : 12) * 3_600_000) ? r.m : null;
    } catch { return null; }
  },
  set: (m: Me | null) => { try { if (m && !sharedPhone.get()) localStorage.setItem('me', JSON.stringify({ m, at: Date.now() })); else localStorage.removeItem('me'); } catch { /* private mode */ } },
};
export async function signedIn(m: Me) {
  const last = localStorage.getItem('uid');
  if (last !== m.id) careFor('');
  if (last !== m.id || sharedPhone.get()) { await wipe('cache'); await wipe('drafts'); }
  localStorage.setItem('uid', m.id);
  remembered.set(m);
  me.set(m);
  await syncOutbox();
  void flush();
}
export async function loadMe() {
  try { await signedIn(await api<Me>('GET', '/auth/me')); }
  catch (e) {
    const err = e as ApiError;
    if (err.status === 401) { remembered.set(null); me.set(null); await wipe('cache'); }
    else { const m = remembered.get(); if (m) { me.set(m); await syncOutbox(); } } // offline: open with what is on the phone
  }
}
export async function signOut() {
  await api('POST', '/auth/logout');
  remembered.set(null);
  for (const w of await mine()) await drop('outbox', w.id);
  await wipe('cache'); await wipe('drafts');
  outbox.set([]);
  careFor('');
  me.set(null);
}

export interface Config { clinicName: string; helpPhone: string; teenPrivacyFrom: number; emergency: { label: string; number: string }[]; smsReset: boolean }
const savedConfig = () => { try { return JSON.parse(localStorage.getItem('config')!) as Config; } catch { return null; } };
export const clinic = store<Config>(savedConfig() ?? { clinicName: 'KolaCare', helpPhone: '', teenPrivacyFrom: 0, emergency: [{ label: 'Police', number: '911' }, { label: 'Public health line', number: '4455' }], smsReset: false });
/** Old enough to keep things from parents, by this clinic's rule. */
export const isTeen = (age?: number) => { const from = clinic.get().teenPrivacyFrom; return !!from && age !== undefined && age >= from && age < 18; };
export const loadConfig = () => api<Config>('GET', '/config').then((c) => { clinic.set(c); localStorage.setItem('config', JSON.stringify(c)); }, () => {});
