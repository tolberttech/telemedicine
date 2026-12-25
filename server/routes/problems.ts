import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PROBLEMS } from '../../shared/constants.ts';
import { newId, open, seal } from '../crypto.ts';
import { all, insert, run } from '../db.ts';
import { audit, notFound, optText, parse, text } from '../http.ts';
import { writtenAt } from './patients.ts';

/** People tell the clinic what is not working. Admins read these, so the screen asks people to leave out health details. */
export default async function (api: FastifyInstance) {
  const admin = { config: { roles: ['admin'] as any } };
  api.post('/problems', { config: { roles: ['patient', 'worker', 'doctor', 'nurse', 'admin'] } }, async (req) => {
    const b = parse(z.object({ kind: z.enum(Object.keys(PROBLEMS) as [keyof typeof PROBLEMS]), text: text(1000), device: optText(200), writtenAt: z.number().optional() }), req.body);
    const id = newId(), now = Date.now();
    insert('problems', { id, user_id: req.user.id, kind: b.kind, text_enc: seal(b.text, 'problem'), device: b.device, written_at: writtenAt(b.writtenAt, now), created_at: now });
    audit(req, 'problem.report', { entity: id });
    return { id };
  });
  api.get('/admin/problems', admin, async () => all(`SELECT p.*, u.name, u.role, u.phone FROM problems p JOIN users u ON u.id = p.user_id ORDER BY p.done_at IS NOT NULL, p.created_at DESC LIMIT 200`)
    .map((p) => ({ id: p.id, kind: p.kind, text: open(p.text_enc, 'problem'), device: p.device, writtenAt: p.written_at, doneAt: p.done_at, name: p.name, role: p.role, phone: p.phone })));
  api.post<{ Params: { id: string } }>('/admin/problems/:id/done', admin, async (req) => {
    const { done } = parse(z.object({ done: z.boolean() }), req.body);
    if (!run('UPDATE problems SET done_at = ?, done_by = ? WHERE id = ?', done ? Date.now() : null, done ? req.user.id : null, req.params.id).changes) throw notFound('That report');
    audit(req, 'problem.done', { entity: req.params.id, detail: done ? 'solved' : 'opened again' });
    return { ok: true };
  });
}
