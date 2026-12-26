import type { z } from 'zod';
import type {
  apiErrorResponseSchema,
  askMatchRequestSchema,
  askMatchResponseSchema,
  authResponseSchema,
  authUserSchema,
  ballBroadcastEventSchema,
  ballEventSchema,
  chatHistoryResponseSchema,
  chatMessageEventSchema,
  chatMessageItemSchema,
  chatMessageRequestSchema,
  chatMessageSchema,
  chatModerationStatusSchema,
  commentaryEventSchema,
  commentaryItemSchema,
  commentaryProviderStateSchema,
  commentarySourceSchema,
  commentaryStatusEventSchema,
  commentaryStatusSummarySchema,
  providerHealthStatusSchema,
  dataFreshnessStatusSchema,
  extraTypeSchema,
  healthResponseSchema,
  inningsSchema,
  inningsStatusSchema,
  inningsSummarySchema,
  leaderboardEntrySchema,
  leaderboardResponseSchema,
  leaderboardUpdateEventSchema,
  liveProviderStatusSchema,
  loginRequestSchema,
  matchCategorySchema,
  matchFormatSchema,
  matchModeSchema,
  matchSchema,
  matchStatusSchema,
  moderationCategorySchema,
  moderationDecisionSchema,
  predictionBucketSchema,
  predictionRecordResponseSchema,
  predictionResultEventSchema,
  predictionSchema,
  predictionStatusSchema,
  predictionUpdateEventSchema,
  publicUserSchema,
  pushStatusResponseSchema,
  pushSubscribeRequestSchema,
  pushUnsubscribeRequestSchema,
  realInningsSummarySchema,
  realMatchSummarySchema,
  realTeamSummarySchema,
  realtimeEventSchema,
  signupRequestSchema,
  submitPredictionRequestSchema,
  summaryHighlightSchema,
  teamSummarySchema,
  userProfileResponseSchema,
  userRoleSchema,
  userSchema,
  wicketTypeSchema,
  wsClientMessageSchema,
  wsEventTypeSchema,
} from '../schemas/index.js';
import type { WS_PROTOCOL_VERSION } from '../constants/index.js';

export type UserRole = z.infer<typeof userRoleSchema>;
export type User = z.infer<typeof userSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;
export type SignupRequest = z.infer<typeof signupRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
export type UserProfileResponse = z.infer<typeof userProfileResponseSchema>;

export type MatchFormat = z.infer<typeof matchFormatSchema>;
export type MatchMode = z.infer<typeof matchModeSchema>;
export type MatchCategory = z.infer<typeof matchCategorySchema>;
export type DataFreshnessStatus = z.infer<typeof dataFreshnessStatusSchema>;
export type MatchStatus = z.infer<typeof matchStatusSchema>;
export type TeamSummary = z.infer<typeof teamSummarySchema>;
export type Match = z.infer<typeof matchSchema>;
export type RealTeamSummary = z.infer<typeof realTeamSummarySchema>;
export type RealInningsSummary = z.infer<typeof realInningsSummarySchema>;
export type RealMatchSummary = z.infer<typeof realMatchSummarySchema>;
export type LiveProviderStatus = z.infer<typeof liveProviderStatusSchema>;

export type InningsStatus = z.infer<typeof inningsStatusSchema>;
export type Innings = z.infer<typeof inningsSchema>;

export type ExtraType = z.infer<typeof extraTypeSchema>;
export type WicketType = z.infer<typeof wicketTypeSchema>;
export type BallEvent = z.infer<typeof ballEventSchema>;
export type BallBroadcastEvent = z.infer<typeof ballBroadcastEventSchema>;

export type PredictionBucket = z.infer<typeof predictionBucketSchema>;
export type PredictionStatus = z.infer<typeof predictionStatusSchema>;
export type Prediction = z.infer<typeof predictionSchema>;
export type SubmitPredictionRequest = z.infer<typeof submitPredictionRequestSchema>;
export type PredictionRecordResponse = z.infer<typeof predictionRecordResponseSchema>;
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;
export type PredictionUpdateEvent = z.infer<typeof predictionUpdateEventSchema>;
export type PredictionResultEvent = z.infer<typeof predictionResultEventSchema>;
export type LeaderboardUpdateEvent = z.infer<typeof leaderboardUpdateEventSchema>;
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

export type ChatModerationStatus = z.infer<typeof chatModerationStatusSchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ChatMessageRequest = z.infer<typeof chatMessageRequestSchema>;
export type ChatMessageItem = z.infer<typeof chatMessageItemSchema>;
export type ChatHistoryResponse = z.infer<typeof chatHistoryResponseSchema>;
export type ChatMessageEvent = z.infer<typeof chatMessageEventSchema>;
export type ModerationCategory = z.infer<typeof moderationCategorySchema>;
export type ModerationDecision = z.infer<typeof moderationDecisionSchema>;
export type CommentaryEvent = z.infer<typeof commentaryEventSchema>;
export type CommentaryItem = z.infer<typeof commentaryItemSchema>;
export type CommentarySource = z.infer<typeof commentarySourceSchema>;
export type CommentaryProviderState = z.infer<typeof commentaryProviderStateSchema>;
export type ProviderHealthStatus = z.infer<typeof providerHealthStatusSchema>;
export type CommentaryStatusSummary = z.infer<typeof commentaryStatusSummarySchema>;
export type CommentaryStatusEvent = z.infer<typeof commentaryStatusEventSchema>;
export type AskMatchRequest = z.infer<typeof askMatchRequestSchema>;
export type AskMatchResponse = z.infer<typeof askMatchResponseSchema>;
export type SummaryHighlight = z.infer<typeof summaryHighlightSchema>;
export type InningsSummary = z.infer<typeof inningsSummarySchema>;
export type PushSubscribeRequest = z.infer<typeof pushSubscribeRequestSchema>;
export type PushUnsubscribeRequest = z.infer<typeof pushUnsubscribeRequestSchema>;
export type PushStatusResponse = z.infer<typeof pushStatusResponseSchema>;

export type WsEventType = z.infer<typeof wsEventTypeSchema>;
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

export interface WsEventEnvelope<TPayload = unknown> {
  version: typeof WS_PROTOCOL_VERSION;
  eventId: string;
  type: WsEventType;
  matchId?: string | undefined;
  sequence?: number | undefined;
  timestamp: string;
  payload: TPayload;
}

export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
