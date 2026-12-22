import { Prisma, type PrismaClient } from '@prisma/client';
import type { UserRole } from '@krikbuzz/shared';

export interface StoredUserRecord {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateUserInput {
  readonly name: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
}

export interface UserRepository {
  findByEmail(email: string): Promise<StoredUserRecord | null>;
  findById(id: string): Promise<StoredUserRecord | null>;
  create(input: CreateUserInput): Promise<StoredUserRecord>;
}

export class UniqueConstraintError extends Error {
  constructor(message = 'Unique constraint violation.') {
    super(message);
    this.name = 'UniqueConstraintError';
  }
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByEmail(email: string): Promise<StoredUserRecord | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findById(id: string): Promise<StoredUserRecord | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async create(input: CreateUserInput): Promise<StoredUserRecord> {
    try {
      return await this.prisma.user.create({
        data: {
          name: input.name,
          email: input.email,
          passwordHash: input.passwordHash,
          role: input.role,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new UniqueConstraintError('An account with this email already exists.');
      }
      throw error;
    }
  }
}
