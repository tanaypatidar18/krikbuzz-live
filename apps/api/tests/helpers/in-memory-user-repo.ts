import { randomUUID } from 'node:crypto';
import type { UserRole } from '@krikbuzz/shared';
import {
  UniqueConstraintError,
  type CreateUserInput,
  type StoredUserRecord,
  type UserRepository,
} from '../../src/auth/repository.js';

/**
 * Isolated in-memory repository used for unit and API integration tests
 * when no PostgreSQL instance is attached. Enforces email uniqueness strictly.
 */
export class InMemoryUserRepository implements UserRepository {
  private readonly byId = new Map<string, StoredUserRecord>();
  private readonly idByEmail = new Map<string, string>();

  async findByEmail(email: string): Promise<StoredUserRecord | null> {
    const id = this.idByEmail.get(email);
    if (!id) return null;
    return this.byId.get(id) ?? null;
  }

  async findById(id: string): Promise<StoredUserRecord | null> {
    return this.byId.get(id) ?? null;
  }

  async create(input: CreateUserInput): Promise<StoredUserRecord> {
    if (this.idByEmail.has(input.email)) {
      throw new UniqueConstraintError('An account with this email already exists.');
    }

    const now = new Date();
    const record: StoredUserRecord = {
      id: randomUUID(),
      name: input.name,
      email: input.email,
      passwordHash: input.passwordHash,
      role: input.role,
      createdAt: now,
      updatedAt: now,
    };

    this.byId.set(record.id, record);
    this.idByEmail.set(record.email, record.id);
    return record;
  }

  async seedAdmin(input: {
    readonly name: string;
    readonly email: string;
    readonly passwordHash: string;
    readonly role?: UserRole;
  }): Promise<StoredUserRecord> {
    return this.create({
      name: input.name,
      email: input.email.trim().toLowerCase(),
      passwordHash: input.passwordHash,
      role: input.role ?? 'admin',
    });
  }
}
