import { Router, type RequestHandler, type Response } from 'express';
import type { UserProfileResponse } from '@krikbuzz/shared';
import type { AuthService } from '../auth/auth.service.js';
import { AppError } from '../middleware/error-handler.js';

export function createUserRouter(
  authService: AuthService,
  authenticateUser: RequestHandler,
): Router {
  const router = Router();

  router.get('/me', authenticateUser, async (req, res: Response<UserProfileResponse>, next) => {
    try {
      if (!req.user) {
        next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
        return;
      }
      const profile = await authService.getProfileById(req.user.id);
      res.status(200).json(profile);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
