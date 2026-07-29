/**
 * Administration — Dev 1
 *
 * GET   /admin/users                  → liste tous les utilisateurs (Admin)
 * PATCH /admin/users/:email/role      → attribuer n'importe quel rôle (Admin)
 * PATCH /admin/users/:email/suspend   → suspendre un utilisateur
 * PATCH /admin/users/:email/activate  → réactiver un utilisateur
 * GET   /admin/settings               → lire la config plateforme
 * PATCH /admin/settings/:key          → modifier un seuil KPI / config
 */

import { Elysia, t } from 'elysia';
import { db } from '../../db';
import { requirePermission } from '../lib/guard';
import { logAuditEvent } from '../lib/audit';
import { forbidden, notFound, validationError } from '../lib/errors';

export default new Elysia()

  // ── GET /admin/users ────────────────────────────────────────────────────────
  .get('/admin/users', async ({ headers, set }) => {
    const admin = await requirePermission(headers.authorization, 'manage_users', set);
    if (!admin) return forbidden(set, 'Admin only');

    const result = await db.execute(
      `SELECT id, username, email, role, is_verified, is_active, created_at
       FROM users ORDER BY created_at DESC`
    );
    return { users: result.rows };
  })

  // ── PATCH /admin/users/:email/role ─────────────────────────────────────────
  .patch('/admin/users/:email/role', async ({ headers, params, body, set }) => {
    const admin = await requirePermission(headers.authorization, 'manage_users', set);
    if (!admin) return forbidden(set, 'Admin only');

    const { role } = body;
    const ALL_ROLES = ['developer', 'manager', 'admin'];
    if (!ALL_ROLES.includes(role)) {
      set.status = 400;
      return { message: 'Invalid role. Must be one of: developer, manager, admin.' };
    }

    if (params.email === admin.email && role !== 'admin') {
      set.status = 403;
      return { message: 'An Admin cannot change their own role.' };
    }

    const result = await db.execute({
      sql: 'SELECT email, role FROM users WHERE email = ?',
      args: [params.email],
    });
    const target = result.rows[0] as unknown as { email: string; role: string | null } | undefined;
    if (!target) return notFound(set, 'User not found');

    await db.execute({ sql: 'UPDATE users SET role = ? WHERE email = ?', args: [role, params.email] });

    await logAuditEvent({
      action: 'role_assigned',
      actorEmail: admin.email,
      targetType: 'user',
      targetId: params.email,
      details: { from: target.role, to: role, type: 'admin_assignment' },
    });

    return { message: `Role updated to ${role} for ${params.email}.`, previous_role: target.role, new_role: role };
  }, {
    params: t.Object({ email: t.String() }),
    body: t.Object({ role: t.String() }),
  })

  // ── PATCH /admin/users/:email/suspend ──────────────────────────────────────
  .patch('/admin/users/:email/suspend', async ({ headers, params, set }) => {
    const admin = await requirePermission(headers.authorization, 'manage_users', set);
    if (!admin) return forbidden(set, 'Admin only');

    if (params.email === admin.email) {
      set.status = 403;
      return { message: 'An Admin cannot suspend their own account.' };
    }

    const result = await db.execute({
      sql: 'SELECT email, is_active FROM users WHERE email = ?',
      args: [params.email],
    });
    const target = result.rows[0] as unknown as { email: string; is_active: number | null } | undefined;
    if (!target) return notFound(set, 'User not found');

    if (target.is_active === 0) {
      set.status = 409;
      return { message: 'User is already suspended.' };
    }

    await db.execute({ sql: 'UPDATE users SET is_active = 0 WHERE email = ?', args: [params.email] });

    // Révoque toutes les sessions actives
    await db.execute({ sql: 'DELETE FROM refresh_tokens WHERE email = ?', args: [params.email] });

    await logAuditEvent({
      action: 'user_suspended',
      actorEmail: admin.email,
      targetType: 'user',
      targetId: params.email,
    });

    return { message: `User ${params.email} suspended and all sessions revoked.` };
  }, { params: t.Object({ email: t.String() }) })

  // ── PATCH /admin/users/:email/activate ─────────────────────────────────────
  .patch('/admin/users/:email/activate', async ({ headers, params, set }) => {
    const admin = await requirePermission(headers.authorization, 'manage_users', set);
    if (!admin) return forbidden(set, 'Admin only');

    const result = await db.execute({
      sql: 'SELECT email, is_active FROM users WHERE email = ?',
      args: [params.email],
    });
    const target = result.rows[0] as unknown as { email: string; is_active: number | null } | undefined;
    if (!target) return notFound(set, 'User not found');

    if (target.is_active !== 0) {
      set.status = 409;
      return { message: 'User is already active.' };
    }

    await db.execute({ sql: 'UPDATE users SET is_active = 1 WHERE email = ?', args: [params.email] });

    await logAuditEvent({
      action: 'user_activated',
      actorEmail: admin.email,
      targetType: 'user',
      targetId: params.email,
    });

    return { message: `User ${params.email} reactivated.` };
  }, { params: t.Object({ email: t.String() }) })

  // ── GET /admin/settings ─────────────────────────────────────────────────────
  .get('/admin/settings', async ({ headers, set }) => {
    const admin = await requirePermission(headers.authorization, 'manage_users', set);
    if (!admin) return forbidden(set, 'Admin only');

    const result = await db.execute(
      `SELECT key, value, description, updated_by, updated_at FROM settings ORDER BY key ASC`
    );
    return { settings: result.rows };
  })

  // ── PATCH /admin/settings/:key ──────────────────────────────────────────────
  .patch('/admin/settings/:key', async ({ headers, params, body, set }) => {
    const admin = await requirePermission(headers.authorization, 'manage_users', set);
    if (!admin) return forbidden(set, 'Admin only');

    const { value } = body;
    if (!value?.trim()) return validationError(set, 'value is required');

    const result = await db.execute({
      sql: 'SELECT key FROM settings WHERE key = ?',
      args: [params.key],
    });
    if (result.rows.length === 0) return notFound(set, `Setting key '${params.key}' not found`);

    await db.execute({
      sql: `UPDATE settings SET value = ?, updated_by = ?, updated_at = datetime('now') WHERE key = ?`,
      args: [value.trim(), admin.email, params.key],
    });

    await logAuditEvent({
      action: 'role_assigned',
      actorEmail: admin.email,
      targetType: 'settings',
      targetId: params.key,
      details: { key: params.key, new_value: value.trim() },
    });

    return { message: `Setting '${params.key}' updated.`, key: params.key, value: value.trim() };
  }, {
    params: t.Object({ key: t.String() }),
    body: t.Object({ value: t.String() }),
  });