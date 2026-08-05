/**
 * Unit tests : Lot D — intégrité board ↔ projet ↔ équipe (src/lib/relations.ts)
 *
 * Critères de validation du plan d'action :
 *   « Aucun board actif sans projet. Aucun détachement projet–équipe si un
 *     board utilise le couple. Aucune suppression ne laisse de board/tâche
 *     orphelin. Relation invalide = 409. »
 *
 * Usage : bun test "src/tests/board relations.test.ts"
 */

import { describe, test, expect, mock, beforeEach } from 'bun:test';

type Row = Record<string, unknown>;

const state = {
  /** Le projet renvoyé par validateBoardProjectTeam, ou null s'il n'existe pas. */
  project: null as Row | null,
  /** Le couple (projet, équipe) est-il dans project_teams ? */
  projectTeamLinked: false,
  /** teams.manager_id de l'équipe interrogée. */
  teamManagerId: 'mgr-1',
  /** projects.created_by. */
  projectCreatedBy: '999',
  /** Boards actifs renvoyés par les requêtes findActiveBoards*. */
  activeBoards: [] as Row[],
  /** Compte de tâches actives sur le board. */
  activeTaskCount: 0,
};

const executeMock = mock(async ({ sql, args }: { sql: string; args: unknown[] }) => {
  if (sql.includes('FROM teams WHERE id = ? AND manager_id = ?')) {
    return { rows: String(args[1]) === state.teamManagerId ? [{ 1: 1 }] : [] } as any;
  }

  if (sql.includes('FROM project_teams WHERE project_id = ? AND team_id = ?')) {
    return { rows: state.projectTeamLinked ? [{ 1: 1 }] : [] } as any;
  }

  if (sql.includes('FROM projects WHERE id = ? AND CAST(created_by')) {
    return { rows: String(args[1]) === state.projectCreatedBy ? [{ 1: 1 }] : [] } as any;
  }

  if (sql.includes('SELECT id, status FROM projects WHERE id = ?')) {
    return { rows: state.project ? [state.project] : [] } as any;
  }

  if (sql.includes('COUNT(*) AS count FROM tasks')) {
    return { rows: [{ count: state.activeTaskCount }] } as any;
  }

  if (sql.includes('SELECT id, title FROM boards')) {
    return { rows: state.activeBoards } as any;
  }

  return { rows: [] } as any;
});

mock.module('../../db', () => ({ db: { execute: executeMock } }));

const {
  CLOSED_TASK_STATUSES,
  countActiveTasksOnBoard,
  findActiveBoardsForProject,
  findActiveBoardsForProjectTeam,
  findActiveBoardsForTeam,
  isManagerOfTeam,
  isProjectLinkedToTeam,
  validateBoardProjectTeam,
} = await import('../lib/relations');

const manager = { id: 'mgr-1', role: 'manager' };
const otherManager = { id: 'mgr-2', role: 'manager' };
const admin = { id: 'adm-1', role: 'admin' };
const dev = { id: 'dev-1', role: 'developer' };

beforeEach(() => {
  state.project = { id: 'proj-1', status: 'active' };
  state.projectTeamLinked = true;
  state.teamManagerId = 'mgr-1';
  state.projectCreatedBy = '999';
  state.activeBoards = [];
  state.activeTaskCount = 0;
  executeMock.mockClear();
});

// ─── Relation projet–équipe ──────────────────────────────────────────────────

