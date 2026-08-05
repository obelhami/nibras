/**
 * Lot F — persistence for analytics reads.
 *
 * Two problems this fixes:
 *
 *  1. GET endpoints were appending a `kpi_snapshots` row (and an `ai_insights`
 *     row per finding) on *every single read*. Opening a dashboard twice
 *     doubled the "history" those same dashboards then charted.
 *  2. Nothing told a reader when a number came from three tasks instead of
 *     three hundred, so proxy values were presented like measured ones.
 *
 * So: GETs compute and return, mutations and explicit recompute actions call
 * the persist helpers below, and both dedupe on scope + type + period. No new
 * analytics engine — the computation itself is untouched.
 */

import crypto from 'crypto';
import { db } from '../../db';

export type SnapshotScope = 'board' | 'team' | 'user';

/**
 * The bucket a snapshot belongs to. One row per scope + type + day: a
 * recompute during the same day overwrites, it does not append.
 */
function periodBounds(period: 'day' = 'day') {
  return period === 'day' ? "date(created_at) = date('now')" : "1 = 1";
}

/**
 * Write (or refresh) the snapshot for the current period.
 * Returns whether a new row was created — handy for the recompute endpoints.
 */
export async function persistKpiSnapshot(params: {
  scope: SnapshotScope;
  scopeId: string;
  kpiType: string;
  payload: unknown;
}): Promise<{ created: boolean; id: string }> {
  const existing = await db.execute({
    sql: `SELECT id FROM kpi_snapshots
          WHERE scope = ? AND scope_id = ? AND kpi_type = ? AND ${periodBounds()}
          ORDER BY created_at DESC LIMIT 1`,
    args: [params.scope, params.scopeId, params.kpiType],
  });

  const row = existing.rows[0] as unknown as { id: string } | undefined;
  const payload = JSON.stringify(params.payload);

  if (row) {
    await db.execute({
      sql: 'UPDATE kpi_snapshots SET payload = ? WHERE id = ?',
      args: [payload, row.id],
    });
    return { created: false, id: row.id };
  }

  const id = crypto.randomUUID();
  await db.execute({
    sql: `INSERT INTO kpi_snapshots (id, scope, scope_id, kpi_type, payload)
          VALUES (?, ?, ?, ?, ?)`,
    args: [id, params.scope, params.scopeId, params.kpiType, payload],
  });

  return { created: true, id };
}

export type PersistableInsight = {
  type: string;
  severity: string;
  title: string;
  message: string;
};

export type StoredInsight = PersistableInsight & { id: string; status: string };

/**
 * Store AI findings, one row per scope + type + period. Re-running the
 * analysis refreshes the wording of a still-pending finding instead of piling
 * up near-identical rows; findings a human already accepted or dismissed are
 * left alone so the decision is not silently reopened.
 */
export async function persistInsights(
  scope: 'team' | 'board',
  scopeId: string,
  insights: PersistableInsight[],
): Promise<StoredInsight[]> {
  const stored: StoredInsight[] = [];

  for (const insight of insights) {
    const existing = await db.execute({
      sql: `SELECT id, status FROM ai_insights
            WHERE scope = ? AND scope_id = ? AND type = ? AND ${periodBounds()}
            ORDER BY created_at DESC LIMIT 1`,
      args: [scope, scopeId, insight.type],
    });

    const row = existing.rows[0] as unknown as { id: string; status: string } | undefined;

    if (row) {
      if (row.status === 'pending') {
        await db.execute({
          sql: 'UPDATE ai_insights SET severity = ?, title = ?, message = ? WHERE id = ?',
          args: [insight.severity, insight.title, insight.message, row.id],
        });
      }

      stored.push({ id: row.id, status: row.status, ...insight });
      continue;
    }

    const id = crypto.randomUUID();
    await db.execute({
      sql: `INSERT INTO ai_insights (id, scope, scope_id, type, severity, title, message)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [id, scope, scopeId, insight.type, insight.severity, insight.title, insight.message],
    });

    stored.push({ id, status: 'pending', ...insight });
  }

  return stored;
}

export type Confidence = {
  /** True when the sample is too small for the number to be treated as fact. */
  lowConfidence: boolean;
  sampleSize: number;
  minimumSample: number;
  /** Short, human-readable reason — surfaced straight to the UI. */
  explanation: string | null;
};

/**
 * Grade a computed KPI by how much data went into it. Callers attach the
 * result to their response so a proxy indicator is never mistaken for a
 * measured one.
 */
export function assessConfidence(sampleSize: number, minimumSample: number, subject: string): Confidence {
  if (sampleSize >= minimumSample) {
    return { lowConfidence: false, sampleSize, minimumSample, explanation: null };
  }

  return {
    lowConfidence: true,
    sampleSize,
    minimumSample,
    explanation: sampleSize === 0
      ? `No ${subject} in the selected window — this value is a placeholder, not a measurement.`
      : `Based on only ${sampleSize} ${subject} (at least ${minimumSample} needed); treat as an indication, not a measurement.`,
  };
}
