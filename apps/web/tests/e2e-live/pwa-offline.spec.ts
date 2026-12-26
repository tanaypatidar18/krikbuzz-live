import { expect, test, type Page } from '@playwright/test';

async function installWsSpy(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __wsEntries: { url: string; readyState: number; events: string[] }[];
    };
    w.__wsEntries = [];
    const OrigWS = window.WebSocket;
    const WrappedWS = function (this: WebSocket, url: string | URL, protocols?: string | string[]) {
      const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
      const entry = { url: String(url), readyState: ws.readyState, events: [] as string[] };
      w.__wsEntries.push(entry);
      const sync = () => {
        entry.readyState = ws.readyState;
      };
      ws.addEventListener('open', () => {
        sync();
        entry.events.push('open');
      });
      ws.addEventListener('close', (e) => {
        sync();
        entry.events.push(`close:${e.code}`);
      });
      ws.addEventListener('error', () => {
        sync();
        entry.events.push('error');
      });
      Object.defineProperty(entry, 'readyState', { get: () => ws.readyState, enumerable: true });
      return ws;
    } as unknown as typeof WebSocket;
    WrappedWS.prototype = OrigWS.prototype;
    Object.assign(WrappedWS, {
      CONNECTING: OrigWS.CONNECTING,
      OPEN: OrigWS.OPEN,
      CLOSING: OrigWS.CLOSING,
      CLOSED: OrigWS.CLOSED,
    });
    window.WebSocket = WrappedWS;
  });
}

async function readLiveSeq(page: Page): Promise<number> {
  const txt = (await page.textContent('body')) ?? '';
  const m = txt.match(/Innings \d+\s*seq #(\d+)/i);
  return m ? Number(m[1]) : 0;
}

test.describe('PWA Offline-to-Online Recovery (Live Backend)', () => {
  test('Scenarios A, B, C, D & E: offline refresh, delayed auto-recovery, online refresh, SW cache hygiene, and 3 recovery cycles', async ({
    page,
    context,
  }) => {
    await installWsSpy(page);

    // Scenario A: Online -> Offline -> Refresh shows cached scorecard & OFFLINE (CACHED)
    await page.goto('/match/demo', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);

    // Ensure SW controls the page
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
    if (!controlled) {
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(1500);
    }

    const initialSeq = await readLiveSeq(page);
    expect(initialSeq).toBeGreaterThan(0);

    await context.setOffline(true);
    await page.waitForTimeout(800);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/OFFLINE \(CACHED\)/i).first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Enable Alerts|Alerts Unavailable/i).first()).toBeVisible();

    // Scenario B: Restore internet WITH a 5s API delay -> auto-recovers WITHOUT manual refresh!
    let blockApi = true;
    await page.route('**/api/**', async (route) => {
      if (blockApi) {
        await route.abort('internetdisconnected');
        return;
      }
      await route.continue();
    });
    await context.setOffline(false);
    await page.waitForTimeout(5000);
    blockApi = false;

    // Wait for automatic recovery probe to clear OFFLINE (CACHED) and reconnect live WS
    await expect(page.getByText(/OFFLINE \(CACHED\)/i)).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(() => readLiveSeq(page), { timeout: 15_000, intervals: [500] })
      .toBeGreaterThan(initialSeq);

    const seqAfterAuto = await readLiveSeq(page);
    await expect
      .poll(() => readLiveSeq(page), { timeout: 8_000, intervals: [500] })
      .toBeGreaterThan(seqAfterAuto);

    await expect(page.getByRole('button', { name: /Enable Alerts|Enabled/i })).toBeVisible({
      timeout: 10_000,
    });

    await page.unroute('**/api/**');

    // Scenario C: Offline cached -> Online -> Refresh recovers cleanly with fresh WS readyState=1
    await context.setOffline(true);
    await page.waitForTimeout(600);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/OFFLINE \(CACHED\)/i).first()).toBeVisible({ timeout: 5000 });

    await context.setOffline(false);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByText(/OFFLINE \(CACHED\)/i)).toHaveCount(0, { timeout: 10_000 });

    const wsStates = await page.evaluate(() => {
      const w = window as unknown as { __wsEntries: { readyState: number }[] };
      return w.__wsEntries.filter((e) => e.readyState === WebSocket.OPEN).length;
    });
    // Exactly 2 open sockets: 1 for ball stream + 1 for realtime events (no duplicates)
    expect(wsStates).toBe(2);

    const seqAfterRefresh = await readLiveSeq(page);
    await expect
      .poll(() => readLiveSeq(page), { timeout: 8_000, intervals: [500] })
      .toBeGreaterThan(seqAfterRefresh);

    // Scenario D: Service Worker Cache Storage hygiene (no /api/ or /ws cached)
    const cacheAudit = await page.evaluate(async () => {
      const keys = await caches.keys();
      const urls: string[] = [];
      for (const k of keys) {
        const c = await caches.open(k);
        const reqs = await c.keys();
        urls.push(...reqs.map((r) => r.url));
      }
      return {
        keys,
        hasMatchDemo: urls.some((u) => new URL(u).pathname === '/match/demo'),
        anyApi: urls.some((u) => u.includes('/api/')),
        anyWs: urls.some((u) => u.includes('/ws')),
      };
    });
    expect(cacheAudit.hasMatchDemo).toBe(true);
    expect(cacheAudit.anyApi).toBe(false);
    expect(cacheAudit.anyWs).toBe(false);

    // Scenario E: 3 repeated offline -> online recovery cycles with zero stuck state or duplicate sockets
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const beforeSeq = await readLiveSeq(page);
      await context.setOffline(true);
      await expect(page.getByText(/OFFLINE \(CACHED\)/i).first()).toBeVisible({ timeout: 5000 });
      await context.setOffline(false);
      await expect(page.getByText(/OFFLINE \(CACHED\)/i)).toHaveCount(0, { timeout: 12_000 });
      await expect
        .poll(() => readLiveSeq(page), { timeout: 10_000, intervals: [500] })
        .toBeGreaterThan(beforeSeq);

      const openCount = await page.evaluate(() => {
        const w = window as unknown as { __wsEntries: { readyState: number }[] };
        return w.__wsEntries.filter((e) => e.readyState === WebSocket.OPEN).length;
      });
      expect(openCount).toBe(2);
    }
  });
});
