import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '@krikbuzz/shared';
import type { JwtConfig } from '../auth/jwt.js';
import { verifyAuthToken } from '../auth/jwt.js';
import { AppError } from './error-handler.js';

export interface AuthenticatedPrincipal {
  readonly id: string;
  readonly email: string;
  readonly role: UserRole;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedPrincipal | undefined;
    }
  }
}

function extractToken(req: Request, cookieName: string): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer.length > 0) {
      return bearer;
    }
  }

  const cookies = req.cookies as Record<string, unknown> | undefined;
  const cookieToken = cookies?.[cookieName];
  if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }

  return null;
}

export function createAuthenticateUser(jwtConfig: JwtConfig, cookieName: string) {
  return function authenticateUser(req: Request, _res: Response, next: NextFunction): void {
    const token = extractToken(req, cookieName);
    if (!token) {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication token is required.'));
      return;
    }

    try {
      const claims = verifyAuthToken(token, jwtConfig);
      req.user = {
        id: claims.sub,
        email: claims.email,
        role: claims.role,
      };
      next();
    } catch {
      next(new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid or expired.'));
    }
  };
}

/**
 * Optional authentication middleware for routes supporting both authenticated users
 * and anonymous guests.
 * - Valid Bearer or session cookie -> sets `req.user`.
 * - Missing token -> leaves `req.user` undefined and continues as guest.
 * - Invalid/expired explicit Bearer token -> rejects with 401 INVALID_TOKEN.
 * - Invalid/expired session cookie (no Bearer) -> ignores stale cookie and continues as guest.
 */
export function createOptionalAuthenticateUser(jwtConfig: JwtConfig, cookieName: string) {
  return function optionalAuthenticateUser(req: Request, _res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization;
    const hasExplicitBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ');
    const token = extractToken(req, cookieName);
    if (!token) {
      next();
      return;
    }

    try {
      const claims = verifyAuthToken(token, jwtConfig);
      req.user = {
        id: claims.sub,
        email: claims.email,
        role: claims.role,
      };
      next();
    } catch {
      if (hasExplicitBearer) {
        next(new AppError(401, 'INVALID_TOKEN', 'Authentication token is invalid or expired.'));
        return;
      }
      next();
    }
  };
}

export function requireRole(...allowedRoles: readonly UserRole[]) {
  return function roleGuard(req: Request, _res: Response, next: NextFunction): void {
    if (!req.user) {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
      return;
    }

    next();
  };
}
