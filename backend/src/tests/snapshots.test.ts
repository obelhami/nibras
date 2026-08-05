/**
 * Unit tests : Lot F — lectures read-only et déduplication (src/lib/snapshots.ts)
 *
 * Critères de validation du plan d'action :
 *   « Répéter le même GET n'augmente aucune table. Un seul snapshot par
 *     recalcul/période. Les valeurs provisoires sont clairement marquées et
 *     ne sont pas présentées comme certaines. »
 *
 * Usage : bun test src/tests/snapshots.test.ts
 */

import { describe, test, expect, mock, beforeEach } from 'bun:test';

type Row = Record<string, unknown>;

/** Tables simulées : on compte les INSERT pour prouver l'absence de doublons. */
const store = {
  snapshots: [] as Row[],
  insights: [] as Row[],
  inserts: 0,
  updates: 0,
};

const executeMock = mock(async ({ sql, args }: { sql: string; args: unknown[] }) => {
  // Recherche d'un snapshot existant pour la période courante
  if (sql.includes('SELECT id FROM kpi_snapshots')) {
    const [scope, scopeId, kpiType] = args as string[];
    const found = store.snapshots.find(
      (row) => row.scope === scope && row.scope_id === scopeId && row.kpi_type === kpiType,
    );
    return { rows: found ? [{ id: found.id }] : [] } as any;
  }

  if (sql.includes('SELECT id, status FROM ai_insights')) {
    const [scope, scopeId, type] = args as string[];
    const found = store.insights.find(
      (row) => row.scope === scope && row.scope_id === scopeId && row.type === type,
    );
    return { rows: found ? [{ id: found.id, status: found.status }] : [] } as any;
  }

  if (sql.includes('INSERT INTO kpi_snapshots')) {
    const [id, scope, scope_id, kpi_type, payload] = args as string[];
    store.snapshots.push({ id, scope, scope_id, kpi_type, payload });
    store.inserts += 1;
    return { rows: [] } as any;
  }

  if (sql.includes('INSERT INTO ai_insights')) {
    const [id, scope, scope_id, type, severity, title, message] = args as string[];
    store.insights.push({ id, scope, scope_id, type, severity, title, message, status: 'pending' });
    store.inserts += 1;
    return { rows: [] } as any;
  }

  if (sql.startsWith('UPDATE kpi_snapshots')) {
    const [payload, id] = args as string[];
    const row = store.snapshots.find((entry) => entry.id === id);
    if (row) row.payload = payload;
    store.updates += 1;
    return { rows: [] } as any;
  }

  if (sql.startsWith('UPDATE ai_insights')) {
    const [severity, title, message, id] = args as string[];
    const row = store.insights.find((entry) => entry.id === id);
    if (row) Object.assign(row, { severity, title, message });
    store.updates += 1;
    return { rows: [] } as any;
  }

  return { rows: [] } as any;
});

mock.module('../../db', () => ({ db: { execute: executeMock } }));

const { assessConfidence, persistInsights, persistKpiSnapshot } = await import('../lib/snapshots');

beforeEach(() => {
  store.snapshots = [];
  store.insights = [];
  store.inserts = 0;
  store.updates = 0;
  executeMock.mockClear();
});

// ─── Un seul snapshot par scope + type + période ────────────────────────────

