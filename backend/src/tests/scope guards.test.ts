/**
 * Unit tests : Lot C — les quatre guards de périmètre (src/lib/scope.ts)
 *
 * Critères de validation du plan d'action :
 *   « Un ID hors équipe/projet/board retourne 403 ou 404. Le developer ne
 *     reçoit aucune donnée collective nominative. Le manager ne voit que les
 *     équipes qu'il gère ; admin conserve le périmètre global. »
 *
 * Usage : bun test "src/tests/scope guards.test.ts"
 */

import { describe, test, expect, mock, beforeEach } from 'bun:test';

type Row = Record<string, unknown>;

const state = {
  teamExists: true,
  /** teams.manager_id de l'équipe interrogée. */
  teamManagerId: 'mgr-1',
  /** ids membres de l'équipe. */
  teamMemberIds: [] as string[],
  project: null as Row | null,
  /** l'utilisateur atteint-il le projet via une équipe (manager ou membre) ? */
  projectReachable: false,
  board: null as Row | null,
  /** managers d'équipe reconnus pour le board. */
  boardTeamManagerId: 'mgr-1',
  boardTeamMemberIds: [] as string[],
  /** l'utilisateur manage-t-il une équipe contenant la cible ? */
  managesTargetsTeam: false,
};

const executeMock = mock(async ({ sql, args }: { sql: string; args: unknown[] }) => {
  if (sql.includes('SELECT 1 FROM teams WHERE id = ? AND manager_id = ?')) {
    const managerId = String(args[1]);
    const ok = managerId === state.teamManagerId || managerId === state.boardTeamManagerId;
    return { rows: ok ? [{ 1: 1 }] : [] } as any;
  }

  if (sql.includes('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?')) {
    const userId = String(args[1]);
    const ok = state.teamMemberIds.includes(userId) || state.boardTeamMemberIds.includes(userId);
    return { rows: ok ? [{ 1: 1 }] : [] } as any;
  }

  if (sql.includes('SELECT 1 FROM teams WHERE id = ? LIMIT 1')) {
    return { rows: state.teamExists ? [{ 1: 1 }] : [] } as any;
  }

  if (sql.includes('SELECT id, created_by FROM projects')) {
    return { rows: state.project ? [state.project] : [] } as any;
  }

  if (sql.includes('FROM project_teams pt')) {
    return { rows: state.projectReachable ? [{ manager_id: 'mgr-1' }] : [] } as any;
  }

  if (sql.includes('FROM boards WHERE id = ?')) {
    return { rows: state.board ? [state.board] : [] } as any;
  }

  if (sql.includes('FROM team_members tm')) {
    return { rows: state.managesTargetsTeam ? [{ 1: 1 }] : [] } as any;
  }

  return { rows: [] } as any;
});

mock.module('../../db', () => ({ db: { execute: executeMock } }));

const {
  assertBoardScope,
  assertProjectScope,
  assertSelfOrManagerScope,
  assertTeamScope,
} = await import('../lib/scope');

const admin = { id: 'adm-1', email: 'admin@nibras.io', role: 'admin' };
const manager = { id: 'mgr-1', email: 'mgr@nibras.io', role: 'manager' };
const otherManager = { id: 'mgr-2', email: 'other.mgr@nibras.io', role: 'manager' };
const dev = { id: 'dev-1', email: 'dev@nibras.io', role: 'developer' };
const outsider = { id: 'dev-9', email: 'outsider@nibras.io', role: 'developer' };

beforeEach(() => {
  state.teamExists = true;
  state.teamManagerId = 'mgr-1';
  state.teamMemberIds = ['dev-1'];
  state.project = { id: 'proj-1', created_by: '999' };
  state.projectReachable = false;
  state.board = {
    id: 'b1',
    owner_email: 'owner@nibras.io',
    visibility: 'private',
    team_id: 'team-1',
  };
  state.boardTeamManagerId = 'mgr-1';
  state.boardTeamMemberIds = ['dev-1'];
  state.managesTargetsTeam = false;
  executeMock.mockClear();
});

// ─── assertTeamScope ─────────────────────────────────────────────────────────

describe('assertTeamScope — le manager ne voit que les équipes qu\'il gère', () => {
  test('équipe inexistante → 404', async () => {
    state.teamExists = false;
    expect((await assertTeamScope('team-x', manager))?.status).toBe(404);
  });

  test("l'admin conserve le périmètre global", async () => {
    expect(await assertTeamScope('team-1', admin)).toBeNull();
  });

  test("le manager de l'équipe passe", async () => {
    expect(await assertTeamScope('team-1', manager)).toBeNull();
  });

  test("un manager d'UNE AUTRE équipe → 403", async () => {
    expect((await assertTeamScope('team-1', otherManager))?.status).toBe(403);
  });

  test("un membre de l'équipe passe sur une lecture agrégée", async () => {
    expect(await assertTeamScope('team-1', dev)).toBeNull();
  });

  test('un non-membre → 403', async () => {
    expect((await assertTeamScope('team-1', outsider))?.status).toBe(403);
  });
});

