import { Router, type CookieOptions, type Response } from 'express';
import { loginRequestSchema, signupRequestSchema, type AuthResponse } from '@krikbuzz/shared';
import type { ApiEnv } from '../config/env.js';
import { createAuthRateLimiter } from '../middleware/rate-limit.js';
import type { AuthService } from './auth.service.js';

function getSessionCookieOptions(env: ApiEnv): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: 24 * 60 * 60 * 1000,
  };
}

export function createAuthRouter(authService: AuthService, env: ApiEnv): Router {
  const router = Router();
  const cookieOptions = getSessionCookieOptions(env);

  const signupLimiter = createAuthRateLimiter({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    max: env.AUTH_RATE_LIMIT_MAX_SIGNUP,
    message: 'Too many signup attempts. Please try again later.',
  });

  const loginLimiter = createAuthRateLimiter({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    max: env.AUTH_RATE_LIMIT_MAX_LOGIN,
    message: 'Too many login attempts. Please try again later.',
  });

  router.post('/signup', signupLimiter, async (req, res: Response<AuthResponse>, next) => {
    try {
      const input = signupRequestSchema.parse(req.body);
      const result = await authService.signup(input);
      res.cookie(env.AUTH_COOKIE_NAME, result.token, cookieOptions);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', loginLimiter, async (req, res: Response<AuthResponse>, next) => {
    try {
      const input = loginRequestSchema.parse(req.body);
      const result = await authService.login(input);
      res.cookie(env.AUTH_COOKIE_NAME, result.token, cookieOptions);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(env.AUTH_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/',
    });
    res.status(200).json({ status: 'ok' });
  });

  return router;
}