describe('persistKpiSnapshot — un seul snapshot par recalcul/période', () => {
  const params = { scope: 'board' as const, scopeId: 'b1', kpiType: 'operational' };

  test('premier enregistrement → création', async () => {
    const result = await persistKpiSnapshot({ ...params, payload: { adt: 3 } });

    expect(result.created).toBe(true);
    expect(store.snapshots).toHaveLength(1);
  });

  test('recalcul le même jour → mise à jour, aucune nouvelle ligne', async () => {
    await persistKpiSnapshot({ ...params, payload: { adt: 3 } });
    const second = await persistKpiSnapshot({ ...params, payload: { adt: 7 } });

    expect(second.created).toBe(false);
    expect(store.snapshots).toHaveLength(1);
    expect(store.inserts).toBe(1);
    expect(store.updates).toBe(1);
    expect(JSON.parse(String(store.snapshots[0]!.payload))).toEqual({ adt: 7 });
  });

  test('dix recalculs ne produisent toujours qu\'une ligne', async () => {
    for (let i = 0; i < 10; i += 1) {
      await persistKpiSnapshot({ ...params, payload: { adt: i } });
    }

    expect(store.snapshots).toHaveLength(1);
    expect(store.inserts).toBe(1);
  });

  test('des types de KPI différents restent des lignes distinctes', async () => {
    await persistKpiSnapshot({ ...params, kpiType: 'operational', payload: {} });
    await persistKpiSnapshot({ ...params, kpiType: 'lds', payload: {} });
    await persistKpiSnapshot({ ...params, kpiType: 'emotional', payload: {} });

    expect(store.snapshots).toHaveLength(3);
  });

  test('des scopes différents restent des lignes distinctes', async () => {
    await persistKpiSnapshot({ scope: 'board', scopeId: 'b1', kpiType: 'operational', payload: {} });
    await persistKpiSnapshot({ scope: 'board', scopeId: 'b2', kpiType: 'operational', payload: {} });
    await persistKpiSnapshot({ scope: 'team', scopeId: 'b1', kpiType: 'operational', payload: {} });

    expect(store.snapshots).toHaveLength(3);
  });

  test('la déduplication est bornée à la journée courante', async () => {
    await persistKpiSnapshot({ ...params, payload: {} });
    const select = executeMock.mock.calls.find((call) =>
      String(call[0].sql).includes('SELECT id FROM kpi_snapshots'),
    );
    expect(String(select?.[0].sql)).toContain("date(created_at) = date('now')");
  });
});

// ─── Insights : pas de doublons, décisions humaines préservées ───────────────

describe('persistInsights — déduplication par scope + type + période', () => {
  const finding = { type: 'review_saturation', severity: 'high', title: 'Revue saturée', message: 'v1' };

  test('première génération → une ligne pending', async () => {
    const stored = await persistInsights('team', 't1', [finding]);

    expect(stored).toHaveLength(1);
    expect(stored[0]!.status).toBe('pending');
    expect(store.insights).toHaveLength(1);
  });

  test('regénérer ne crée pas de doublon : le pending est rafraîchi', async () => {
    await persistInsights('team', 't1', [finding]);
    const stored = await persistInsights('team', 't1', [{ ...finding, message: 'v2' }]);

    expect(store.insights).toHaveLength(1);
    expect(store.insights[0]!.message).toBe('v2');
    expect(stored[0]!.status).toBe('pending');
  });

  test("une décision humaine (accepted/dismissed) n'est jamais réécrite", async () => {
    await persistInsights('team', 't1', [finding]);
    store.insights[0]!.status = 'dismissed';

    const stored = await persistInsights('team', 't1', [{ ...finding, message: 'v2' }]);

    expect(store.insights).toHaveLength(1);
    // le message d'origine reste : on ne rouvre pas une décision prise
    expect(store.insights[0]!.message).toBe('v1');
    expect(stored[0]!.status).toBe('dismissed');
  });

  test('des types de finding différents cohabitent', async () => {
    await persistInsights('team', 't1', [
      finding,
      { type: 'silent_overload', severity: 'medium', title: 'Surcharge', message: 'x' },
    ]);

    expect(store.insights).toHaveLength(2);
  });

  test('une liste vide n\'écrit rien', async () => {
    expect(await persistInsights('team', 't1', [])).toEqual([]);
    expect(store.inserts).toBe(0);
  });
});

// ─── Marquage des valeurs provisoires ───────────────────────────────────────

describe('assessConfidence — les valeurs provisoires sont marquées', () => {
  test('échantillon suffisant → aucune réserve', () => {
    const c = assessConfidence(10, 5, 'tasks');

    expect(c.lowConfidence).toBe(false);
    expect(c.explanation).toBeNull();
  });

  test('échantillon exactement au seuil → fiable', () => {
    expect(assessConfidence(5, 5, 'tasks').lowConfidence).toBe(false);
  });

  test('échantillon insuffisant → drapeau + explication courte', () => {
    const c = assessConfidence(2, 5, 'tasks');

    expect(c.lowConfidence).toBe(true);
    expect(c.sampleSize).toBe(2);
    expect(c.minimumSample).toBe(5);
    expect(c.explanation).toContain('2 tasks');
    expect(c.explanation).toContain('indication');
  });

  test('aucune donnée → la valeur est annoncée comme placeholder', () => {
    const c = assessConfidence(0, 5, 'completed tasks');

    expect(c.lowConfidence).toBe(true);
    expect(c.explanation).toContain('No completed tasks');
    expect(c.explanation).toContain('not a measurement');
  });
});
