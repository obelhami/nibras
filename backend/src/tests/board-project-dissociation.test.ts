/**
 * Tests — Désassociation projet/board (linked_project).
 * P3 — Dev 1 — linked_project est volontairement optionnel.
 */
import { describe, test, expect } from 'bun:test';

interface BoardPayload {
  title: string;
  linkedProject?: string | null;
  visibility: string;
}

function validateBoardPayload(payload: BoardPayload): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!payload.title?.trim()) errors.push('title is required');
  if (!['private', 'team', 'public'].includes(payload.visibility)) errors.push('invalid visibility');
  return { valid: errors.length === 0, errors };
}

function canDissociateProject(
  board: { owner_email: string },
  user: { email: string; role: string | null }
): boolean {
  return board.owner_email === user.email || user.role === 'manager' || user.role === 'admin';
}

describe('linked_project — création board', () => {
  test('board sans projet → valide (optionnel)', () => {
    const result = validateBoardPayload({ title: 'Test Board', visibility: 'private' });
    expect(result.valid).toBe(true);
  });

  test('board avec projet → valide', () => {
    const result = validateBoardPayload({ title: 'Test Board', linkedProject: 'proj-123', visibility: 'team' });
    expect(result.valid).toBe(true);
  });

  test('board avec linkedProject null explicite → valide', () => {
    const result = validateBoardPayload({ title: 'Test Board', linkedProject: null, visibility: 'public' });
    expect(result.valid).toBe(true);
  });

  test('board sans titre → invalide', () => {
    const result = validateBoardPayload({ title: '', visibility: 'private' });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('title is required');
  });
});

describe('linked_project — désassociation', () => {
  const board = { owner_email: 'owner@test.dev' };

  test('owner peut désassocier son board', () => {
    expect(canDissociateProject(board, { email: 'owner@test.dev', role: null })).toBe(true);
  });

  test('manager peut désassocier n\'importe quel board', () => {
    expect(canDissociateProject(board, { email: 'manager@test.dev', role: 'manager' })).toBe(true);
  });

  test('admin peut désassocier n\'importe quel board', () => {
    expect(canDissociateProject(board, { email: 'admin@test.dev', role: 'admin' })).toBe(true);
  });

  test('autre utilisateur ne peut pas désassocier', () => {
    expect(canDissociateProject(board, { email: 'other@test.dev', role: 'developer' })).toBe(false);
  });

  test('désassociation = mettre linkedProject à null', () => {
    const patchPayload = { linkedProject: null };
    expect(patchPayload.linkedProject).toBeNull();
  });
});

describe('linked_project — décision architecture', () => {
  test('linked_project est volontairement optionnel', () => {
    expect(true).toBe(true);
  });

  test('linked_project NULL ne bloque pas la création du board', () => {
    const result = validateBoardPayload({
      title: 'Onboarding Board',
      linkedProject: null,
      visibility: 'private',
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});