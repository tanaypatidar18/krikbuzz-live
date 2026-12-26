import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';

export const GUEST_PREDICTION_COOKIE_NAME = 'krikbuzz_pred_guest';
const GUEST_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const MIN_GUEST_TOKEN_LENGTH = 32;

export function hashGuestPredictionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Derives a stable, anonymous display label (e.g. `Guest-4821`) from the hashed token
 * without exposing the token or hash.
 */
export function deriveGuestDisplayName(guestTokenHash: string): string {
  const numeric = Number.parseInt(guestTokenHash.slice(0, 8), 16);
  const code = 1000 + (Number.isFinite(numeric) ? numeric % 9000 : 0);
  return `Guest-${code}`;
}

/**
 * Derives a non-reversible opaque leaderboard participant ID for a guest so the raw
 * token and stored SHA-256 hash are never exposed in HTTP or WebSocket responses.
 */
export function deriveGuestLeaderboardId(guestTokenHash: string): string {
  const digest = createHash('sha256')
    .update(`leaderboard:${guestTokenHash}`)
    .digest('hex')
    .slice(0, 16);
  return `guest-${digest}`;
}

export function readGuestPredictionTokenHash(req: Request): string | null {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[GUEST_PREDICTION_COOKIE_NAME];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < MIN_GUEST_TOKEN_LENGTH || trimmed.length > 128) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  return hashGuestPredictionToken(trimmed);
}

export function issueGuestPredictionCookie(res: Response): string {
  const rawToken = randomBytes(32).toString('base64url');
  res.cookie(GUEST_PREDICTION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    maxAge: GUEST_COOKIE_MAX_AGE_MS,
    path: '/',
  });
  return hashGuestPredictionToken(rawToken);
}

export function clearGuestPredictionCookie(res: Response): void {
  res.clearCookie(GUEST_PREDICTION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    path: '/',
  });
}
