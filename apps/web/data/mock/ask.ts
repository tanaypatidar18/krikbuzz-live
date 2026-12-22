import type { MockAskExchange } from './types';

export const SUGGESTED_MATCH_QUESTIONS: readonly string[] = [
  'Who is the top scorer?',
  'What is the current run rate?',
  'How many wickets have fallen?',
  'What happened in the previous over?',
] as const;

export const DEMO_ASK_ANSWERS: Readonly<Record<string, string>> = {
  'Who is the top scorer?':
    'Rohan Deshmukh (MM) leads the current innings with 64* off 39 balls (6 fours, 3 sixes, SR 164.10).',
  'What is the current run rate?':
    'Mumbai Mariners are scoring at 9.33 runs per over (154/4 in 16.3 overs), with a required rate of 10.00 to chase 189.',
  'How many wickets have fallen?':
    '4 wickets have fallen in the 2nd innings so far (MM 154/4). In the 1st innings, Bengaluru Strikers finished at 188/6.',
  'What happened in the previous over?':
    'In Over 16 (Pranav Mehta), the Mariners scored 9 runs and lost 1 wicket — Aarav Kulkarni was caught by Rao. Sequence: 4, 0, W, 1, 4, 0.',
};

export const DEMO_INITIAL_CONVERSATION: readonly MockAskExchange[] = [
  {
    id: 'ask-welcome',
    role: 'assistant',
    content:
      'Ask anything about Coastal T20 Cup · Match 14. During Phase 2, answers come from typed demo match data; Gemini API grounding connects in Phase 8.',
    timestampLabel: 'Demo context · 16.3 overs',
    contextTag: 'Demo Data',
    status: 'ok',
  },
] as const;
