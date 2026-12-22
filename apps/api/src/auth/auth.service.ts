import type {
  AuthResponse,
  AuthUser,
  LoginRequest,
  SignupRequest,
  UserProfileResponse,
} from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { signAuthToken, type JwtConfig } from './jwt.js';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password.js';
import { UniqueConstraintError, type StoredUserRecord, type UserRepository } from './repository.js';

export interface AuthServiceConfig {
  readonly jwt: JwtConfig;
  readonly saltRounds: number;
}

function toSafeAuthUser(user: StoredUserRecord): AuthUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function toUserProfile(user: StoredUserRecord): UserProfileResponse {
  return {
    ...toSafeAuthUser(user),
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly config: AuthServiceConfig,
  ) {}

  async signup(input: SignupRequest): Promise<AuthResponse> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }

    const passwordHash = await hashPassword(input.password, this.config.saltRounds);

    let created: StoredUserRecord;
    try {
      // Public signup ALWAYS assigns the lowest-privilege role (`fan`).
      created = await this.users.create({
        name: input.name.trim(),
        email,
        passwordHash,
        role: 'fan',
      });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
      }
      throw error;
    }

    const user = toSafeAuthUser(created);
    const token = signAuthToken(user, this.config.jwt);
    return { token, user };
  }

  async login(input: LoginRequest): Promise<AuthResponse> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.users.findByEmail(email);

    if (!existing) {
      await verifyDummyPassword(input.password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const valid = await verifyPassword(input.password, existing.passwordHash);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const user = toSafeAuthUser(existing);
    const token = signAuthToken(user, this.config.jwt);
    return { token, user };
  }

  async getProfileById(userId: string): Promise<UserProfileResponse> {
    const user = await this.users.findById(userId);
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User profile was not found.');
    }
    return toUserProfile(user);
  }
}
