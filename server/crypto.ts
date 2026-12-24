import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';

export const newId = () => randomBytes(12).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// --- Field encryption (AES-256-GCM). `context` is authenticated, so a value copied into another column will not decrypt.
export function encryptBytes(data: Buffer, context: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', config.key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
}
export function decryptBytes(data: Buffer, context: string): Buffer {
  if (data[0] !== 1) throw new Error('Unknown encryption version');
  const d = createDecipheriv('aes-256-gcm', config.key, data.subarray(1, 13)).setAAD(Buffer.from(context));
  d.setAuthTag(data.subarray(13, 29));
  return Buffer.concat([d.update(data.subarray(29)), d.final()]);
}
export const seal = (value: unknown, context: string) => encryptBytes(Buffer.from(JSON.stringify(value)), context);
export const open = <T = any>(data: Buffer | null, context: string): T | null =>
  data ? JSON.parse(decryptBytes(data, context).toString()) : null;

// --- Passwords
const kdf = (pw: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(pw.normalize('NFKC'), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(k))));
export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `s1$${salt.toString('base64')}$${(await kdf(pw, salt)).toString('base64')}`;
}
/** For children who are only reached through a parent's account: no password matches this. */
export const NO_LOGIN = '!';
const DUMMY = `s1$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`;
/** With no stored hash it still does the work, so timing does not reveal which phone numbers have accounts. */
export async function verifyPassword(pw: string, stored?: string) {
  if (stored === NO_LOGIN) stored = undefined;
  const [, salt, hash] = (stored ?? DUMMY).split('$');
  return timingSafeEqual(await kdf(pw, Buffer.from(salt, 'base64')), Buffer.from(hash, 'base64')) && !!stored;
}

// --- Authenticator codes (RFC 6238)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret() {
  return [...randomBytes(32)].map((b) => B32[b & 31]).join('');
}
function b32decode(s: string) {
  const bits = [...s].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
}
export function totpAt(secret: string, step: number) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', b32decode(secret)).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the matching time step, or null. Steps at or before `lastStep` are refused so a code works once. */
export function checkTotp(secret: string, code: string, lastStep = 0): number | null {
  const now = Math.floor(Date.now() / 30_000);
  for (const s of [now, now - 1, now + 1]) if (s > lastStep && totpAt(secret, s) === code) return s;
  return null;
}

// --- Short human-readable codes: no 0/O, 1/I/L, U
const CODE = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export function humanCode(length: number) {
  let out = '';
  while (out.length < length) {
    const b = randomBytes(1)[0];
    if (b < 240) out += CODE[b % 30];
  }
  return out;
}
