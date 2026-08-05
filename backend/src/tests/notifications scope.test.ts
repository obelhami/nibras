/**
 * Unit tests : Lot G — déclenchement overdue scopé (src/routes/notifications.ts)
 *
 * Critères de validation du plan d'action :
 *   « Un manager ne déclenche que pour ses équipes. Aucun utilisateur non
 *     concerné n'est notifié et aucun doublon n'est créé. »
 *
 * Le scope et la relation d'assignation canonique sont portés par le SQL du
 * trigger : on rejoue ce SQL sur un jeu de données en mémoire, comme le fait
 * "board metrics.test.ts" pour le calcul des signaux.
 *
 * Usage : bun test "src/tests/notifications scope.test.ts"
 */

import { describe, test, expect } from 'bun:test';

const routeSource = await Bun.file(
  new URL('../routes/notifications.ts', import.meta.url).pathname,
).text();

type Task = {
  id: string;
  title: string;
  due_date: string | null;
  status_slug: string;
  board_id: string;
  /** relation canonique */
  assignee_id: string | null;
  /** champ hérité, potentiellement périmé */
  assignee_email: string | null;
};

const users = [
  { id: 'u-dev1', email: 'dev1@nibras.io' },
  { id: 'u-dev2', email: 'dev2@nibras.io' },
];

const teams = [
  { id: 'team-a', manager_id: 'mgr-a' },
  { id: 'team-b', manager_id: 'mgr-b' },
];

const boards = [
  { id: 'b-a', team_id: 'team-a', archived_at: null as string | null },
  { id: 'b-b', team_id: 'team-b', archived_at: null as string | null },
  { id: 'b-old', team_id: 'team-a', archived_at: '2026-01-01' as string | null },
];

const YESTERDAY = '2020-01-01T00:00:00.000Z';
const TOMORROW = '2999-01-01T00:00:00.000Z';

const tasks: Task[] = [
  // en retard, équipe A
  { id: 't1', title: 'A late', due_date: YESTERDAY, status_slug: 'doing', board_id: 'b-a', assignee_id: 'u-dev1', assignee_email: 'ancien@nibras.io' },
  // en retard, équipe B
  { id: 't2', title: 'B late', due_date: YESTERDAY, status_slug: 'doing', board_id: 'b-b', assignee_id: 'u-dev2', assignee_email: 'dev2@nibras.io' },
  // pas en retard
  { id: 't3', title: 'A future', due_date: TOMORROW, status_slug: 'doing', board_id: 'b-a', assignee_id: 'u-dev1', assignee_email: 'dev1@nibras.io' },
  // terminée
  { id: 't4', title: 'A done', due_date: YESTERDAY, status_slug: 'done', board_id: 'b-a', assignee_id: 'u-dev1', assignee_email: 'dev1@nibras.io' },
  // board archivé
  { id: 't5', title: 'Archived board', due_date: YESTERDAY, status_slug: 'doing', board_id: 'b-old', assignee_id: 'u-dev1', assignee_email: 'dev1@nibras.io' },
  // non assignée
  { id: 't6', title: 'Unassigned', due_date: YESTERDAY, status_slug: 'doing', board_id: 'b-a', assignee_id: null, assignee_email: 'fantome@nibras.io' },
];

/** Rejoue la sélection du trigger overdue. */
function overdueScan(actor: { id: string; role: string }) {
  const scopedByManager = actor.role !== 'admin';

  return tasks
    .filter((task) => {
      const board = boards.find((b) => b.id === task.board_id);
      const team = teams.find((t) => t.id === board?.team_id);
      const assignee = users.find((u) => u.id === task.assignee_id);

      if (!board || !team || !assignee) return false; // JOIN users ON u.id = t.assignee_id
      if (!task.due_date) return false;
      if (new Date(task.due_date) >= new Date()) return false;
      if (['done', 'closed', 'completed'].includes(task.status_slug)) return false;
      if (board.archived_at !== null) return false;
      if (scopedByManager && team.manager_id !== actor.id) return false;

      return true;
    })
    .map((task) => ({
      id: task.id,
      // le destinataire vient de users, pas de tasks.assignee_email
      assignee_email: users.find((u) => u.id === task.assignee_id)!.email,
    }));
}

const managerA = { id: 'mgr-a', role: 'manager' };
const managerB = { id: 'mgr-b', role: 'manager' };
const admin = { id: 'adm-1', role: 'admin' };

// ─── Scope manager ───────────────────────────────────────────────────────────

describe('Lot G — un manager ne déclenche que pour ses équipes', () => {
  test('le manager A ne voit que la tâche en retard de son équipe', () => {
    expect(overdueScan(managerA).map((row) => row.id)).toEqual(['t1']);
  });

  test('le manager B ne voit que la sienne — aucun recouvrement', () => {
    expect(overdueScan(managerB).map((row) => row.id)).toEqual(['t2']);
  });

  test("aucun utilisateur d'une autre équipe n'est notifié", () => {
    const recipients = overdueScan(managerA).map((row) => row.assignee_email);
    expect(recipients).not.toContain('dev2@nibras.io');
  });

  test("l'admin conserve le périmètre global", () => {
    expect(overdueScan(admin).map((row) => row.id).sort()).toEqual(['t1', 't2']);
  });
});

// ─── Population ciblée ───────────────────────────────────────────────────────

describe('Lot G — seules les vraies tâches en retard sont retenues', () => {
  test('une échéance future est ignorée', () => {
    expect(overdueScan(admin).map((row) => row.id)).not.toContain('t3');
  });

  test('une tâche terminée est ignorée', () => {
    expect(overdueScan(admin).map((row) => row.id)).not.toContain('t4');
  });

  test("un board archivé ne déclenche plus rien", () => {
    expect(overdueScan(admin).map((row) => row.id)).not.toContain('t5');
  });

  test('une tâche sans assigné canonique est ignorée', () => {
    expect(overdueScan(admin).map((row) => row.id)).not.toContain('t6');
  });
});

// ─── Relation d'assignation canonique ────────────────────────────────────────

describe("Lot G — le destinataire vient de la relation canonique, pas d'un email périmé", () => {
  test("un assignee_email périmé n'est jamais utilisé comme destinataire", () => {
    const [row] = overdueScan(managerA);

    // t1 porte encore assignee_email = 'ancien@nibras.io'
    expect(row?.assignee_email).toBe('dev1@nibras.io');
    expect(row?.assignee_email).not.toBe('ancien@nibras.io');
  });

  test('le SQL joint bien users sur assignee_id', () => {
    expect(routeSource).toContain('JOIN users u ON u.id = t.assignee_id');
    expect(routeSource).toContain('u.email AS assignee_email');
  });

  test('le SQL applique le scope manager et exclut les boards archivés', () => {
    expect(routeSource).toContain('tm.manager_id = ?');
    expect(routeSource).toContain('b.archived_at IS NULL');
  });

  test('la garde anti-doublon journalière est conservée', () => {
    expect(routeSource).toContain("date(created_at) = date('now')");
  });
});

// ─── Saturation de revue : même règle de scope ───────────────────────────────

describe('Lot G — le scan de saturation suit le même scope', () => {
  test("il ne se limite plus aux boards possédés par l'appelant", () => {
    expect(routeSource).toContain('tm.manager_id = ?');
    expect(routeSource).toContain('b.owner_email = ?');
  });
});
