import type {
  ChatHistoryResponse,
  ChatMessageEvent,
  ChatMessageItem,
  ModerationDecision,
} from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { deriveGuestDisplayName, deriveGuestLeaderboardId } from '../predictions/guest-identity.js';
import type { RealtimeEventBus } from '../realtime/realtime.bus.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';
import {
  ModerationUnavailableError,
  type ChatModerationProvider,
  type ModerationSource,
} from './chat.moderation.js';
import type { ChatRateLimiter } from './chat.rate-limiter.js';
import { decodeChatCursor, type ChatRepository } from './chat.repository.js';

export interface SendMessageResult {
  readonly message: ChatMessageItem;
  readonly moderation: {
    readonly category: ModerationDecision['category'];
    readonly source: ModerationSource;
  };
  readonly participantType: 'user' | 'guest';
  readonly participantId: string;
  readonly displayName: string | null;
}

export class ChatService {
  constructor(
    private readonly chatRepo: ChatRepository,
    private readonly simulatorRepo: SimulatorRepository,
    private readonly rateLimiter: ChatRateLimiter,
    private readonly moderationProvider: ChatModerationProvider,
    private readonly eventBus?: RealtimeEventBus,
  ) {}

  async sendMessage(params: {
    readonly matchIdOrSlug: string;
    readonly userId?: string | undefined;
    readonly guestTokenHash?: string | undefined;
    readonly text: string;
  }): Promise<SendMessageResult> {
    if (!params.userId && !params.guestTokenHash) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Valid participant identity is required.');
    }

    const match = await this.simulatorRepo.findMatchByIdOrSlug(params.matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${params.matchIdOrSlug}' was not found.`);
    }

    const isGuest = !params.userId && Boolean(params.guestTokenHash);
    const guestId = params.guestTokenHash ? deriveGuestLeaderboardId(params.guestTokenHash) : '';
    const guestDisplayName = params.guestTokenHash
      ? deriveGuestDisplayName(params.guestTokenHash)
      : null;
    const rateLimitKey = isGuest ? guestId : (params.userId ?? '');

    // 1. Enforce distributed per-participant rate limit (5 messages / 10s) BEFORE calling Gemini.
    let limitResult;
    try {
      limitResult = await this.rateLimiter.consume(rateLimitKey, match.id);
    } catch {
      console.warn('[chat-rate-limiter] Unavailable; failing closed for chat submission.');
      throw new AppError(
        503,
        'RATE_LIMITER_UNAVAILABLE',
        'Chat rate limiting service is temporarily unavailable. Please try again shortly.',
      );
    }

    if (!limitResult.allowed) {
      const retrySeconds = Math.max(1, Math.ceil(limitResult.retryAfterMs / 1000));
      throw new AppError(
        429,
        'RATE_LIMIT_EXCEEDED',
        `Rate limit exceeded. Maximum 5 messages per 10 seconds. Try again in ${retrySeconds}s.`,
        { details: { retryAfterSeconds: retrySeconds } },
      );
    }

    // 2. Server-side layered moderation (Gemini primary -> local fallback on temporary outage;
    // fails closed with HTTP 503 if both layers are unavailable).
    let decision: ModerationDecision;
    let moderationSource: ModerationSource =
      this.moderationProvider.name === 'gemini'
        ? 'gemini'
        : this.moderationProvider.name === 'local_fallback'
          ? 'local_fallback'
          : 'other';
    try {
      if (this.moderationProvider.moderateWithSource) {
        const result = await this.moderationProvider.moderateWithSource(params.text);
        decision = result.decision;
        moderationSource = result.source;
        if (result.source === 'local_fallback' && result.fallbackReason) {
          console.warn(
            JSON.stringify({
              event: 'chat_moderation_fallback',
              matchId: match.id,
              provenance: result.provenance,
              outcome: decision.decision === 'approve' ? 'approved' : 'rejected',
              category: decision.category,
              latencyMs: result.latencyMs,
            }),
          );
        } else {
          console.info(
            JSON.stringify({
              event: 'chat_moderation_result',
              matchId: match.id,
              source: moderationSource,
              provenance: result.provenance,
              outcome: decision.decision === 'approve' ? 'approved' : 'rejected',
              latencyMs: result.latencyMs,
            }),
          );
        }
      } else {
        decision = await this.moderationProvider.moderate(params.text);
      }
    } catch (error) {
      const reason =
        error instanceof ModerationUnavailableError ? error.message : 'Moderation error.';
      // Log operationally without persisting rejected/sensitive message bodies, keys, or tokens.
      console.warn(
        JSON.stringify({
          event: 'chat_moderation_fail_closed',
          matchId: match.id,
          provider: this.moderationProvider.name,
          provenance: 'unavailable',
          reason,
        }),
      );
      throw new AppError(
        503,
        'MODERATION_UNAVAILABLE',
        'Moderation service is temporarily unavailable. Your message was not posted.',
      );
    }

    if (decision.decision !== 'approve') {
      throw new AppError(422, 'MESSAGE_REJECTED', decision.reason, {
        details: { category: decision.category, source: moderationSource },
      });
    }

    // 3. Persist APPROVED message only.
    const message = await this.chatRepo.createApprovedMessage(
      params.userId
        ? {
            matchId: match.id,
            userId: params.userId,
            text: params.text,
          }
        : {
            matchId: match.id,
            guestTokenHash: params.guestTokenHash,
            guestDisplayName: guestDisplayName ?? undefined,
            text: params.text,
          },
    );

    // 4. Broadcast APPROVED message strictly AFTER database persistence.
    if (this.eventBus?.publishEvent) {
      const event: ChatMessageEvent = {
        type: 'chat_message',
        id: message.id,
        matchId: message.matchId,
        userId: message.userId,
        displayName: message.displayName,
        text: message.text,
        createdAt: message.createdAt,
      };
      void this.eventBus.publishEvent(match.id, event).catch(() => {
        console.warn(
          `[chat-broadcast] Failed to publish chat message event for match=${match.id}.`,
        );
      });
    }

    return {
      message,
      moderation: {
        category: decision.category,
        source: moderationSource,
      },
      participantType: isGuest ? 'guest' : 'user',
      participantId: isGuest ? guestId : (params.userId ?? ''),
      displayName: isGuest ? guestDisplayName : message.displayName,
    };
  }

  async getHistory(params: {
    readonly matchIdOrSlug: string;
    readonly limit: number;
    readonly cursor?: string | undefined;
  }): Promise<ChatHistoryResponse> {
    const match = await this.simulatorRepo.findMatchByIdOrSlug(params.matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${params.matchIdOrSlug}' was not found.`);
    }

    let decodedCursor;
    if (params.cursor) {
      decodedCursor = decodeChatCursor(params.cursor);
      if (!decodedCursor) {
        throw new AppError(422, 'INVALID_CURSOR', 'Invalid chat pagination cursor.');
      }
    }

    return this.chatRepo.getChatHistory({
      matchId: match.id,
      limit: params.limit,
      cursor: decodedCursor,
    });
  }
}
