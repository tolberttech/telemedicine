import { TIME_ZONE } from '../../shared/constants.ts';
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, ...o });
const T = f({ hour: 'numeric', minute: '2-digit', hour12: true }), D = f({ weekday: 'short', day: 'numeric', month: 'short' }), Y = f({ day: 'numeric', month: 'short', year: 'numeric' }), W = f({ weekday: 'short' });
const DAY = 86_400_000;
export const ymd = (at = Date.now()) => new Date(at).toISOString().slice(0, 10); // Liberia is on GMT all year
export const time = (at: number) => T.format(at).toUpperCase();
export function day(at: number) {
  const d = Date.parse(ymd(at)) - Date.parse(ymd());
  return d === 0 ? 'Today' : d === DAY ? 'Tomorrow' : d === -DAY ? 'Yesterday' : Math.abs(d) > 300 * DAY ? Y.format(at) : D.format(at);
}
export const dayTime = (at: number) => `${day(at)}, ${time(at)}`;
// A calendar date has no time zone. Liberia was 44 minutes behind GMT until 1972, which would show older birth dates one day early.
const CAL = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
export const date = (at: number | string) => (typeof at === 'string' ? CAL.format(Date.parse(at)) : Y.format(at));
export const weekday = (at: number) => W.format(at);
export function ago(at: number) {
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim() : `${Math.floor(m / 1440)} days`;
}
export const clock = (min: number) => time(Date.parse('2024-01-01') + min * 60_000);
export const mb = (b: number) => `${(b / 1_048_576).toFixed(1)} MB`;
export const rxCode = (c: string) => `${c.slice(0, 5)}-${c.slice(5)}`;
export const MODE = { video: 'Video', audio: 'Voice call', chat: 'Chat' } as const;
export const STATUS = { booked: 'Booked', waiting: 'Waiting', in_progress: 'Happening now', completed: 'Finished', cancelled: 'Cancelled', no_show: 'Missed' } as const;
export const URGENCY = { routine: 'Can wait', soon: 'See soon', urgent: 'Urgent' } as const;
