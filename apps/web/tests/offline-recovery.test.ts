import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  calculateReconnectDelayMs,
  checkApiHealth,
  resolveNextSequenceFromScoreboard,
} from '@/lib/api/matches';

describe('PWA Offline-to-Online Recovery Helpers', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('bounds exponential reconnect backoff between 1s and 10s', () => {
    for (let i = 0; i < 20; i += 1) {
      const d0 = calculateReconnectDelayMs(0);
      const d1 = calculateReconnectDelayMs(1);
      const d2 = calculateReconnectDelayMs(2);
      const d10 = calculateReconnectDelayMs(10);
      expect(d0).toBeGreaterThanOrEqual(1000);
      expect(d0).toBeLessThanOrEqual(1150);
      expect(d1).toBeGreaterThanOrEqual(2000);
      expect(d1).toBeLessThanOrEqual(2300);
      expect(d2).toBeGreaterThanOrEqual(4000);
      expect(d2).toBeLessThanOrEqual(4600);
      expect(d10).toBeLessThanOrEqual(10_000);
    }
  });

  it('resets local sequence tracking when server resets/loops match to a lower sequence', () => {
    // Normal forward progress
    expect(resolveNextSequenceFromScoreboard(10, 15)).toEqual({ nextSeq: 15, didReset: false });
    expect(resolveNextSequenceFromScoreboard(15, 15)).toEqual({ nextSeq: 15, didReset: false });

    // Demo simulator cycle rollover (cached seq 180 -> fresh cycle seq 12)
    expect(resolveNextSequenceFromScoreboard(180, 12)).toEqual({ nextSeq: 12, didReset: true });
    expect(resolveNextSequenceFromScoreboard(180, 0)).toEqual({ nextSeq: 0, didReset: true });
  });

  it('distinguishes healthy HTTP 200 from HTTP 503 and network errors in checkApiHealth', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;

    fetchMock.mockResolvedValueOnce(new Response('{"status":"ok"}', { status: 200 }));
    await expect(checkApiHealth()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/api\/health$/),
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );

    fetchMock.mockResolvedValueOnce(new Response('{"status":"degraded"}', { status: 503 }));
    await expect(checkApiHealth()).resolves.toBe(false);

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(checkApiHealth()).resolves.toBe(false);
  });

  it('guarantees Service Worker never caches /api/*, /ws, or websocket upgrades and uses network-first navigate', () => {
    const swPath = path.resolve(process.cwd(), 'public/sw.js');
    const source = readFileSync(swPath, 'utf8');
    expect(source).toContain("url.pathname.startsWith('/api/')");
    expect(source).toContain("url.pathname.startsWith('/ws')");
    expect(source).toContain("req.headers.get('upgrade')?.toLowerCase() === 'websocket'");
    expect(source).toContain("if (req.mode === 'navigate')");
    expect(source).toContain('fetch(req)');
    expect(source).toContain('caches.delete(k)');
  });
});