describe('validateBoardProjectTeam — le couple projet/équipe doit être valide', () => {
  test('couple valide + manager responsable → aucune erreur', async () => {
    expect(await validateBoardProjectTeam('proj-1', 'team-1', manager)).toBeNull();
  });

  test('projet inexistant → 404', async () => {
    state.project = null;
    const error = await validateBoardProjectTeam('proj-x', 'team-1', manager);
    expect(error?.status).toBe(404);
  });

  test('projet archivé → 409 (un board actif ne peut pas s\'y rattacher)', async () => {
    state.project = { id: 'proj-1', status: 'archived' };
    const error = await validateBoardProjectTeam('proj-1', 'team-1', manager);
    expect(error?.status).toBe(409);
  });

  test("équipe non rattachée au projet → 409, pas 403", async () => {
    state.projectTeamLinked = false;
    const error = await validateBoardProjectTeam('proj-1', 'team-1', manager);
    expect(error?.status).toBe(409);
    expect(error?.message).toContain('not attached');
  });

  test('manager d\'une autre équipe → 403', async () => {
    const error = await validateBoardProjectTeam('proj-1', 'team-1', otherManager);
    expect(error?.status).toBe(403);
  });

  test('un developer ne peut pas lier projet et équipe → 403', async () => {
    const error = await validateBoardProjectTeam('proj-1', 'team-1', dev);
    expect(error?.status).toBe(403);
  });

  test("l'admin conserve le périmètre global", async () => {
    expect(await validateBoardProjectTeam('proj-1', 'team-1', admin)).toBeNull();
  });

  test('le créateur du projet reste responsable du couple', async () => {
    state.projectCreatedBy = 'dev-1';
    expect(await validateBoardProjectTeam('proj-1', 'team-1', dev)).toBeNull();
  });
});

// ─── Suppressions qui laisseraient des orphelins ─────────────────────────────

describe('Lot D — un board actif bloque les suppressions / détachements', () => {
  test('un board actif lié au projet est trouvé (→ 409 côté route)', async () => {
    state.activeBoards = [{ id: 'b1', title: 'Sprint 12' }];
    expect(await findActiveBoardsForProject('proj-1')).toHaveLength(1);
  });

  test('aucun board actif → la suppression peut passer', async () => {
    state.activeBoards = [];
    expect(await findActiveBoardsForProject('proj-1')).toHaveLength(0);
  });

  test('détachement projet–équipe : le couple exact est vérifié', async () => {
    state.activeBoards = [{ id: 'b1', title: 'Sprint 12' }];
    expect(await findActiveBoardsForProjectTeam('proj-1', 'team-1')).toHaveLength(1);
    expect(executeMock.mock.calls.at(-1)?.[0].args).toEqual(['proj-1', 'team-1']);
  });

  test('suppression d\'équipe : les boards actifs de l\'équipe bloquent', async () => {
    state.activeBoards = [{ id: 'b1', title: 'Sprint 12' }, { id: 'b2', title: 'Sprint 13' }];
    expect(await findActiveBoardsForTeam('team-1')).toHaveLength(2);
  });

  test('les requêtes ignorent les boards archivés', async () => {
    await findActiveBoardsForTeam('team-1');
    expect(executeMock.mock.calls.at(-1)?.[0].sql).toContain('archived_at IS NULL');
  });
});

// ─── Tâches actives ──────────────────────────────────────────────────────────

describe('countActiveTasksOnBoard — définition de "tâche active"', () => {
  test('compte les tâches non terminées', async () => {
    state.activeTaskCount = 3;
    expect(await countActiveTasksOnBoard('b1')).toBe(3);
  });

  test('un board sans tâche active peut être supprimé', async () => {
    state.activeTaskCount = 0;
    expect(await countActiveTasksOnBoard('b1')).toBe(0);
  });

  test('done / closed / completed sont exclus du décompte', async () => {
    await countActiveTasksOnBoard('b1');
    const call = executeMock.mock.calls.at(-1)?.[0];
    expect(call?.sql).toContain('NOT IN');
    expect(call?.args).toEqual(['b1', ...CLOSED_TASK_STATUSES]);
    expect(CLOSED_TASK_STATUSES).toEqual(['done', 'closed', 'completed']);
  });
});

// ─── Helpers de base ─────────────────────────────────────────────────────────

describe('helpers de relation', () => {
  test('isManagerOfTeam : null/undefined → false sans requête', async () => {
    executeMock.mockClear();
    expect(await isManagerOfTeam(null, 'mgr-1')).toBe(false);
    expect(executeMock).not.toHaveBeenCalled();
  });

  test('isProjectLinkedToTeam reflète project_teams', async () => {
    state.projectTeamLinked = true;
    expect(await isProjectLinkedToTeam('proj-1', 'team-1')).toBe(true);

    state.projectTeamLinked = false;
    expect(await isProjectLinkedToTeam('proj-1', 'team-1')).toBe(false);
  });
});
