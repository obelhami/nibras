/**
 * Lot C — the four scope guards.
 *
 * The gap these close: endpoints checked the *role* and stopped there. But
 * `hasPermission(role, 'view_behavioral_signals')` is true for developers, and
 * `hasPermission(role, 'view_team_kpis')` is true for every manager — so a
 * developer could read a colleague's overload signal, and a manager of team A
 * could read team B's KPIs, simply by passing another id in the request.
 * A role says what kind of thing you may do; it never says *whose* data.
 *
 * These guards answer the second question, and only that:
 *
 *   assertBoardScope         → may this user touch this board?
 *   assertProjectScope       → …this project?
 *   assertTeamScope          → …this team? (and is the data collective?)
 *   assertSelfOrManagerScope → …this person's individual data?
 *
 * Contract: `null` means allowed. Anything else is a ready-to-return denial,
 * so routes stay two lines. Deliberately *not* an RBAC rewrite — the existing
 * permissions table still decides what an action is; this decides on whom.
 *
 * The shared rule, per the CDC (BR-07):
 *   admin     → global
 *   manager   → only the teams and projects they are responsible for
 *   developer → only themselves and the work assigned to them
 */

import { db } from '../../db';

export type ScopeUser = {
  id: string;
  email: string;
  role: string | null;
};

export type ScopeDenial = {
  status: 403 | 404;
  message: string;
};

/** A missing row and an out-of-scope row look the same from outside. */
const NOT_FOUND = (what: string): ScopeDenial => ({ status: 404, message: `${what} not found` });
const FORBIDDEN = (message: string): ScopeDenial => ({ status: 403, message });

const isAdmin = (user: ScopeUser) => user.role === 'admin';

/**
 * Compare two user ids that may arrive in different shapes. The Turso driver
 * can return the same numeric id as "58" or "58.0", so numbers are compared
 * numerically — but a plain string comparison comes first so non-numeric ids
 * still match instead of collapsing to NaN (and NaN !== NaN would fail closed
 * on a legitimate owner).
 */
function isSameUserId(left: string | number, right: string | number): boolean {
  if (String(left) === String(right)) return true;

  const leftNumber = Number(left);
  const rightNumber = Number(right);

  return Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber === rightNumber;
}

// ---------- primitives ----------

async function managesTeam(teamId: string, userId: string): Promise<boolean> {
  const result = await db.execute({
    sql: 'SELECT 1 FROM teams WHERE id = ? AND manager_id = ? LIMIT 1',
    args: [teamId, userId],
  });
  return result.rows.length > 0;
}

async function belongsToTeam(teamId: string, userId: string): Promise<boolean> {
  const result = await db.execute({
    sql: 'SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ? LIMIT 1',
    args: [teamId, userId],
  });
  return result.rows.length > 0;
}

async function teamExists(teamId: string): Promise<boolean> {
  const result = await db.execute({
    sql: 'SELECT 1 FROM teams WHERE id = ? LIMIT 1',
    args: [teamId],
  });
  return result.rows.length > 0;
}

// ---------- the four guards ----------

export type TeamScopeOptions = {
  /**
   * Set for data that describes the team as a group with its members named —
   * per-member focus scores, behavioural signals, AI findings about people.
   * The CDC gives developers "own explanatory signals only", so being a member
   * is not enough: collective reads are manager-of-this-team or admin.
   */
  collective?: boolean;
};

export async function assertTeamScope(
  teamId: string,
  user: ScopeUser,
  options: TeamScopeOptions = {},
): Promise<ScopeDenial | null> {
  if (!(await teamExists(teamId))) {
    return NOT_FOUND('Team');
  }

  if (isAdmin(user)) return null;

  if (await managesTeam(teamId, user.id)) return null;

  if (options.collective) {
    return FORBIDDEN('Only the manager responsible for this team can read team-wide member data');
  }

  if (await belongsToTeam(teamId, user.id)) return null;

  return FORBIDDEN('You do not have access to this team');
}

export async function assertProjectScope(
  projectId: string,
  user: ScopeUser,
): Promise<ScopeDenial | null> {
  const projectResult = await db.execute({
    sql: 'SELECT id, created_by FROM projects WHERE id = ?',
    args: [projectId],
  });
  const project = projectResult.rows[0] as unknown as { id: string; created_by: string } | undefined;

  if (!project) {
    return NOT_FOUND('Project');
  }

  if (isAdmin(user)) return null;

  if (isSameUserId(project.created_by, user.id)) return null;

  // A manager reaches a project through a team they run; a developer through a
  // team they are in. One query covers both, then we filter on the role.
  const linkResult = await db.execute({
    sql: `
      SELECT t.manager_id
      FROM project_teams pt
      JOIN teams t ON t.id = pt.team_id
      LEFT JOIN team_members tmb ON tmb.team_id = t.id AND tmb.user_id = ?
      WHERE pt.project_id = ?
        AND (t.manager_id = ? OR tmb.user_id IS NOT NULL)
      LIMIT 1
    `,
    args: [user.id, projectId, user.id],
  });

  if (linkResult.rows.length > 0) return null;

  return FORBIDDEN('You do not have access to this project');
}

export async function assertBoardScope(
  boardId: string,
  user: ScopeUser,
): Promise<ScopeDenial | null> {
  const boardResult = await db.execute({
    sql: 'SELECT id, owner_email, visibility, team_id FROM boards WHERE id = ?',
    args: [boardId],
  });
  const board = boardResult.rows[0] as unknown as
    | { id: string; owner_email: string; visibility: string; team_id: string | null }
    | undefined;

  if (!board) {
    return NOT_FOUND('Board');
  }

  if (isAdmin(user)) return null;
  if (board.owner_email === user.email) return null;
  if (board.visibility === 'public') return null;

  if (!board.team_id) {
    return FORBIDDEN('You do not have access to this board');
  }

  // BR-07: a manager sees the boards of the teams they run — not every board.
  if (user.role === 'manager') {
    return (await managesTeam(board.team_id, user.id))
      ? null
      : FORBIDDEN('You do not have access to this board');
  }

  return (await belongsToTeam(board.team_id, user.id))
    ? null
    : FORBIDDEN('You do not have access to this board');
}

/**
 * Individual data about one person: their focus score, their behavioural
 * signals, their profile. Yourself always; otherwise you must be the manager
 * of a team that person is in, or admin.
 */
export async function assertSelfOrManagerScope(
  target: { email?: string; id?: string },
  user: ScopeUser,
): Promise<ScopeDenial | null> {
  if (target.email && target.email === user.email) return null;
  if (target.id && String(target.id) === String(user.id)) return null;

  if (isAdmin(user)) return null;

  if (user.role !== 'manager') {
    return FORBIDDEN('You can only access your own data');
  }

  const column = target.email ? 'u.email' : 'u.id';
  const value = target.email ?? target.id;

  const result = await db.execute({
    sql: `
      SELECT 1
      FROM team_members tm
      JOIN teams t ON t.id = tm.team_id
      JOIN users u ON u.id = tm.user_id
      WHERE ${column} = ? AND t.manager_id = ?
      LIMIT 1
    `,
    args: [value as string, user.id],
  });

  return result.rows.length > 0
    ? null
    : FORBIDDEN('You can only access members of the teams you manage');
}
