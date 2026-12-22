import type { z } from 'zod';
import type {
  apiErrorResponseSchema,
  authResponseSchema,
  authUserSchema,
  ballBroadcastEventSchema,
  ballEventSchema,
  chatMessageSchema,
  chatModerationStatusSchema,
  extraTypeSchema,
  healthResponseSchema,
  inningsSchema,
  inningsStatusSchema,
  loginRequestSchema,
  matchFormatSchema,
  matchSchema,
  matchStatusSchema,
  predictionBucketSchema,
  predictionSchema,
  publicUserSchema,
  signupRequestSchema,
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
export type MatchStatus = z.infer<typeof matchStatusSchema>;
export type TeamSummary = z.infer<typeof teamSummarySchema>;
export type Match = z.infer<typeof matchSchema>;

export type InningsStatus = z.infer<typeof inningsStatusSchema>;
export type Innings = z.infer<typeof inningsSchema>;

export type ExtraType = z.infer<typeof extraTypeSchema>;
export type WicketType = z.infer<typeof wicketTypeSchema>;
export type BallEvent = z.infer<typeof ballEventSchema>;
export type BallBroadcastEvent = z.infer<typeof ballBroadcastEventSchema>;

export type PredictionBucket = z.infer<typeof predictionBucketSchema>;
export type Prediction = z.infer<typeof predictionSchema>;

export type ChatModerationStatus = z.infer<typeof chatModerationStatusSchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;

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
