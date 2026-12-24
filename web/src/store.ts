import { useEffect, useState } from 'preact/hooks';

/** A value many screens share. */
export function store<T>(value: T) {
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) { if (next !== value) { value = next; subs.forEach((f) => f()); } },
    use(): T {
      const [seen, setSeen] = useState({ value });
      useEffect(() => {
        const f = () => setSeen({ value });
        subs.add(f);
        if (seen.value !== value) f();
        return () => { subs.delete(f); };
      }, []);
      return value;
    },
  };
}

// --- Navigation
export const path = store(location.pathname + location.search);
export function go(to: string, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  path.set(to);
  scrollTo(0, 0);
}
addEventListener('popstate', () => path.set(location.pathname + location.search));

// --- Whose care is on screen: '' is the signed-in person, otherwise a child they look after
const read = () => { try { return sessionStorage.getItem('for') ?? ''; } catch { return ''; } };
export const caringFor = store(read());
export function careFor(id: string) {
  try { if (id) sessionStorage.setItem('for', id); else sessionStorage.removeItem('for'); } catch { /* private mode */ }
  caringFor.set(id);
}

// --- Short messages at the bottom of the screen
export const toast = store<{ text: string; bad?: boolean } | null>(null);
let timer = 0;
export function say(text: string, bad = false) {
  clearTimeout(timer);
  toast.set({ text, bad });
  timer = window.setTimeout(() => toast.set(null), bad ? 7000 : 4000);
}

// --- Device settings. "Shared phone" means nothing personal is written to this device.
const flag = (key: string) => ({
  get: () => { try { return localStorage.getItem(key) === '1'; } catch { return false; } },
  set: (on: boolean) => { try { if (on) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch { /* private mode */ } },
});
export const sharedPhone = flag('shared');
export const dataSaver = flag('saver');
