import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyError } from 'fastify';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from './config.ts';
import { open, seal, sha256 } from './crypto.ts';
import { one, run } from './db.ts';
import { forbidden, HttpError } from './http.ts';
import { connect } from './realtime.ts';
import { COOKIE, readSession } from './sessions.ts';
import adminRoutes from './routes/admin.ts';
import authRoutes from './routes/auth.ts';
import careRoutes from './routes/care.ts';
import familyRoutes from './routes/family.ts';
import outreachRoutes from './routes/outreach.ts';
import problemRoutes from './routes/problems.ts';
import patientRoutes from './routes/patients.ts';
import visitRoutes from './routes/visits.ts';

const ANYONE = ['patient', 'worker', 'doctor', 'nurse', 'admin'] as const;

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({
    // Log method and path only: query strings can hold names, bodies can hold anything.
    logger: opts.logger ? { serializers: { req: (r) => ({ method: r.method, url: r.url?.replace(/\?.*/, '') }) } } : false,
    // Believe only the proxy directly in front of us, so visitors cannot fake their address.
    trustProxy: config.trustProxy ? (_addr: string, hop: number) => hop === 0 : false, bodyLimit: 128 * 1024,
  });

  app.addHook('onRoute', (r) => {
    if (r.url.startsWith('/api') && r.method !== 'HEAD' && !r.config?.public && !r.config?.roles) {
      throw new Error(`${r.method} ${r.url} does not say who may use it`);
    }
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'blob:', 'data:'], mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", config.publicUrl.replace(/^http/, 'ws')].filter(Boolean), objectSrc: ["'none'"], frameAncestors: ["'none'"],
        baseUri: ["'none'"], formAction: ["'self'"], upgradeInsecureRequests: config.secureCookies ? [] : null,
      },
    },
    strictTransportSecurity: config.secureCookies,
    referrerPolicy: { policy: 'no-referrer' },
  });
  app.addHook('onSend', async (_req, reply) => { reply.header('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()'); });
  await app.register(compress, { global: true, threshold: 1024, encodings: ['br', 'gzip'] });
  await app.register(cookie);
  // Mobile networks put many phones behind one address, so signed-in people are limited per session, not per address.
  await app.register(rateLimit, {
    max: 400, timeWindow: '1 minute',
    // Only a real session counts: otherwise made-up cookies would dodge the limit.
    keyGenerator: (req) => (readSession(req) ? sha256(req.cookies[COOKIE]!) : req.ip),
    allowList: (req) => !req.url.startsWith('/api'),
    errorResponseBuilder: () => new HttpError(429, 'slow_down', 'Too many tries. Wait a minute, then try again.'),
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  app.addContentTypeParser(['image/jpeg', 'image/webp', 'audio/webm', 'audio/mp4', 'audio/ogg'], { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 }, (_r, body, done) => done(null, body));

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api')) return;
    reply.header('Cache-Control', 'no-store');
    const isSocket = req.headers.upgrade?.toLowerCase() === 'websocket';
    if (isSocket || !['GET', 'HEAD'].includes(req.method)) {
      const origin = req.headers.origin;
      const allowed = origin && (origin === config.publicUrl || URL.parse(origin)?.host === req.host);
      if (origin ? !allowed : isSocket || req.headers['sec-fetch-site'] === 'cross-site') throw forbidden('Request came from another site.');
    }
    const c = req.routeOptions.config;
    const user = readSession(req);
    if (user) req.user = user;
    if (c.public || !req.routeOptions.url) return;
    if (!user) throw new HttpError(401, 'signed_out', 'Please sign in again.');
    if (!c.roles?.includes(user.role)) throw forbidden();
    if (c.beforeSetup) return;
    if (user.must_change) throw new HttpError(403, 'must_change_password', 'Choose a new password first.');
    if (config.requireStaff2fa && user.role !== 'patient' && !user.totp_on) throw new HttpError(403, 'must_set_2fa', 'Set up your authenticator app first.');
  });

  // Phones resend when they do not hear back. The same Idempotency-Key gets the first answer again instead of a second visit or message.
  app.addHook('preHandler', async (req, reply) => {
    const key = req.headers['idempotency-key'];
    if (!key || !req.user || !['POST', 'PUT', 'PATCH'].includes(req.method)) return;
    if (typeof key !== 'string' || key.length > 64) throw new HttpError(400, 'invalid', 'Bad Idempotency-Key.');
    const route = `${req.method} ${req.url}`;
    const claimed = run('INSERT INTO idempotency (user_id, key, route, created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', req.user.id, key, route, Date.now()).changes;
    if (claimed) { (req as any).idemKey = key; return; }
    const prev = one('SELECT * FROM idempotency WHERE user_id = ? AND key = ?', req.user.id, key);
    if (prev.route !== route) throw new HttpError(409, 'key_reused', 'That Idempotency-Key was used for something else.');
    if (!prev.status) throw new HttpError(503, 'busy', 'Still working on it. Try again in a moment.');
    return reply.code(prev.status).header('Idempotent-Replay', '1').send(open(prev.body_enc, 'idem'));
  });
  app.addHook('preSerialization', async (req, reply, payload) => {
    const key = (req as any).idemKey;
    if (key && reply.statusCode < 400) run('UPDATE idempotency SET status = ?, body_enc = ? WHERE user_id = ? AND key = ?', reply.statusCode, seal(payload, 'idem'), req.user.id, key);
    return payload;
  });
  app.addHook('onError', async (req) => {
    const key = (req as any).idemKey;
    if (key) run('DELETE FROM idempotency WHERE user_id = ? AND key = ? AND status = 0', req.user.id, key);
  });

  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.code, message: err.message, ...err.extra });
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err: { message: err.message, stack: err.stack } }, 'request failed');
    const message = status === 413 ? 'That file is too big.' : status === 500 ? 'Something went wrong on our side. Please try again.' : 'That request was not understood.';
    return reply.code(status).send({ error: status === 500 ? 'server_error' : 'invalid', message });
  });

  await app.register(async (api) => {
    api.get('/ws', { websocket: true, config: { roles: [...ANYONE] } }, (ws, req) => connect(ws as any, (req as any).user));
    api.get('/health', { config: { public: true } }, async () => ({ ok: !!one('SELECT 1') }));
    await api.register(authRoutes);
    await api.register(patientRoutes);
    await api.register(familyRoutes);
    await api.register(visitRoutes);
    await api.register(careRoutes);
    await api.register(outreachRoutes);
    await api.register(problemRoutes);
    await api.register(adminRoutes);
  }, { prefix: '/api' });

  const dist = resolve(import.meta.dirname, '../dist');
  if (existsSync(dist)) {
    await app.register(fastifyStatic, {
      root: dist, preCompressed: true, cacheControl: false,
      setHeaders: (res, path) => { res.header('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/assets') && existsSync(dist)) return reply.sendFile('index.html');
    return reply.code(404).send({ error: 'not_found', message: 'Not found.' });
  });
  return app;
}
