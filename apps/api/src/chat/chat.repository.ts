import type { PrismaClient } from '@prisma/client';
import type { ChatHistoryResponse, ChatMessageItem } from '@krikbuzz/shared';
import { deriveGuestDisplayName, deriveGuestLeaderboardId } from '../predictions/guest-identity.js';

export interface CreateApprovedChatInput {
  readonly matchId: string;
  readonly userId?: string | undefined;
  readonly guestTokenHash?: string | undefined;
  readonly guestDisplayName?: string | undefined;
  readonly text: string;
}

export interface ChatCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export interface ChatRepository {
  createApprovedMessage(input: CreateApprovedChatInput): Promise<ChatMessageItem>;
  getChatHistory(params: {
    readonly matchId: string;
    readonly limit: number;
    readonly cursor?: ChatCursor | undefined;
  }): Promise<ChatHistoryResponse>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeChatCursor(createdAt: Date, id: string): string {
  return `${createdAt.toISOString()}|${id}`;
}

export function decodeChatCursor(raw: string): ChatCursor | null {
  const parts = raw.split('|');
  if (parts.length !== 2) return null;
  const iso = parts[0] ?? '';
  const id = parts[1] ?? '';
  if (!UUID_PATTERN.test(id)) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return { createdAt: date, id };
}

function mapChatRow(row: {
  id: string;
  matchId: string;
  userId: string | null;
  guestTokenHash: string | null;
  guestDisplayName: string | null;
  text: string;
  createdAt: Date;
  user: { name: string } | null;
}): ChatMessageItem {
  if (row.userId) {
    return {
      id: row.id,
      matchId: row.matchId,
      userId: row.userId,
      displayName: row.user?.name ?? 'Fan',
      text: row.text,
      createdAt: row.createdAt.toISOString(),
    };
  }
  const hash = row.guestTokenHash ?? '';
  return {
    id: row.id,
    matchId: row.matchId,
    userId: deriveGuestLeaderboardId(hash),
    displayName: row.guestDisplayName ?? deriveGuestDisplayName(hash),
    text: row.text,
    createdAt: row.createdAt.toISOString(),
  };
}

export class PrismaChatRepository implements ChatRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createApprovedMessage(input: CreateApprovedChatInput): Promise<ChatMessageItem> {
    const row = await this.prisma.chatMessage.create({
      data: input.userId
        ? {
            matchId: input.matchId,
            userId: input.userId,
            guestTokenHash: null,
            guestDisplayName: null,
            text: input.text,
          }
        : {
            matchId: input.matchId,
            userId: null,
            guestTokenHash: input.guestTokenHash ?? null,
            guestDisplayName:
              input.guestDisplayName ??
              (input.guestTokenHash ? deriveGuestDisplayName(input.guestTokenHash) : null),
            text: input.text,
          },
      select: {
        id: true,
        matchId: true,
        userId: true,
        guestTokenHash: true,
        guestDisplayName: true,
        text: true,
        createdAt: true,
        user: {
          select: {
            name: true,
          },
        },
      },
    });

    return mapChatRow(row);
  }

  async getChatHistory(params: {
    readonly matchId: string;
    readonly limit: number;
    readonly cursor?: ChatCursor | undefined;
  }): Promise<ChatHistoryResponse> {
    const whereClause = params.cursor
      ? {
          matchId: params.matchId,
          OR: [
            { createdAt: { lt: params.cursor.createdAt } },
            {
              createdAt: params.cursor.createdAt,
              id: { lt: params.cursor.id },
            },
          ],
        }
      : { matchId: params.matchId };

    // Fetch newest-first with limit+1 to detect older pages, then reverse into chronological order.
    const rows = await this.prisma.chatMessage.findMany({
      where: whereClause,
      select: {
        id: true,
        matchId: true,
        userId: true,
        guestTokenHash: true,
        guestDisplayName: true,
        text: true,
        createdAt: true,
        user: {
          select: {
            name: true,
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: params.limit + 1,
    });

    const hasMore = rows.length > params.limit;
    const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
    const chronological = [...pageRows].reverse();
    const oldest = chronological[0];

    return {
      matchId: params.matchId,
      messages: chronological.map(mapChatRow),
      nextCursor: hasMore && oldest ? encodeChatCursor(oldest.createdAt, oldest.id) : null,
      hasMore,
    };
  }
}
