/**
 * Unit tests : Lot H — import Trello sous contrôle (src/lib/trello.ts)
 *
 * Critères de validation du plan d'action :
 *   « Impossible de déconnecter/supprimer les jobs d'un autre utilisateur.
 *     Aucun objet importé sans projet. Aucun compte Nibras créé ou modifié
 *     automatiquement depuis Trello. »
 *
 * Usage : bun test "src/tests/trello import scope.test.ts"
 */

import { describe, test, expect, mock, beforeEach } from 'bun:test';

type Call = { sql: string; args: unknown[] };

const state = {
  /** Connexions possédées, par (id, user_email). */
  connections: [] as Array<{ id: string; user_email: string }>,
  /** Jobs de sync en file, par connection_id. */
  jobs: [] as Array<{ id: string; connection_id: string }>,
};

const calls: Call[] = [];

const executeMock = mock(async (input: any) => {
  const sql: string = typeof input === 'string' ? input : input.sql;
  const args: unknown[] = typeof input === 'string' ? [] : (input.args ?? []);
  calls.push({ sql, args });

  if (sql.includes('SELECT id FROM trello_connections WHERE id = ? AND user_email = ?')) {
    const [id, email] = args as string[];
    const found = state.connections.find((c) => c.id === id && c.user_email === email);
    return { rows: found ? [{ id: found.id }] : [] } as any;
  }

  if (sql.includes('DELETE FROM trello_sync_jobs')) {
    // Le filtre par propriétaire est appliqué en SQL — on le simule ici.
    const [connectionId, email] = args as string[];
    const owned = state.connections.some((c) => c.id === connectionId && c.user_email === email);
    if (owned) {
      state.jobs = state.jobs.filter((job) => job.connection_id !== connectionId);
    }
    return { rows: [] } as any;
  }

  return { rows: [] } as any;
});

mock.module('../../db', () => ({ db: { execute: executeMock } }));
mock.module('../lib/audit', () => ({ logAuditEvent: async () => {} }));

const { disconnectTrelloConnection } = await import('../lib/trello');

beforeEach(() => {
  state.connections = [
    { id: 'conn-alice', user_email: 'alice@nibras.io' },
    { id: 'conn-bob', user_email: 'bob@nibras.io' },
  ];
  state.jobs = [
    { id: 'job-1', connection_id: 'conn-alice' },
    { id: 'job-2', connection_id: 'conn-bob' },
  ];
  calls.length = 0;
  executeMock.mockClear();
});

// ─── Déconnexion : filtrée par connectionId + userId ─────────────────────────

describe('disconnectTrelloConnection — impossible de toucher la connexion d\'un autre', () => {
  test('le propriétaire déconnecte et voit ses jobs supprimés', async () => {
    await disconnectTrelloConnection('conn-alice', 'alice@nibras.io');

    expect(state.jobs.map((job) => job.id)).toEqual(['job-2']);
  });

  test("déconnecter la connexion d'un autre utilisateur échoue", async () => {
    await expect(
      disconnectTrelloConnection('conn-bob', 'alice@nibras.io'),
    ).rejects.toThrow('Trello connection not found');
  });

  test("les jobs de la victime survivent à la tentative", async () => {
    await disconnectTrelloConnection('conn-bob', 'alice@nibras.io').catch(() => {});

    expect(state.jobs.map((job) => job.id).sort()).toEqual(['job-1', 'job-2']);
  });

  test("la propriété est vérifiée AVANT toute écriture", async () => {
    await disconnectTrelloConnection('conn-bob', 'alice@nibras.io').catch(() => {});

    const writes = calls.filter(
      (call) => call.sql.includes('UPDATE trello_connections') || call.sql.includes('DELETE FROM'),
    );
    expect(writes).toHaveLength(0);
  });

  test('la suppression des jobs reste filtrée par user_email en SQL', async () => {
    await disconnectTrelloConnection('conn-alice', 'alice@nibras.io');

    const del = calls.find((call) => call.sql.includes('DELETE FROM trello_sync_jobs'));
    expect(del?.sql).toContain('user_email = ?');
    expect(del?.args).toEqual(['conn-alice', 'alice@nibras.io']);
  });

  test('une connexion inexistante est rejetée comme une connexion étrangère', async () => {
    await expect(
      disconnectTrelloConnection('conn-nope', 'alice@nibras.io'),
    ).rejects.toThrow('Trello connection not found');
  });
});

// ─── Identité : Trello ne crée ni ne modifie jamais un compte Nibras ─────────
//
// Garde structurelle plutôt que comportementale : le mapping doit rester en
// lecture seule sur `users`. Si quelqu'un ré-introduit un upsert d'utilisateur
// depuis les données Trello, ce test le signale immédiatement.

const trelloSource = await Bun.file(
  new URL('../lib/trello.ts', import.meta.url).pathname,
).text();

describe('Lot H — le mapping utilisateur est strictement en lecture', () => {
  test('aucun INSERT INTO users dans le connecteur Trello', () => {
    expect(trelloSource).not.toMatch(/INSERT\s+INTO\s+users/i);
  });

  test('aucun UPDATE users dans le connecteur Trello', () => {
    expect(trelloSource).not.toMatch(/UPDATE\s+users/i);
  });

  test('le mapping ne retient que les membres vérifiés de l\'équipe', () => {
    expect(trelloSource).toContain('users.is_verified = 1');
    expect(trelloSource).toContain('team_members.team_id = ?');
  });

  test('un membre non lié garde un libellé externe, sans assignee_id', () => {
    expect(trelloSource).toContain('@trello.external');
    expect(trelloSource).toContain('linkedMember?.id ?? null');
  });
});

// ─── Aucun objet importé sans projet ────────────────────────────────────────

describe('Lot H — un import sans projet est impossible', () => {
  test('upsertBoard refuse une connexion sans project_id', () => {
    expect(trelloSource).toContain('if (!connection.project_id)');
    expect(trelloSource).toMatch(/has no destination project/);
  });

  test('le board importé est lié au projet de la connexion', () => {
    // present dans l'INSERT comme dans l'UPDATE du board synchronisé
    const occurrences = trelloSource.match(/connection\.project_id/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(3);
  });

  test('le projet voyage avec l\'état OAuth dès le connect', () => {
    expect(trelloSource).toContain('project_id, request_token');
    expect(trelloSource).toContain('stateRow.project_id');
  });
});
