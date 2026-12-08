import { db } from '../db.js';
import { hashPassword } from '../crypto.js';

export default async function admin(app) {
  const guard = { preHandler: app.requireAdmin };

  app.get('/admin/users', guard, async () =>
    db.prepare('SELECT id, email, display_name AS name, role FROM users ORDER BY id').all());

  app.post('/admin/users', {
    ...guard,
    schema: { body: {
      type: 'object', required: ['email', 'name', 'password'], additionalProperties: false,
      properties: {
        email: { type: 'string', maxLength: 254, pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
        name: { type: 'string', minLength: 1, maxLength: 80 },
        password: { type: 'string', minLength: 10, maxLength: 200 },
        role: { type: 'string', enum: ['admin', 'member'] }
      } } }
  }, async (req, reply) => {
    const { email, name, password, role = 'member' } = req.body;
    try {
      db.prepare('INSERT INTO users (email, display_name, password_hash, role) VALUES (?,?,?,?)')
        .run(email.trim().toLowerCase(), name.trim(), await hashPassword(password), role);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) return reply.code(409).send({ error: 'That email already has an account.' });
      throw err;
    }
    return reply.code(201).send({ ok: true });
  });

  app.delete('/admin/users/:id', guard, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return reply.code(404).send({ error: 'User not found.' });
    const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id);
    if (!user) return reply.code(404).send({ error: 'User not found.' });
    if (id === req.user.id) return reply.code(409).send({ error: 'You cannot remove your own account.' });
    const result = db.prepare(`DELETE FROM users
      WHERE id = ? AND (role != 'admin' OR EXISTS (
        SELECT 1 FROM users AS remaining WHERE remaining.role = 'admin' AND remaining.id != users.id
      ))`).run(id);
    if (!result.changes) {
      const exists = db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
      return exists
        ? reply.code(409).send({ error: 'You cannot remove the last admin.' })
        : reply.code(404).send({ error: 'User not found.' });
    }
    return { ok: true };
  });
}
