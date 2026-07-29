/**
 * Tests — Conflits de réordonnancement des colonnes (positions dupliquées).
 * P3 — Dev 1
 */
import { describe, test, expect } from 'bun:test';

function validateColumnPositions(positions: number[]): { valid: boolean; duplicates: number[] } {
  const seen = new Set<number>();
  const duplicates: number[] = [];
  for (const pos of positions) {
    if (seen.has(pos)) duplicates.push(pos);
    else seen.add(pos);
  }
  return { valid: duplicates.length === 0, duplicates };
}

function normalizePositions(positions: number[]): number[] {
  return [...positions].sort((a, b) => a - b).map((_, i) => i);
}

describe('Column reorder — validation positions', () => {
  test('positions uniques → valid', () => {
    const result = validateColumnPositions([0, 1, 2, 3]);
    expect(result.valid).toBe(true);
    expect(result.duplicates).toHaveLength(0);
  });

  test('positions dupliquées → invalid', () => {
    const result = validateColumnPositions([0, 1, 1, 2]);
    expect(result.valid).toBe(false);
    expect(result.duplicates).toContain(1);
  });

  test('une seule colonne → valid', () => {
    expect(validateColumnPositions([0]).valid).toBe(true);
  });

  test('positions non contiguës → valid (gaps autorisés)', () => {
    expect(validateColumnPositions([0, 2, 5, 10]).valid).toBe(true);
  });

  test('plusieurs positions dupliquées', () => {
    const result = validateColumnPositions([0, 0, 1, 1, 2]);
    expect(result.valid).toBe(false);
    expect(result.duplicates).toContain(0);
    expect(result.duplicates).toContain(1);
  });
});

describe('Column reorder — normalisation', () => {
  test('normalise les positions en séquence 0,1,2...', () => {
    expect(normalizePositions([5, 2, 0, 8])).toEqual([0, 1, 2, 3]);
  });

  test('positions déjà normales restent inchangées', () => {
    expect(normalizePositions([0, 1, 2])).toEqual([0, 1, 2]);
  });

  test('une seule colonne → [0]', () => {
    expect(normalizePositions([99])).toEqual([0]);
  });
});

describe('Column reorder — cas métier', () => {
  test('déplacer colonne du milieu vers le début', () => {
    expect(validateColumnPositions([2, 0, 1, 3]).valid).toBe(true);
  });

  test('deux colonnes à la même position → conflit', () => {
    const result = validateColumnPositions([0, 1, 1, 3]);
    expect(result.valid).toBe(false);
    expect(result.duplicates).toContain(1);
  });

  test('réordonnancement concurrent sans doublon → valid', () => {
    expect(validateColumnPositions([0, 1, 2, 3]).valid).toBe(true);
  });
});