import type { PrismaClient } from '@prisma/client';
import type { ChatHistoryResponse, ChatMessageItem } from '@krikbuzz/shared';

export interface CreateApprovedChatInput {
  readonly matchId: string;
  readonly userId: string;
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

export class PrismaChatRepository implements ChatRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createApprovedMessage(input: CreateApprovedChatInput): Promise<ChatMessageItem> {
    const row = await this.prisma.chatMessage.create({
      data: {
        matchId: input.matchId,
        userId: input.userId,
        text: input.text,
      },
      select: {
        id: true,
        matchId: true,
        userId: true,
        text: true,
        createdAt: true,
        user: {
          select: {
            name: true,
          },
        },
      },
    });

    return {
      id: row.id,
      matchId: row.matchId,
      userId: row.userId,
      displayName: row.user.name,
      text: row.text,
      createdAt: row.createdAt.toISOString(),
    };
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
      messages: chronological.map((row) => ({
        id: row.id,
        matchId: row.matchId,
        userId: row.userId,
        displayName: row.user.name,
        text: row.text,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: hasMore && oldest ? encodeChatCursor(oldest.createdAt, oldest.id) : null,
      hasMore,
    };
  }
}