describe('assertTeamScope { collective } — aucune donnée collective nominative au developer', () => {
  test("un membre de l'équipe est refusé sur une lecture nominative", async () => {
    const denial = await assertTeamScope('team-1', dev, { collective: true });

    expect(denial?.status).toBe(403);
    expect(denial?.message).toContain('manager responsible');
  });

  test('le manager responsable passe', async () => {
    expect(await assertTeamScope('team-1', manager, { collective: true })).toBeNull();
  });

  test("l'admin passe", async () => {
    expect(await assertTeamScope('team-1', admin, { collective: true })).toBeNull();
  });

  test("un manager hors scope reste refusé", async () => {
    expect((await assertTeamScope('team-1', otherManager, { collective: true }))?.status).toBe(403);
  });

  test("l'équipe inexistante répond 404 avant toute question de rôle", async () => {
    state.teamExists = false;
    expect((await assertTeamScope('team-x', admin, { collective: true }))?.status).toBe(404);
  });
});

// ─── assertProjectScope ──────────────────────────────────────────────────────

describe('assertProjectScope', () => {
  test('projet inexistant → 404', async () => {
    state.project = null;
    expect((await assertProjectScope('proj-x', manager))?.status).toBe(404);
  });

  test("l'admin passe partout", async () => {
    expect(await assertProjectScope('proj-1', admin)).toBeNull();
  });

  test('le créateur du projet passe', async () => {
    state.project = { id: 'proj-1', created_by: 'mgr-1' };
    expect(await assertProjectScope('proj-1', manager)).toBeNull();
  });

  test('un id numérique "58" vs "58.0" reste le même créateur', async () => {
    state.project = { id: 'proj-1', created_by: '58.0' };
    expect(await assertProjectScope('proj-1', { ...manager, id: '58' })).toBeNull();
  });

  test('un manager relié au projet par une de ses équipes passe', async () => {
    state.projectReachable = true;
    expect(await assertProjectScope('proj-1', manager)).toBeNull();
  });

  test('un projet hors périmètre → 403', async () => {
    state.projectReachable = false;
    expect((await assertProjectScope('proj-1', otherManager))?.status).toBe(403);
  });
});

// ─── assertBoardScope ────────────────────────────────────────────────────────

describe('assertBoardScope', () => {
  test('board inexistant → 404', async () => {
    state.board = null;
    expect((await assertBoardScope('b-x', manager))?.status).toBe(404);
  });

  test("l'admin passe", async () => {
    expect(await assertBoardScope('b1', admin)).toBeNull();
  });

  test('le propriétaire passe', async () => {
    expect(await assertBoardScope('b1', { ...dev, email: 'owner@nibras.io' })).toBeNull();
  });

  test('un board public est lisible par tous', async () => {
    state.board = { ...state.board!, visibility: 'public' };
    expect(await assertBoardScope('b1', outsider)).toBeNull();
  });

  test("le manager de l'équipe du board passe", async () => {
    expect(await assertBoardScope('b1', manager)).toBeNull();
  });

  test("un manager d'une autre équipe → 403 (fini l'accès illimité)", async () => {
    expect((await assertBoardScope('b1', otherManager))?.status).toBe(403);
  });

  test("un membre de l'équipe du board passe", async () => {
    expect(await assertBoardScope('b1', dev)).toBeNull();
  });

  test('un developer hors équipe → 403', async () => {
    expect((await assertBoardScope('b1', outsider))?.status).toBe(403);
  });

  test('un board privé sans équipe n\'est lisible que par son propriétaire', async () => {
    state.board = { ...state.board!, team_id: null };
    expect((await assertBoardScope('b1', dev))?.status).toBe(403);
    expect(await assertBoardScope('b1', { ...dev, email: 'owner@nibras.io' })).toBeNull();
  });
});

// ─── assertSelfOrManagerScope ────────────────────────────────────────────────

describe('assertSelfOrManagerScope — soi-même, ou son équipe si manager', () => {
  test('soi-même par email → autorisé', async () => {
    expect(await assertSelfOrManagerScope({ email: dev.email }, dev)).toBeNull();
  });

  test('soi-même par id → autorisé', async () => {
    expect(await assertSelfOrManagerScope({ id: dev.id }, dev)).toBeNull();
  });

  test("un developer qui vise quelqu'un d'autre → 403", async () => {
    const denial = await assertSelfOrManagerScope({ id: 'dev-2' }, dev);

    expect(denial?.status).toBe(403);
    expect(denial?.message).toContain('your own data');
  });

  test("l'admin voit tout le monde", async () => {
    expect(await assertSelfOrManagerScope({ id: 'dev-2' }, admin)).toBeNull();
  });

  test("un manager voit un membre d'une équipe qu'il gère", async () => {
    state.managesTargetsTeam = true;
    expect(await assertSelfOrManagerScope({ email: 'dev@nibras.io' }, manager)).toBeNull();
  });

  test("un manager ne voit PAS un membre d'une équipe qu'il ne gère pas", async () => {
    state.managesTargetsTeam = false;
    const denial = await assertSelfOrManagerScope({ email: 'stranger@nibras.io' }, manager);

    expect(denial?.status).toBe(403);
    expect(denial?.message).toContain('teams you manage');
  });

  test('la recherche par id interroge bien u.id, pas u.email', async () => {
    state.managesTargetsTeam = true;
    await assertSelfOrManagerScope({ id: 'dev-2' }, manager);

    const call = executeMock.mock.calls.at(-1)?.[0];
    expect(call?.sql).toContain('u.id = ?');
    expect(call?.args).toEqual(['dev-2', 'mgr-1']);
  });
});
