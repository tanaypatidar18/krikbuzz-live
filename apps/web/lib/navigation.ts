export interface NavItem {
  readonly label: string;
  readonly href: string;
  readonly matchPrefix?: string;
}

export const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { label: 'Home', href: '/' },
  { label: 'Live Match', href: '/match/demo', matchPrefix: '/match' },
  { label: 'Predictions', href: '/predictions' },
  { label: 'Leaderboard', href: '/leaderboard' },
  { label: 'Fan Zone', href: '/fan-zone' },
  { label: 'Ask the Match', href: '/ask' },
] as const;

export const AUTH_NAV_ITEMS = {
  login: { label: 'Log in', href: '/login' },
  signup: { label: 'Sign up', href: '/signup' },
} as const;
