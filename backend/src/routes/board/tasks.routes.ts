import { Elysia, t } from 'elysia';
import crypto from 'crypto';
import { db } from '../../../db';
import { hasPermission } from '../../lib/permissions';
import { recalculateBoardState } from './metrics';
import { logAuditEvent } from '../../lib/audit';
import {
  PRIORITIES,
  type ColumnRow,
  type TaskRow,
  getAccessibleBoard,
  getCurrentUser,
  normalizeText,
  resolveTeamMember,
} from './shared';

export default new Elysia()
  .post('/boards/:boardId/tasks', async ({ headers, params, body, set }) => {
    const user = await getCurrentUser(headers.authorization);
    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    const boardAccess = await getAccessibleBoard(params.boardId, user);
    if ('error' in boardAccess) {
      set.status = boardAccess.status;
      return { message: boardAccess.error };
    }

    const { board } = boardAccess;

    const title = normalizeText(body.title);
    if (!title) {
      set.status = 400;
      return { message: 'Task title is required' };
    }

    if (body.priority && !PRIORITIES.has(body.priority)) {
      set.status = 400;
      return { message: `Priority must be one of: ${[...PRIORITIES].join(', ')}` };
    }

    // Validate column exists and belongs to board
    const columnResult = await db.execute({
      sql: 'SELECT * FROM board_columns WHERE id = ? AND board_id = ?',
      args: [body.columnId, params.boardId],
    });

    if (columnResult.rows.length === 0) {
      set.status = 404;
      return { message: 'Column not found in this board' };
    }

    // Lot 05-E — Vérifier que l'assigné appartient à l'équipe du board
    if (body.assigneeId) {
      const memberCheck = await db.execute({
        sql: `SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ? LIMIT 1`,
        args: [board.team_id, body.assigneeId],
      });
      if (memberCheck.rows.length === 0) {
        set.status = 400;
        return { message: 'Assignee must be a member of the board team.' };
      }
    } else {
      // Assignee obligatoire
      set.status = 400;
      return { message: 'A task must be assigned to at least one team member' };
    }

    // Fetch assignee
    const assigneeResult = await db.execute({
      sql: 'SELECT id, email FROM users WHERE id = ?',
      args: [body.assigneeId],
    });

    const assignee = assigneeResult.rows[0] as unknown as { id: string; email: string } | undefined;
    if (!assignee) {
      set.status = 404;
      return { message: 'Assignee user not found' };
    }

    const taskId = crypto.randomUUID();

    await db.execute({
      sql: `INSERT INTO tasks (id, board_id, column_id, title, description, priority, due_date, complexity, assignee_id, assignee_email, created_by_email)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        taskId,
        params.boardId,
        body.columnId,
        title,
        normalizeText(body.description) || null,
        body.priority ?? 'medium',
        body.dueDate ?? null,
        body.complexity ?? null,
        body.assigneeId,
        assignee.email,
        user.email,
      ],
    });

    // Insert into task_assignees
    await db.execute({
      sql: 'INSERT OR IGNORE INTO task_assignees (task_id, user_email) VALUES (?, ?)',
      args: [taskId, assignee.email],
    });

    // Lot 05-E — Audit sur création de tâche
    await logAuditEvent({
      action: 'task_created',
      actorEmail: user.email,
      targetType: 'task',
      targetId: taskId,
      details: { title, assigneeEmail: assignee.email, boardId: params.boardId },
    });

    const taskResult = await db.execute({
      sql: 'SELECT * FROM tasks WHERE id = ?',
      args: [taskId],
    });

    const task = taskResult.rows[0] as unknown as TaskRow;

    await recalculateBoardState(params.boardId);

    const metricsResult = await db.execute({
      sql: 'SELECT * FROM board_metrics WHERE board_id = ?',
      args: [params.boardId],
    });

    return {
      message: 'Task created successfully',
      task: {
        id: task.id,
        boardId: task.board_id,
        columnId: task.column_id,
        title: task.title,
        description: task.description,
        priority: task.priority,
        status: task.status_slug,
        dueDate: task.due_date,
        complexity: task.complexity,
        assigneeId: task.assignee_id,
        assigneeEmail: task.assignee_email,
        createdByEmail: task.created_by_email,
        isProactive: (task as unknown as { is_proactive?: number }).is_proactive === 1,
      },
      metrics: metricsResult.rows[0] ?? null,
    };
  }, {
    body: t.Object({
      title: t.String(),
      columnId: t.String(),
      assigneeId: t.Optional(t.String()),
      description: t.Optional(t.String()),
      priority: t.Optional(t.String()),
      dueDate: t.Optional(t.String()),
      complexity: t.Optional(t.Number()),
    }),
  })

  .patch('/boards/:boardId/tasks/:taskId', async ({ headers, params, body, set }) => {
    const user = await getCurrentUser(headers.authorization);
    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    const boardAccess = await getAccessibleBoard(params.boardId, user);
    if ('error' in boardAccess) {
      set.status = boardAccess.status;
      return { message: boardAccess.error };
    }

    const taskResult = await db.execute({
      sql: 'SELECT * FROM tasks WHERE id = ? AND board_id = ?',
      args: [params.taskId, params.boardId],
    });

    const task = taskResult.rows[0] as TaskRow | undefined;

    if (!task) {
      set.status = 404;
      return { message: 'Task not found' };
    }

    // P0 — Contrôle de propriété
    const patchAssigneesResult = await db.execute({
      sql: 'SELECT user_email FROM task_assignees WHERE task_id = ?',
      args: [task.id],
    });
    const patchAssigneeEmails = (patchAssigneesResult.rows as unknown as { user_email: string }[]).map(r => r.user_email);
    const isPatchAssignee = patchAssigneeEmails.includes(user.email) || task.assignee_email === user.email;
    const isPatchBoardOwner = boardAccess.board.owner_email === user.email;
    const isPatchManagerOrAdmin = user.role === 'manager' || user.role === 'admin';

    if (!isPatchAssignee && !isPatchBoardOwner && !isPatchManagerOrAdmin) {
      set.status = 403;
      return { message: 'You can only edit tasks assigned to you. Ask a manager to reassign the task.' };
    }

    const updates: string[] = [];
    const values: Array<string | number | null> = [];

    if (typeof body.title === 'string') {
      const title = normalizeText(body.title);
      if (!title) {
        set.status = 400;
        return { message: 'Task title cannot be empty' };
      }
      updates.push('title = ?');
      values.push(title);
    }

    if (typeof body.description === 'string') {
      updates.push('description = ?');
      values.push(normalizeText(body.description) || null);
    }

    if (typeof body.priority === 'string') {
      if (!PRIORITIES.has(body.priority)) {
        set.status = 400;
        return { message: `Priority must be one of: ${[...PRIORITIES].join(', ')}` };
      }
      updates.push('priority = ?');
      values.push(body.priority);
    }

    if (typeof body.dueDate === 'string') {
      updates.push('due_date = ?');
      values.push(body.dueDate || null);
    }

    if (typeof body.complexity === 'number') {
      updates.push('complexity = ?');
      values.push(body.complexity);
    }

    if (typeof body.columnId === 'string') {
      const colResult = await db.execute({
        sql: 'SELECT id, slug FROM board_columns WHERE id = ? AND board_id = ?',
        args: [body.columnId, params.boardId],
      });
      if (colResult.rows.length === 0) {
        set.status = 404;
        return { message: 'Column not found in this board' };
      }
      const col = colResult.rows[0] as unknown as ColumnRow;
      updates.push('column_id = ?');
      values.push(body.columnId);
      updates.push('status_slug = ?');
      values.push(col.slug);

      // Lot 05-E — Audit sur déplacement de tâche
      await logAuditEvent({
        action: 'task_moved',
        actorEmail: user.email,
        targetType: 'task',
        targetId: params.taskId,
        details: { newColumnId: body.columnId, newStatus: col.slug },
      });
    }

    // Lot 05-E — Réassignation avec vérification équipe
    if (typeof body.assigneeId === 'string') {
      const memberCheck = await db.execute({
        sql: `SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ? LIMIT 1`,
        args: [boardAccess.board.team_id, body.assigneeId],
      });
      if (memberCheck.rows.length === 0) {
        set.status = 400;
        return { message: 'Assignee must be a member of the board team.' };
      }
      const newAssigneeResult = await db.execute({
        sql: 'SELECT id, email FROM users WHERE id = ?',
        args: [body.assigneeId],
      });
      const newAssignee = newAssigneeResult.rows[0] as unknown as { id: string; email: string } | undefined;
      if (!newAssignee) {
        set.status = 404;
        return { message: 'Assignee user not found' };
      }
      updates.push('assignee_id = ?');
      values.push(body.assigneeId);
      updates.push('assignee_email = ?');
      values.push(newAssignee.email);

      await db.execute({
        sql: 'INSERT OR IGNORE INTO task_assignees (task_id, user_email) VALUES (?, ?)',
        args: [params.taskId, newAssignee.email],
      });

      // Lot 05-E — Audit sur réassignation
      await logAuditEvent({
        action: 'task_created',
        actorEmail: user.email,
        targetType: 'task',
        targetId: params.taskId,
        details: { action: 'task_reassigned', newAssigneeEmail: newAssignee.email },
      });
    }

    if (updates.length === 0) {
      set.status = 400;
      return { message: 'No task changes provided' };
    }

    values.push(params.taskId);
    values.push(params.boardId);

    await db.execute({
      sql: `UPDATE tasks SET ${updates.join(', ')} WHERE id = ? AND board_id = ?`,
      args: values,
    });

    // Lot 05-E — Audit sur changement significatif
    if (updates.some(u => ['title = ?', 'priority = ?', 'complexity = ?', 'due_date = ?'].includes(u))) {
      await logAuditEvent({
        action: 'task_created',
        actorEmail: user.email,
        targetType: 'task',
        targetId: params.taskId,
        details: { action: 'task_updated', updatedFields: updates.filter(u => u !== 'status_slug = ?') },
      });
    }

    await recalculateBoardState(params.boardId);

    const updatedResult = await db.execute({
      sql: 'SELECT * FROM tasks WHERE id = ?',
      args: [params.taskId],
    });

    const updatedTask = updatedResult.rows[0] as unknown as TaskRow;

    return {
      message: 'Task updated successfully',
      task: {
        id: updatedTask.id,
        boardId: updatedTask.board_id,
        columnId: updatedTask.column_id,
        title: updatedTask.title,
        description: updatedTask.description,
        priority: updatedTask.priority,
        status: updatedTask.status_slug,
        dueDate: updatedTask.due_date,
        complexity: updatedTask.complexity,
        assigneeId: updatedTask.assignee_id,
        assigneeEmail: updatedTask.assignee_email,
        riskScore: (updatedTask as unknown as { risk_score?: number }).risk_score ?? null,
      },
    };
  }, {
    body: t.Object({
      title: t.Optional(t.String()),
      description: t.Optional(t.String()),
      priority: t.Optional(t.String()),
      dueDate: t.Optional(t.String()),
      complexity: t.Optional(t.Number()),
      columnId: t.Optional(t.String()),
      assigneeId: t.Optional(t.String()),
    }),
  })

  .delete('/boards/:boardId/tasks/:taskId', async ({ headers, params, set }) => {
    const user = await getCurrentUser(headers.authorization);
    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    const boardAccess = await getAccessibleBoard(params.boardId, user);
    if ('error' in boardAccess) {
      set.status = boardAccess.status;
      return { message: boardAccess.error };
    }

    if (user.role !== 'manager' && user.role !== 'admin') {
      set.status = 403;
      return { message: 'Only managers and admins can delete tasks' };
    }

    const taskResult = await db.execute({
      sql: 'SELECT * FROM tasks WHERE id = ? AND board_id = ?',
      args: [params.taskId, params.boardId],
    });

    const task = taskResult.rows[0] as unknown as TaskRow | undefined;
    if (!task) {
      set.status = 404;
      return { message: 'Task not found' };
    }

    await db.execute({
      sql: 'DELETE FROM tasks WHERE id = ? AND board_id = ?',
      args: [params.taskId, params.boardId],
    });

    // Lot 05-E — Audit sur suppression
    await logAuditEvent({
      action: 'task_deleted',
      actorEmail: user.email,
      targetType: 'task',
      targetId: params.taskId,
      details: { title: task.title, boardId: params.boardId },
    });

    await recalculateBoardState(params.boardId);

    return { message: 'Task deleted successfully' };
  });