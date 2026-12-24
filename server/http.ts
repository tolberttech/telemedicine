import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Role } from '../shared/constants.ts';
import { insert, one } from './db.ts';

export interface User {
  id: string; role: Role; name: string; phone: string | null;
  must_change: number; totp_on: number; session: string;
}
declare module 'fastify' {
  interface FastifyRequest { user: User }
  interface FastifyContextConfig {
    /** Anyone may call this route. */
    public?: boolean;
    /** Who may call this route. Every /api route must state `public` or `roles`, or the server will not start. */
    roles?: Role[];
    /** Allowed before a forced password change or authenticator set-up is finished. */
    beforeSetup?: boolean;
  }
}

export class HttpError extends Error {
  statusCode: number; code: string; extra?: object;
  constructor(statusCode: number, code: string, message: string, extra?: object) {
    super(message); this.statusCode = statusCode; this.code = code; this.extra = extra;
  }
}
export const notFound = (what = 'That page') => new HttpError(404, 'not_found', `${what} was not found.`);
export const forbidden = (msg = 'You do not have permission to do that.') => new HttpError(403, 'forbidden', msg);
export const conflict = (code: string, msg: string) => new HttpError(409, code, msg);

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue.path.join('.');
  throw new HttpError(400, 'invalid', issue.code === 'custom' || !field ? issue.message : `Please check "${field}": ${issue.message}`, { field });
}

export const text = (max: number, min = 1) => z.string().trim().min(min, 'This cannot be empty').max(max, 'This is too long');
export const optText = (max: number) => z.string().trim().max(max, 'This is too long').default('');
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a full date')
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d, 'That date does not exist');

/** Detail must never contain clinical information: admins can read this log. */
export function audit(req: FastifyRequest | null, action: string, o: { actor?: string; patient?: string; entity?: string; detail?: string } = {}) {
  insert('audit_log', {
    at: Date.now(), actor_id: o.actor ?? req?.user?.id ?? null, action,
    patient_id: o.patient ?? null, entity_id: o.entity ?? null, detail: o.detail ?? null, ip: req?.ip ?? null,
  });
}

/** Screens refresh often on poor networks, so repeated views within 30 minutes count as one. */
export function auditView(req: FastifyRequest, patientId: string) {
  if (req.user.id === patientId) return;
  const recent = one(`SELECT 1 FROM audit_log WHERE patient_id = ? AND actor_id = ? AND action = 'record.view' AND at > ?`, patientId, req.user.id, Date.now() - 30 * 60_000);
  if (!recent) audit(req, 'record.view', { patient: patientId });
}

export const today = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);
export function ageOn(dob: string, day = today()) {
  const [y, m, d] = dob.split('-').map(Number), [Y, M, D] = day.split('-').map(Number);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
}
