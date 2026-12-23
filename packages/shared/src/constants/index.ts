/**
 * Domain constants shared across web, api, and test suites.
 * Values here are part of the external contract; avoid breaking renames.
 */

export const USER_ROLES = ['fan', 'admin'] as const;

export const MATCH_FORMATS = ['T20', 'ODI', 'TEST'] as const;

export const MATCH_STATUSES = [
  'scheduled',
  'live',
  'innings_break',
  'paused',
  'completed',
  'abandoned',
] as const;

export const INNINGS_STATUSES = ['not_started', 'in_progress', 'completed'] as const;

export const EXTRA_TYPES = ['none', 'wide', 'no_ball', 'bye', 'leg_bye', 'penalty'] as const;

export const WICKET_TYPES = [
  'bowled',
  'caught',
  'lbw',
  'run_out',
  'stumped',
  'hit_wicket',
  'retired_hurt',
  'obstructing_field',
] as const;

/**
 * Over-level run prediction buckets defined by the assignment contract.
 */
export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;

export const PREDICTION_STATUSES = ['pending', 'exact', 'adjacent', 'missed'] as const;

export const CHAT_MODERATION_STATUSES = ['approved', 'flagged', 'removed', 'pending'] as const;

export const WS_EVENT_TYPES = [
  'connection.ack',
  'match.snapshot',
  'match.status_changed',
  'ball.recorded',
  'innings.completed',
  'wicket.alert',
  'prediction.updated',
  'leaderboard.updated',
  'chat.message',
  'chat.moderated',
  'ai.commentary',
  'error',
  'ping',
  'pong',
] as const;

export const API_ROUTES = {
  health: '/health',
  apiHealth: '/api/health',
  apiHealthDb: '/api/health/db',
  apiHealthRealtime: '/api/health/realtime',
  apiV1Health: '/api/v1/health',
  auth: {
    signup: '/api/auth/signup',
    register: '/api/auth/register',
    login: '/api/auth/login',
    logout: '/api/auth/logout',
    me: '/api/auth/me',
  },
  users: {
    me: '/api/users/me',
  },
  admin: {
    status: '/api/admin/status',
  },
  matches: {
    list: '/api/matches',
    byId: (matchId: string) => `/api/matches/${matchId}`,
    balls: (matchId: string) => `/api/matches/${matchId}/balls`,
    simulate: (matchId: string) => `/api/matches/${matchId}/simulate`,
    predictions: (matchId: string) => `/api/matches/${matchId}/predictions`,
    myPredictions: (matchId: string) => `/api/matches/${matchId}/predictions/me`,
    predictionResults: (matchId: string) => `/api/matches/${matchId}/predictions/results`,
    leaderboard: (matchId: string) => `/api/matches/${matchId}/leaderboard`,
    chat: (matchId: string) => `/api/matches/${matchId}/chat`,
    ask: (matchId: string) => `/api/matches/${matchId}/ask`,
    commentary: (matchId: string) => `/api/matches/${matchId}/commentary`,
    summary: (matchId: string) => `/api/matches/${matchId}/summary`,
  },
  simulator: {
    start: (matchId: string) => `/api/simulator/${matchId}/start`,
    pause: (matchId: string) => `/api/simulator/${matchId}/pause`,
    step: (matchId: string) => `/api/simulator/${matchId}/step`,
    reset: (matchId: string) => `/api/simulator/${matchId}/reset`,
  },
} as const;

export const REDIS_CHANNELS = {
  matchEvents: (matchId: string) => `krikbuzz:match:${matchId}:events`,
  matchChat: (matchId: string) => `krikbuzz:match:${matchId}:chat`,
  globalMatches: 'krikbuzz:matches:global',
} as const;

export const WS_PROTOCOL_VERSION = 1 as const;
