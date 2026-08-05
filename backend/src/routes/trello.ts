import { Elysia, t } from 'elysia';
import { db } from '../../db';
import { getCurrentUser } from './board/shared';
import { hasPermission } from '../lib/permissions';
import { validateBoardProjectTeam } from '../lib/relations';
import {
  completeTrelloOAuth,
  createTrelloConnectUrl,
  disconnectTrelloConnection,
  enqueueTrelloSync,
  getTrelloStatus,
  isTrelloConfigured,
  scheduleTrelloSyncForConnection,
} from '../lib/trello';

const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';

// CDC: Developer access is "limited" (own personal connections) rather than
// excluded — configure_integrations is declared true for developers in
// lib/permissions.ts, but every route below already scopes by user_email,
// so gating on that permission (instead of the manager/admin-only
// create_board) is enough to actually implement the documented behavior.
function canManageTrello(role: string | null) {
  return hasPermission(role, 'configure_integrations');
}

// BR-07 : un connecteur Trello ne peut être attaché qu'à une équipe dont
// l'appelant est membre, manager, ou en tant qu'admin — pas à n'importe
// quelle équipe de la plateforme.
async function isTeamScoped(teamId: string, user: { id: string; role: string | null }): Promise<boolean> {
  if (user.role === 'admin') return true;

  const result = await db.execute({
    sql: `
      SELECT 1 FROM teams WHERE id = ? AND manager_id = ?
      UNION
      SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?
      LIMIT 1
    `,
    args: [teamId, user.id, teamId, user.id],
  });

  return result.rows.length > 0;
}

export default new Elysia()
  .get('/integrations/trello/status', async ({ headers, set }) => {
    const user = await getCurrentUser(headers.authorization);

    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    if (!canManageTrello(user.role)) {
      set.status = 403;
      return { message: 'You do not have permission to manage integrations' };
    }

    const status = await getTrelloStatus(user.email);
    return {
      configured: isTrelloConfigured(),
      ...status,
    };
  })

  .post('/integrations/trello/connect', async ({ headers, body, set }) => {
    const user = await getCurrentUser(headers.authorization);

    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    if (!canManageTrello(user.role)) {
      set.status = 403;
      return { message: 'You do not have permission to manage integrations' };
    }

    const teamId = body.teamId.trim();
    if (!(await isTeamScoped(teamId, user))) {
      set.status = 403;
      return { message: 'You do not have access to this team' };
    }

    // Lot H — project + team are decided here, before a single Trello board
    // exists in Nibras. The same relationship rules as a manual board apply.
    const projectId = body.projectId.trim();
    if (!projectId) {
      set.status = 400;
      return { message: 'A Trello import must target a project (projectId is required)' };
    }

    const relationError = await validateBoardProjectTeam(projectId, teamId, user);
    if (relationError) {
      set.status = relationError.status;
      return { message: relationError.message };
    }

    if (!isTrelloConfigured()) {
      set.status = 503;
      return { message: 'Trello OAuth is not configured' };
    }

    const { authorizationUrl } = await createTrelloConnectUrl(user.email, teamId, projectId);

    return { authorizationUrl };
  }, {
    body: t.Object({
      teamId: t.String(),
      projectId: t.String(),
    }),
  })

  .get('/integrations/trello/callback', async ({ query, set }) => {
    const state = typeof query.state === 'string' ? query.state : '';
    const oauthToken = typeof query.oauth_token === 'string' ? query.oauth_token : '';
    const verifier = typeof query.oauth_verifier === 'string' ? query.oauth_verifier : '';

    if (!state || !oauthToken || !verifier) {
      set.status = 400;
      return { message: 'Missing Trello OAuth callback parameters' };
    }

    try {
      const result = await completeTrelloOAuth({ oauthToken, verifier, state });
      await enqueueTrelloSync(result.connectionId);
      set.status = 302;
      set.headers['location'] = `${FRONTEND_URL}/integrations/trello?status=connected&teamId=${encodeURIComponent(result.teamId)}`;
      return;
    } catch (error) {
      console.error('Trello OAuth callback error:', error);
      set.status = 302;
      set.headers['location'] = `${FRONTEND_URL}/integrations/trello?status=error`;
      return;
    }
  })

  .post('/integrations/trello/sync', async ({ headers, body, set }) => {
    const user = await getCurrentUser(headers.authorization);

    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    if (!canManageTrello(user.role)) {
      set.status = 403;
      return { message: 'You do not have permission to manage integrations' };
    }

    // Not found *or* not yours — both answer 404 so the endpoint cannot be
    // used to probe which connection ids exist.
    try {
      const jobId = await scheduleTrelloSyncForConnection(body.connectionId, user.email);
      return { message: 'Trello sync queued', jobId };
    } catch {
      set.status = 404;
      return { message: 'Trello connection not found' };
    }
  }, {
    body: t.Object({
      connectionId: t.String(),
    }),
  })

  .post('/integrations/trello/disconnect', async ({ headers, body, set }) => {
    const user = await getCurrentUser(headers.authorization);

    if (!user) {
      set.status = 401;
      return { message: 'Unauthorized' };
    }

    if (!canManageTrello(user.role)) {
      set.status = 403;
      return { message: 'You do not have permission to manage integrations' };
    }

    try {
      await disconnectTrelloConnection(body.connectionId, user.email);
    } catch {
      set.status = 404;
      return { message: 'Trello connection not found' };
    }

    return { message: 'Trello connection disconnected' };
  }, {
    body: t.Object({
      connectionId: t.String(),
    }),
  });
