import { describe, expect, it } from 'vitest';
import { getPublicEnv } from '../lib/env.js';

describe('web foundation env loader', () => {
  it('provides valid default public URLs', () => {
    const env = getPublicEnv();
    expect(env.NEXT_PUBLIC_API_BASE_URL).toMatch(/^https?:\/\//);
    expect(env.NEXT_PUBLIC_WS_URL).toMatch(/^wss?:\/\//);
  });
});
