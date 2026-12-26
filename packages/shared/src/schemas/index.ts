import { z } from 'zod';
import {
  CHAT_MODERATION_STATUSES,
  EXTRA_TYPES,
  INNINGS_STATUSES,
  MATCH_FORMATS,
  MATCH_STATUSES,
  PREDICTION_BUCKETS,
  PREDICTION_STATUSES,
  USER_ROLES,
  WICKET_TYPES,
  WS_EVENT_TYPES,
  WS_PROTOCOL_VERSION,
} from '../constants/index.js';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const isoTimestampSchema = z.string().datetime({ offset: true });
export const idSchema = z.string().min(1).max(128);

// ---------------------------------------------------------------------------
// Users & Roles
// ---------------------------------------------------------------------------

export const userRoleSchema = z.enum(USER_ROLES);

export const userSchema = z.object({
  id: idSchema,
  email: z.string().email(),
  displayName: z.string().min(2).max(60),
  role: userRoleSchema,
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

export const publicUserSchema = userSchema.pick({
  id: true,
  displayName: true,
  role: true,
});

// ---------------------------------------------------------------------------
// Authentication & User Profile Contracts (Phase 3)
// ---------------------------------------------------------------------------

export const normalizedEmailSchema = z
  .string()
  .trim()
  .min(1, 'Email is required.')
  .max(255, 'Email must be at most 255 characters.')
  .email('Enter a valid email address.')
  .transform((value) => value.toLowerCase());

export const signupPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be at most 128 characters.')
  .refine((val) => /[a-z]/.test(val), 'Password must include a lowercase letter.')
  .refine((val) => /[A-Z]/.test(val), 'Password must include an uppercase letter.')
  .refine((val) => /\d/.test(val), 'Password must include a number.')
  .refine((val) => /[^A-Za-z0-9]/.test(val), 'Password must include a special character.');

export const signupRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters.')
      .max(100, 'Name must be at most 100 characters.'),
    email: normalizedEmailSchema,
    password: signupPasswordSchema,
  })
  .strict();

export const loginRequestSchema = z
  .object({
    email: normalizedEmailSchema,
    password: z
      .string()
      .min(1, 'Password is required.')
      .max(128, 'Password must be at most 128 characters.'),
  })
  .strict();

export const authUserSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  email: z.string().email(),
  role: userRoleSchema,
});

export const authResponseSchema = z.object({
  token: z.string().min(1),
  user: authUserSchema,
});

export const userProfileResponseSchema = authUserSchema.extend({
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

// ---------------------------------------------------------------------------
// Match & Innings
// ---------------------------------------------------------------------------

export const matchFormatSchema = z.enum(MATCH_FORMATS);
export const matchStatusSchema = z.enum(MATCH_STATUSES);

export const teamSummarySchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(80),
  shortName: z.string().min(2).max(8),
  logoUrl: z.string().url().optional(),
});

