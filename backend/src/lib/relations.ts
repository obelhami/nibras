/**
 * Lot D — board ↔ project ↔ team integrity.
 *
 * Every rule the action plan asks for ("no active board without a project",
 * "no project–team detach while a board uses the pair", "no deletion leaves an
 * orphaned board/task") reduces to a handful of relationship questions. They
 * live here so boards/projects/teams routes all answer them the same way
 * instead of each re-deriving the joins.
 *
 * These are deliberately plain queries, not guards: they return facts, and the
 * route decides the status code. When Lot C lands its assert*Scope guards the
 * *authorization* half moves there; the *integrity* half below stays.
 */

import { db } from '../../db';

/** A task still counts as live work until it reaches a terminal column. */
export const CLOSED_TASK_STATUSES = ['done', 'closed', 'completed'];

const CLOSED_PLACEHOLDERS = CLOSED_TASK_STATUSES.map(() => '?').join(', ');

export type BoardSummary = { id: string; title: string };

/** BR-07: a manager is only responsible for the teams they actually manage. */
export async function isManagerOfTeam(teamId: string | null | undefined, userId: string): Promise<boolean> {
  if (!teamId) return false;

  const result = await db.execute({
    sql: 'SELECT 1 FROM teams WHERE id = ? AND manager_id = ? LIMIT 1',
    args: [teamId, userId],
  });

  return result.rows.length > 0;
}

/** Is this team attached to this project (project_teams)? */
export async function isProjectLinkedToTeam(projectId: string, teamId: string): Promise<boolean> {
  const result = await db.execute({
    sql: 'SELECT 1 FROM project_teams WHERE project_id = ? AND team_id = ? LIMIT 1',
    args: [projectId, teamId],
  });

  return result.rows.length > 0;
}

/**
 * The manager responsible for a project–team pair: the team's manager, or an
 * admin. Used before a board is allowed to bind the two together.
 */
export async function isResponsibleForProjectTeam(
  projectId: string,
  teamId: string,
  user: { id: string; role: string | null },
): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (await isManagerOfTeam(teamId, user.id)) return true;

  // The project's creator keeps responsibility over pairs they set up.
  const result = await db.execute({
    sql: 'SELECT 1 FROM projects WHERE id = ? AND CAST(created_by AS REAL) = CAST(? AS REAL) LIMIT 1',
    args: [projectId, user.id],
  });

  return result.rows.length > 0;
}

/** Non-archived boards — the ones the "must have a project" rule applies to. */
export async function countActiveTasksOnBoard(boardId: string): Promise<number> {
  const result = await db.execute({
    sql: `SELECT COUNT(*) AS count FROM tasks
          WHERE board_id = ? AND status_slug NOT IN (${CLOSED_PLACEHOLDERS})`,
    args: [boardId, ...CLOSED_TASK_STATUSES],
  });

  return Number((result.rows[0] as unknown as { count: number | string } | undefined)?.count ?? 0);
}

/** Active boards attached to a team — blocks team deletion / member teardown. */
export async function findActiveBoardsForTeam(teamId: string): Promise<BoardSummary[]> {
  const result = await db.execute({
    sql: 'SELECT id, title FROM boards WHERE team_id = ? AND archived_at IS NULL',
    args: [teamId],
  });

  return result.rows as unknown as BoardSummary[];
}

/** Active boards pointing at a project — blocks project deletion. */
export async function findActiveBoardsForProject(projectId: string): Promise<BoardSummary[]> {
  const result = await db.execute({
    sql: 'SELECT id, title FROM boards WHERE linked_project = ? AND archived_at IS NULL',
    args: [projectId],
  });

  return result.rows as unknown as BoardSummary[];
}

/**
 * Active boards that use *this exact* project–team pair — the boards a
 * `DELETE /projects/:id/teams/:teamId` detach would orphan.
 */
export async function findActiveBoardsForProjectTeam(
  projectId: string,
  teamId: string,
): Promise<BoardSummary[]> {
  const result = await db.execute({
    sql: `SELECT id, title FROM boards
          WHERE linked_project = ? AND team_id = ? AND archived_at IS NULL`,
    args: [projectId, teamId],
  });

  return result.rows as unknown as BoardSummary[];
}

/**
 * Shared validation for "this board wants to sit on this project + team".
 * Returns null when the pair is usable, or a ready-to-return error otherwise.
 */
export async function validateBoardProjectTeam(
  projectId: string,
  teamId: string,
  user: { id: string; role: string | null },
): Promise<{ status: 404 | 403 | 409; message: string } | null> {
  const project = await db.execute({
    sql: 'SELECT id, status FROM projects WHERE id = ?',
    args: [projectId],
  });
  const projectRow = project.rows[0] as unknown as { id: string; status: string } | undefined;

  if (!projectRow) {
    return { status: 404, message: 'Linked project not found' };
  }

  if (projectRow.status === 'archived') {
    return { status: 409, message: 'Cannot attach an active board to an archived project' };
  }

  if (!(await isProjectLinkedToTeam(projectId, teamId))) {
    return {
      status: 409,
      message: 'The board team is not attached to the linked project. Attach the team to the project first (POST /projects/:projectId/teams).',
    };
  }

  if (!(await isResponsibleForProjectTeam(projectId, teamId, user))) {
    return {
      status: 403,
      message: 'Only the responsible team manager or an admin can bind this project and team',
    };
  }

  return null;
}
