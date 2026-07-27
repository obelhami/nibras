/**
 * KPI Glossary — Route tests (src/routes/kpi-glossary.ts)
 *
 * Unlike most route files, kpi-glossary.ts has no DB/auth dependency at
 * all (deliberately public, static in-memory data) — so unlike the rest
 * of this codebase's tests (which test extracted pure logic), this file
 * exercises the actual Elysia app via `.handle()`, hitting the 3 real
 * endpoints end to end.
 *
 * Usage :
 *   bun test src/tests/kpi-glossary.test.ts
 */

import { describe, test, expect } from 'bun:test';
import glossaryRoutes from '../routes/kpi-glossary';

const BASE = 'http://localhost';

async function get(path: string): Promise<{ status: number; body: any }> {
  const response = await glossaryRoutes.handle(new Request(`${BASE}${path}`));
  const body = await response.json();
  return { status: response.status, body };
}

describe('GET /kpi/glossary', () => {
  test('returns the full glossary with metadata', async () => {
    const { status, body } = await get('/kpi/glossary');
    expect(status).toBe(200);
    expect(body.glossary_version).toBe('1.0');
    expect(Array.isArray(body.entries)).toBe(true);
    expect(body.total).toBe(body.entries.length);
    expect(body.entries.length).toBeGreaterThan(0);
  });

  test('every entry has the documented fields', async () => {
    const { body } = await get('/kpi/glossary');
    for (const entry of body.entries) {
      expect(typeof entry.code).toBe('string');
      expect(typeof entry.formula).toBe('string');
      expect(typeof entry.formula_version).toBe('string');
      expect(Array.isArray(entry.required_data)).toBe(true);
      expect(Array.isArray(entry.confidence_factors)).toBe(true);
      expect(Array.isArray(entry.cross_with)).toBe(true);
    }
  });

  test('filters by category', async () => {
    const { body } = await get('/kpi/glossary?category=emotional');
    expect(body.entries.length).toBeGreaterThan(0);
    expect(body.entries.every((entry: { category: string }) => entry.category === 'emotional')).toBe(true);
  });

  test('an unknown category returns an empty list rather than erroring', async () => {
    const { status, body } = await get('/kpi/glossary?category=not-a-real-category');
    expect(status).toBe(200);
    expect(body.entries).toEqual([]);
  });
});

describe('GET /kpi/glossary/:code', () => {
  test('returns the matching entry for a known code', async () => {
    const { status, body } = await get('/kpi/glossary/ADT');
    expect(status).toBe(200);
    expect(body.code).toBe('ADT');
    expect(body.name).toBe('Average Delivery Time');
  });

  test('is case-insensitive', async () => {
    const { status, body } = await get('/kpi/glossary/adt');
    expect(status).toBe(200);
    expect(body.code).toBe('ADT');
  });

  test('returns 404 with the list of available codes for an unknown code', async () => {
    const { status, body } = await get('/kpi/glossary/NOT_A_KPI');
    expect(status).toBe(404);
    expect(Array.isArray(body.available_codes)).toBe(true);
    expect(body.available_codes).toContain('ADT');
  });
});

describe('GET /kpi/glossary/:code/context', () => {
  test('returns core fields without query params, and no confidence block', async () => {
    const { status, body } = await get('/kpi/glossary/VRR/context');
    expect(status).toBe(200);
    expect(body.code).toBe('VRR');
    expect(body.non_punitive_reminder).toBeTruthy();
    expect(body.confidence).toBeUndefined();
  });

  test('returns 404 for an unknown code', async () => {
    const { status } = await get('/kpi/glossary/NOT_A_KPI/context');
    expect(status).toBe(404);
  });

  test.each([
    ['2', 'insufficient'],
    ['9', 'low'],
    ['29', 'medium'],
    ['30', 'high'],
  ])('sample_size=%s maps to confidence=%s', async (sampleSize, expected) => {
    const { body } = await get(`/kpi/glossary/ADT/context?sample_size=${sampleSize}`);
    expect(body.confidence).toBe(expected);
    expect(body.sample_size).toBe(Number(sampleSize));
  });

  test('a 0-100 ranged KPI with a high value gets a favorable contextual reading', async () => {
    const { body } = await get('/kpi/glossary/VRR/context?value=85');
    expect(body.provided_value).toBe(85);
    expect(body.contextual_reading).toContain('favorable');
    expect(body.business_reading).toBeTruthy();
  });

  test('a 0-100 ranged KPI with a low value gets an attention-signal reading', async () => {
    const { body } = await get('/kpi/glossary/VRR/context?value=20');
    expect(body.contextual_reading).toContain('attention');
  });

  test('an unranged (0+) KPI compares against team history instead of a fixed threshold', async () => {
    const { body } = await get('/kpi/glossary/ADT/context?value=12');
    expect(body.contextual_reading).toContain('12');
    expect(body.contextual_reading.toLowerCase()).toContain('historique');
  });

  test('omits contextual_reading entirely when no value is provided', async () => {
    const { body } = await get('/kpi/glossary/ADT/context');
    expect(body.contextual_reading).toBeUndefined();
    expect(body.provided_value).toBeUndefined();
  });
});