export const matchSchema = z.object({
  id: idSchema,
  title: z.string().min(1).max(140),
  venue: z.string().min(1).max(140).optional(),
  format: matchFormatSchema,
  oversPerInnings: z.number().int().positive().max(50),
  status: matchStatusSchema,
  homeTeam: teamSummarySchema,
  awayTeam: teamSummarySchema,
  currentInningsNumber: z.number().int().min(1).max(4).optional(),
  scheduledStartAt: isoTimestampSchema,
  startedAt: isoTimestampSchema.optional(),
  completedAt: isoTimestampSchema.optional(),
  resultSummary: z.string().max(240).optional(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

export const inningsStatusSchema = z.enum(INNINGS_STATUSES);

export const inningsSchema = z.object({
  id: idSchema,
  matchId: idSchema,
  inningsNumber: z.number().int().min(1).max(4),
  battingTeamId: idSchema,
  bowlingTeamId: idSchema,
  status: inningsStatusSchema,
  runs: z.number().int().min(0),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().min(0),
  extras: z.number().int().min(0),
  targetRuns: z.number().int().positive().optional(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

// ---------------------------------------------------------------------------
// Ball Event
// ---------------------------------------------------------------------------

export const extraTypeSchema = z.enum(EXTRA_TYPES);
export const wicketTypeSchema = z.enum(WICKET_TYPES);

export const ballEventSchema = z.object({
  id: idSchema,
  matchId: idSchema,
  inningsId: idSchema,
  sequenceNumber: z.number().int().positive(),
  overNumber: z.number().int().min(0),
  ballInOver: z.number().int().min(1),
  isLegalDelivery: z.boolean(),
  batsmanRuns: z.number().int().min(0).max(6),
  extraType: extraTypeSchema,
  extraRuns: z.number().int().min(0).max(7),
  totalRuns: z.number().int().min(0).max(13),
  isWicket: z.boolean(),
  wicketType: wicketTypeSchema.optional(),
  strikerName: z.string().min(1).max(80),
  nonStrikerName: z.string().min(1).max(80).optional(),
  bowlerName: z.string().min(1).max(80),
  dismissedBatterName: z.string().min(1).max(80).optional(),
  commentaryText: z.string().max(500).optional(),
  aiCommentaryText: z.string().max(1000).optional(),
  createdAt: isoTimestampSchema,
});

// ---------------------------------------------------------------------------
// Predictions
// ---------------------------------------------------------------------------

export const predictionBucketSchema = z.enum(PREDICTION_BUCKETS);
export const predictionStatusSchema = z.enum(PREDICTION_STATUSES);

export const submitPredictionRequestSchema = z
  .object({
    innings: z.number().int().min(1).max(2),
    over: z.number().int().min(1).max(50),
    bucket: predictionBucketSchema,
  })
  .strict();

export const predictionRecordResponseSchema = z.object({
  id: idSchema,
  matchId: idSchema,
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  bucket: predictionBucketSchema,
  status: predictionStatusSchema,
  actualRuns: z.number().int().min(0).nullable(),
  pointsAwarded: z.number().int().min(0).nullable(),
  createdAt: isoTimestampSchema,
  scoredAt: isoTimestampSchema.nullable(),
});

export const leaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  userId: idSchema,
  displayName: z.string().min(1).max(100),
  totalPoints: z.number().int().min(0),
  correctPredictions: z.number().int().min(0),
  totalScored: z.number().int().min(0),
  accuracyPercent: z.number().min(0).max(100),
});

export const leaderboardResponseSchema = z.object({
  matchId: idSchema,
  entries: z.array(leaderboardEntrySchema),
  updatedAt: isoTimestampSchema,
});

export const predictionUpdateEventSchema = z.object({
  type: z.literal('prediction_update'),
  matchId: idSchema,
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  totalPredictions: z.number().int().min(0),
  timestamp: isoTimestampSchema,
});

export const predictionResultEventSchema = z.object({
  type: z.literal('prediction_result'),
  matchId: idSchema,
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  actualRuns: z.number().int().min(0),
  winningBucket: predictionBucketSchema,
  scoredCount: z.number().int().min(0),
  timestamp: isoTimestampSchema,
});

export const leaderboardUpdateEventSchema = z.object({
  type: z.literal('leaderboard_update'),
  matchId: idSchema,
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  entries: z.array(leaderboardEntrySchema),
  timestamp: isoTimestampSchema,
});

export const predictionSchema = z.object({
  id: idSchema,
  matchId: idSchema,
  inningsId: idSchema,
  userId: idSchema,
  overNumber: z.number().int().min(0),
  bucket: predictionBucketSchema,
  actualRuns: z.number().int().min(0).optional(),
  isCorrect: z.boolean().optional(),
  pointsAwarded: z.number().int().min(0).optional(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

// ---------------------------------------------------------------------------
// Fan Chat
// ---------------------------------------------------------------------------

export const chatModerationStatusSchema = z.enum(CHAT_MODERATION_STATUSES);

export const chatMessageRequestSchema = z
  .object({
    text: z
      .string()
      .transform((val) => val.trim())
      .pipe(
        z
          .string()
          .min(1, 'Message cannot be empty.')
          .max(280, 'Message must be at most 280 characters.'),
      ),
  })
  .strict();

export const chatMessageItemSchema = z.object({
  id: idSchema,
  matchId: idSchema,
  userId: idSchema,
  displayName: z.string().min(1).max(100),
  text: z.string().min(1).max(500),
  createdAt: isoTimestampSchema,
});

export const chatHistoryResponseSchema = z.object({
  matchId: idSchema,
  messages: z.array(chatMessageItemSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

export const chatMessageEventSchema = z.object({
  type: z.literal('chat_message'),
  id: idSchema,
  matchId: idSchema,
  userId: idSchema,
  displayName: z.string().min(1).max(100),
  text: z.string().min(1).max(500),
  createdAt: isoTimestampSchema,
});

export const moderationCategorySchema = z.enum([
  'safe',
  'abuse',
  'harassment',
  'hate_speech',
  'threat',
  'sexual_harassment',
  'spam',
  'harmful',
]);

export const moderationDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  category: moderationCategorySchema,
  reason: z.string().min(1).max(160),
});

// ---------------------------------------------------------------------------
// Phase 8 — Gemini AI Commentary, Ask the Match & Innings Summary
// ---------------------------------------------------------------------------

export const commentarySourceSchema = z.enum(['pending', 'ai_generated', 'fallback', 'failed']);

export const commentaryEventSchema = z.object({
  type: z.literal('commentary'),
  matchId: idSchema,
  seq: z.number().int().positive(),
  commentaryId: idSchema,
  text: z.string().min(1).max(400),
  source: commentarySourceSchema.optional(),
  provider: z.enum(['gemini', 'groq']).nullable().optional(),
  model: z.string().max(120).nullable().optional(),
  createdAt: isoTimestampSchema,
});

export const commentaryItemSchema = z.object({
  id: idSchema,
  ballId: idSchema,
  seq: z.number().int().positive(),
  text: z.string().min(1).max(400),
  status: z.enum(['pending', 'ready', 'failed']),
  source: commentarySourceSchema.optional(),
  provider: z.enum(['gemini', 'groq']).nullable().optional(),
  model: z.string().max(120).nullable().optional(),
  createdAt: isoTimestampSchema,
});

export const commentaryProviderStateSchema = z.enum([
  'idle',
  'generating',
  'live',
  'gemini_active',
  'groq_active',
  'groq_backup_active',
  'gemini_backup_active',
  'limit_reached',
  'recovering',
  'quota_paused',
  'error',
  'unconfigured',
]);

export const providerHealthStatusSchema = z.enum([
  'ok',
  'quota_exhausted',
  'rate_limited',
  'error',
  'recovering',
  'unconfigured',
]);

export const commentaryStatusSummarySchema = z.object({
  provider: z.enum(['gemini', 'groq']),
  primaryProvider: z.enum(['gemini', 'groq']).optional(),
  state: commentaryProviderStateSchema,
  retryAt: isoTimestampSchema.nullable(),
  message: z.string().max(240).nullable(),
  providers: z
    .object({
      gemini: providerHealthStatusSchema,
      groq: providerHealthStatusSchema,
    })
    .optional(),
});

export const commentaryStatusEventSchema = z.object({
  type: z.literal('commentary_status'),
  matchId: idSchema,
  provider: z.enum(['gemini', 'groq']),
  primaryProvider: z.enum(['gemini', 'groq']).optional(),
  state: commentaryProviderStateSchema,
  retryAt: isoTimestampSchema.nullable(),
  message: z.string().max(240).nullable(),
  providers: z.object({
    gemini: providerHealthStatusSchema,
    groq: providerHealthStatusSchema,
  }),
  timestamp: isoTimestampSchema,
});

export const askMatchRequestSchema = z
  .object({
    question: z
      .string()
      .transform((val) => val.trim())
      .pipe(
        z
          .string()
          .min(2, 'Question must be at least 2 characters.')
          .max(280, 'Question must be at most 280 characters.'),
      ),
  })
  .strict();

export const askMatchResponseSchema = z.object({
  answer: z.string().min(1).max(1000),
});

export const summaryHighlightSchema = z.object({
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(260),
  seq: z.number().int().min(0),
  player: z.string().max(80).nullable(),
});

export const inningsSummarySchema = z.object({
  id: idSchema,
  matchId: idSchema,
  inningsNumber: z.number().int().min(1).max(2),
  highlights: z.tuple([summaryHighlightSchema, summaryHighlightSchema, summaryHighlightSchema]),
  generatedBy: z.enum(['gemini', 'deterministic']),
  createdAt: isoTimestampSchema,
});

export const chatMessageSchema = z.object({
  id: idSchema,
  matchId: idSchema,
  userId: idSchema,
  author: publicUserSchema,
  content: z.string().min(1).max(500),
  moderationStatus: chatModerationStatusSchema,
  moderationReason: z.string().max(240).optional(),
  createdAt: isoTimestampSchema,
});

// ---------------------------------------------------------------------------
// WebSocket Event Envelope
// ---------------------------------------------------------------------------

export const wsEventTypeSchema = z.enum(WS_EVENT_TYPES);

/**
 * Factory for strongly typed WebSocket envelopes while allowing unknown payloads
 * to be validated safely at runtime before narrowing to a concrete event schema.
 */
export const createWsEventEnvelopeSchema = <T extends z.ZodTypeAny>(payloadSchema: T) =>
  z.object({
    version: z.literal(WS_PROTOCOL_VERSION),
    eventId: idSchema,
    type: wsEventTypeSchema,
    matchId: idSchema.optional(),
    sequence: z.number().int().min(0).optional(),
    timestamp: isoTimestampSchema,
    payload: payloadSchema,
  });

export const wsEventEnvelopeSchema = createWsEventEnvelopeSchema(z.unknown());

/**
 * Required Phase 5 real-time ball delivery broadcast contract.
 * Preserves the assignment fields (`type`, `seq`, `matchId`, `innings`, `over`,
 * `ball`, `runs`, `extras`, `wicket`, `timestamp`) while including optional
 * display metadata used by the scoreboard UI.
 */
export const ballBroadcastEventSchema = z.object({
  type: z.literal('ball'),
  seq: z.number().int().positive(),
  matchId: idSchema,
  matchSlug: z.string().min(1).max(64).nullable().optional(),
  innings: z.number().int().min(1).max(4),
  over: z.number().int().min(0),
  ball: z.number().int().min(1),
  runs: z.number().int().min(0),
  extras: z
    .object({
      type: z.enum(['none', 'wide', 'no_ball', 'bye', 'leg_bye']).optional(),
      runs: z.number().int().min(0).optional(),
    })
    .passthrough(),
  wicket: z.boolean(),
  wicketType: wicketTypeSchema.nullable().optional(),
  runsBat: z.number().int().min(0).optional(),
  isLegal: z.boolean().optional(),
  batter: z.string().min(1).max(80).optional(),
  nonStriker: z.string().max(80).nullable().optional(),
  dismissedBatter: z.string().max(80).nullable().optional(),
  bowler: z.string().min(1).max(80).optional(),
  timestamp: isoTimestampSchema,
});

export const pushSubscribeRequestSchema = z
  .object({
    endpoint: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://') || u.startsWith('http://localhost'), {
        message: 'Push endpoint must use HTTPS.',
      }),
    keys: z.object({
      p256dh: z.string().min(16).max(256),
      auth: z.string().min(8).max(128),
    }),
    matchId: z.string().min(1).max(64).optional(),
    enabled: z.boolean().optional().default(true),
  })
  .strict();

export const pushUnsubscribeRequestSchema = z
  .object({
    endpoint: z.string().url(),
  })
  .strict();

export const pushStatusResponseSchema = z.object({
  configured: z.boolean(),
  publicKey: z.string().nullable(),
  subscribedCount: z.number().int().min(0),
  matchIds: z.array(z.string()),
});

export const matchModeSchema = z.enum(['real', 'demo']);
export const matchCategorySchema = z.enum(['international', 'domestic']);
export const dataFreshnessStatusSchema = z.enum([
  'live',
  'delayed',
  'stale',
  'syncing',
  'completed',
  'unavailable',
]);

export const realTeamSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  shortName: z.string().min(1),
  logoUrl: z.string().url().nullable(),
});

export const realInningsSummarySchema = z.object({
  inningsNumber: z.number().int().min(1).max(4),
  teamId: z.string().min(1),
  teamName: z.string().min(1),
  runs: z.number().int().min(0),
  wickets: z.number().int().min(0),
  legalBalls: z.number().int().min(0),
  overs: z.string(),
  extras: z.number().int().min(0),
});

export const realMatchSummarySchema = z.object({
  provider: z.string(),
  providerMatchId: z.string(),
  name: z.string(),
  status: matchStatusSchema,
  statusText: z.string(),
  format: matchFormatSchema,
  category: matchCategorySchema,
  seriesId: z.string().nullable(),
  seriesName: z.string().nullable(),
  venue: z.string().nullable(),
  tossSummary: z.string().nullable(),
  homeTeam: realTeamSummarySchema,
  awayTeam: realTeamSummarySchema,
  innings: z.array(realInningsSummarySchema),
  currentInnings: z.number().int().min(1).max(4),
  targetRuns: z.number().int().nullable(),
  resultSummary: z.string().nullable(),
  startingAt: z.string().nullable(),
  providerUpdatedAt: z.string().nullable(),
  freshnessStatus: dataFreshnessStatusSchema,
  hasBallByBall: z.boolean(),
});

export const liveProviderStatusSchema = z.object({
  configured: z.boolean(),
  provider: z.string(),
  supportsBallByBall: z.boolean(),
  supportsCommentary: z.boolean(),
  supportsPlayingXI: z.boolean(),
  supportsStandings: z.boolean(),
  message: z.string(),
});

export const realtimeEventSchema = z.discriminatedUnion('type', [
  ballBroadcastEventSchema,
  predictionUpdateEventSchema,
  predictionResultEventSchema,
  leaderboardUpdateEventSchema,
  chatMessageEventSchema,
  commentaryEventSchema,
  commentaryStatusEventSchema,
]);

export const wsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    matchId: idSchema,
  }),
  z.object({
    type: z.literal('unsubscribe'),
    matchId: idSchema,
  }),
  z.object({
    type: z.literal('ping'),
  }),
]);

// ---------------------------------------------------------------------------
// Standard API Envelopes
// ---------------------------------------------------------------------------

export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  service: z.string().min(1),
  timestamp: isoTimestampSchema,
});
