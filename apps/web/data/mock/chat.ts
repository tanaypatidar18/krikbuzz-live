import type { MockChatEntry } from './types';

export const DEMO_ONLINE_USERS_COUNT = 284;

export const DEMO_CHAT_MESSAGES: readonly MockChatEntry[] = [
  {
    id: 'msg-1',
    authorName: 'Ananya Rao',
    authorInitials: 'AR',
    authorRole: 'fan',
    content: 'Deshmukh reading Rao so early tonight! That sweep into the gap was pure class.',
    timestampLabel: '16:40',
    moderationStatus: 'approved',
  },
  {
    id: 'msg-2',
    authorName: 'Rishi Kapoor',
    authorInitials: 'RK',
    authorRole: 'fan',
    content: '35 off 21 is right on a knife edge. Next over decides the whole chase.',
    timestampLabel: '16:41',
    moderationStatus: 'approved',
  },
  {
    id: 'msg-3',
    authorName: 'Match Ops',
    authorInitials: 'MO',
    authorRole: 'admin',
    content: 'Reminder: keep chat respectful. AI moderation preview runs automatically in Phase 7.',
    timestampLabel: '16:41',
    moderationStatus: 'approved',
  },
  {
    id: 'msg-4',
    authorName: 'Karan Mehta',
    authorInitials: 'KM',
    authorRole: 'fan',
    content: 'Locked 11+ for Over 18 — Mariners look fearless against pace right now.',
    timestampLabel: '16:42',
    moderationStatus: 'approved',
  },
  {
    id: 'msg-5',
    authorName: 'Guest Fan',
    authorInitials: 'GF',
    authorRole: 'fan',
    content: 'Sample message held to illustrate AI moderation review feedback.',
    timestampLabel: '16:42',
    moderationStatus: 'flagged',
    moderationNote: 'Demo moderation state: queued for safety review.',
  },
] as const;
