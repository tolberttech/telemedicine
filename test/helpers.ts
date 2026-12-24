process.env.DB_FILE = ':memory:';
process.env.DATA_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.NODE_ENV = 'test';
process.env.SMS_WEBHOOK_URL ??= 'http://127.0.0.1:9/never';
const { buildApp } = await import('../server/app.ts');
const { hashPassword, newId } = await import('../server/crypto.ts');
const { insert } = await import('../server/db.ts');

export const PW = 'palm-river-canoe';
const hash = await hashPassword(PW);
export const app = await buildApp();
let n = 1000;

export class Client {
  cookie = ''; id = ''; phone = ''; ip = `10.0.${Math.floor(n / 250)}.${n % 250}`;
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await app.inject({ method: method as any, url: '/api' + url, payload: body as any, remoteAddress: this.ip, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers } });
    const set = r.headers['set-cookie'];
    if (set) this.cookie = String(set).split(';')[0];
    let json: any = null;
    try { json = r.json(); } catch { /* not JSON */ }
    return { status: r.statusCode, body: json, raw: r };
  }
  get = (u: string) => this.req('GET', u);
  post = (u: string, b: unknown = {}, h?: Record<string, string>) => this.req('POST', u, b, h);
  async login() { const r = await this.post('/auth/login', { login: this.phone, password: PW }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return this; }
}
export async function staff(role: 'worker' | 'doctor' | 'nurse' | 'admin', opts: { prescribe?: boolean; hours?: boolean } = {}) {
  const c = new Client(); c.id = newId(); c.phone = `+23177${String(++n).padStart(7, '0')}`;
  insert('users', { id: c.id, role, name: `${role} ${n}`, phone: c.phone, password_hash: hash, created_at: Date.now() });
  if (role === 'doctor' || role === 'nurse') insert('providers', { user_id: c.id, licence_no: 'L1', can_prescribe: (opts.prescribe ?? role === 'doctor') ? 1 : 0 });
  if (opts.hours) for (let d = 0; d < 7; d++) insert('availability', { provider_id: c.id, weekday: d, start_min: 0, end_min: 1440 });
  return c.login();
}
export const person = (over: object = {}) => ({ name: 'Test Patient', dob: '1990-05-05', sex: 'female', county: 'Lofa', community: 'Zorzor', travelTime: 'over_3h', consent: true, ...over });
export async function patient(over: object = {}) {
  const c = new Client(); c.phone = `+23188${String(++n).padStart(7, '0')}`;
  const r = await c.post('/auth/register', person({ phone: c.phone, password: PW, ...over }));
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  c.id = r.body.id;
  return c;
}
export const note = { complaint: 'Fever', findings: 'Hot', diagnosis: 'Malaria', plan: 'Test and treat', advice: 'Drink water', disposition: 'home' };
export async function started(p: Client, d: Client, reason = 'Fever') {
  const v = (await p.post('/visits', { mode: 'chat', reason })).body;
  const r = await d.post(`/visits/${v.id}/start`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return v.id as string;
}
