import bcrypt from 'bcryptjs';

// Precomputed valid bcrypt hash used to equalize login response time when an
// email does not exist, reducing timing-based account enumeration risk.
const DUMMY_BCRYPT_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8uU1g8t0z0V1uY4j4x4M8q5G1p1H6W';

export async function hashPassword(password: string, saltRounds = 12): Promise<string> {
  const safeRounds = Math.min(Math.max(saltRounds, 4), 14);
  return bcrypt.hash(password, safeRounds);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
}
