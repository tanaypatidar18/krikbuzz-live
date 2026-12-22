import type { BallExtraType, MatchStatus, WicketType } from './simulator.types.js';

export const DEMO_MATCH_SLUG = 'demo';
export const DEMO_MATCH_NAME = 'Coastal T20 Cup · Match 14 (Mumbai Mariners vs Bengaluru Strikers)';
export const DEMO_HOME_TEAM = 'Mumbai Mariners';
export const DEMO_AWAY_TEAM = 'Bengaluru Strikers';
export const DEMO_OVERS_PER_INNINGS = 20;
export const DEMO_MAX_WICKETS = 10;

export const TEAM_SQUADS: Readonly<Record<string, readonly string[]>> = {
  'Mumbai Mariners': [
    'Rohan Deshmukh',
    'Aarav Kulkarni',
    'Devansh Gill',
    'Kabir Nair',
    'Reyansh Joshi',
    'Vivaan Sharma',
    'Ishaan Kapoor',
    'Harshvardhan Rao',
    'Raghav Menon',
    'Aditya Verma',
    'Yashwant Patil',
  ],
  'Bengaluru Strikers': [
    'Pranav Hegde',
    'Karthik Subramanian',
    'Vikram Shetty',
    'Nikhil Verma',
    'Siddharth Rao',
    'Pranav Mehta',
    'Surya Krishnan',
    'Dhruv Bansal',
    'Tanishq Iyer',
    'Arjun Desai',
    'Manav Malhotra',
  ],
};

// Bowling attacks (last 5 players of each playing XI).
export function getBowlingAttack(teamName: string): readonly string[] {
  const squad = getTeamSquad(teamName);
  return squad.slice(6);
}

export function getTeamSquad(teamName: string): readonly string[] {
  return (
    TEAM_SQUADS[teamName] ?? [
      `${teamName} Batter 1`,
      `${teamName} Batter 2`,
      `${teamName} Batter 3`,
      `${teamName} Batter 4`,
      `${teamName} Batter 5`,
      `${teamName} Batter 6`,
      `${teamName} Bowler 1`,
      `${teamName} Bowler 2`,
      `${teamName} Bowler 3`,
      `${teamName} Bowler 4`,
      `${teamName} Bowler 5`,
    ]
  );
}

export const DEFAULT_LOCK_TTL_MS = 15_000;

export const BOWLER_CREDITED_WICKETS: ReadonlySet<WicketType> = new Set<WicketType>([
  'bowled',
  'caught',
  'lbw',
  'stumped',
  'hit_wicket',
]);

export const TERMINAL_MATCH_STATUSES: ReadonlySet<MatchStatus> = new Set<MatchStatus>([
  'completed',
  'abandoned',
]);

export const EXTRAS_NOT_FACED: ReadonlySet<BallExtraType> = new Set<BallExtraType>(['wide']);

export const EXTRAS_CHARGED_TO_BOWLER: ReadonlySet<BallExtraType> = new Set<BallExtraType>([
  'none',
  'wide',
  'no_ball',
]);
