import { config as loadDotenv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const currentDir = dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: resolve(currentDir, '../.env') });

const prisma = new PrismaClient();

const DEMO_MATCH_ID = '00000000-0000-4000-8000-000000000014';

async function seedDemoMatch(): Promise<void> {
  await prisma.match.upsert({
    where: { id: DEMO_MATCH_ID },
    update: {},
    create: {
      id: DEMO_MATCH_ID,
      name: 'Coastal T20 Cup · Match 14 (Mumbai Mariners vs Bengaluru Strikers)',
      status: 'scheduled',
      currentInnings: 1,
      currentCycle: 0,
      innings: {
        create: [
          { inningsNumber: 1, battingTeam: 'Bengaluru Strikers', status: 'not_started' },
          { inningsNumber: 2, battingTeam: 'Mumbai Mariners', status: 'not_started' },
        ],
      },
    },
  });

  console.info('[seed] Ensured demo match record exists (idempotent).');
}

/**
 * Controlled server-side admin bootstrap.
 * Admin accounts are NEVER created via public signup.
 * Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in your private `.env` (never commit them).
 */
async function seedAdminUser(): Promise<void> {
  const emailRaw = process.env.SEED_ADMIN_EMAIL?.trim();
  const password = process.env.SEED_ADMIN_PASSWORD;
  const name = process.env.SEED_ADMIN_NAME?.trim() || 'Krikbuzz Admin';

  if (!emailRaw || !password) {
    console.info(
      '[seed] Skipping admin bootstrap (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set).',
    );
    return;
  }

  if (password.length < 12) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 12 characters long.');
  }

  const email = emailRaw.toLowerCase();
  const rounds = Number.parseInt(process.env.BCRYPT_SALT_ROUNDS ?? '12', 10);
  const safeRounds = Number.isFinite(rounds) && rounds >= 10 && rounds <= 14 ? rounds : 12;
  const passwordHash = await bcrypt.hash(password, safeRounds);

  await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      name,
      email,
      passwordHash,
      role: 'admin',
    },
  });

  console.info('[seed] Ensured bootstrap admin account exists (password not logged).');
}

async function main(): Promise<void> {
  await seedDemoMatch();
  await seedAdminUser();
}

main()
  .catch((error: unknown) => {
    console.error('[seed] Failed:', error instanceof Error ? error.message : 'Unknown error');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
