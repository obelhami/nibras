/**
 * Migrations additives — Tasks API polish + Module 9 Notifications + M06 Audit + Admin.
 */

import { db } from '../../db';
import { runNotificationsMigration } from './notifications';
import { runAuditMigration } from './audit';

export async function runTasksMigrations() {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_assignees (
      task_id    TEXT NOT NULL,
      user_email TEXT NOT NULL,
      assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (task_id, user_email),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS task_comments (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL,
      board_id    TEXT NOT NULL,
      author_email TEXT NOT NULL,
      content     TEXT NOT NULL,
      created_at  TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
    )
  `);

  try {
    await db.execute(`ALTER TABLE tasks ADD COLUMN risk_score INTEGER DEFAULT NULL`);
  } catch {}

  try {
    await db.execute(`ALTER TABLE tasks ADD COLUMN is_proactive INTEGER DEFAULT 0`);
  } catch {}

  console.log('✅ Tasks migrations applied');

  await db.execute(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      token       TEXT UNIQUE NOT NULL,
      user_email  TEXT NOT NULL,
      expires_at  TEXT NOT NULL,
      used_at     TEXT DEFAULT NULL,
      created_at  TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('✅ Password reset migrations applied');

  await runNotificationsMigration();
  await runAuditMigration();

  console.log('✅ Refresh token hashing migration noted (existing sessions invalidated on next use)');

  // Administration — colonne is_active sur users
  try {
    await db.execute(`ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
  } catch {}
  console.log('✅ is_active migration applied');

  // Table settings pour la config plateforme
  await db.execute(`
    CREATE TABLE IF NOT EXISTS settings (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL,
      description TEXT DEFAULT NULL,
      updated_by  TEXT DEFAULT NULL,
      updated_at  TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const defaultSettings: Array<[string, string, string]> = [
    ['kpi.overdue_threshold_hours', '24', 'Hours after due_date before a task is considered overdue'],
    ['kpi.review_saturation_threshold', '3', 'Max tasks in review before saturation alert'],
    ['kpi.overload_task_count', '10', 'Max active tasks per developer before overload warning'],
    ['kpi.blocked_time_warning_hours', '48', 'Hours in blocked status before blocker alert'],
    ['kpi.focus_min_score', '50', 'Minimum focus score before warning'],
  ];

  for (const [key, value, description] of defaultSettings) {
    try {
      await db.execute({
        sql: `INSERT OR IGNORE INTO settings (key, value, description) VALUES (?, ?, ?)`,
        args: [key, value, description],
      });
    } catch {}
  }

  console.log('✅ Settings migration applied');
}