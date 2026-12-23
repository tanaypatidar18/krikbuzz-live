import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApiMatchScoreboard } from '@/lib/api/matches';
import {
  clearScorecardSnapshot,
  loadScorecardSnapshot,
  saveScorecardSnapshot,
} from '@/lib/offline/scorecard-cache';
import {
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechErrorMessage,
  sanitizeSpeechText,
  type SpeechRecognitionLike,
} from '@/lib/voice/speech';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const SAMPLE_SCOREBOARD: ApiMatchScoreboard = {
  id: 'match-demo-uuid',
  slug: 'demo',
  name: 'Mumbai Mariners vs Bengaluru Strikers',
  homeTeam: 'Mumbai Mariners',
  awayTeam: 'Bengaluru Strikers',
  status: 'live',
  oversPerInnings: 20,
  maxWickets: 10,
  currentInnings: 1,
  lastSeq: 12,
  targetRuns: null,
  requiredRuns: null,
  ballsRemaining: null,
  requiredRunRate: null,
  resultSummary: null,
  currentScore: {
    battingTeam: 'Mumbai Mariners',
    runs: 22,
    wickets: 1,
    legalBalls: 12,
    overs: '2.0',
    runRate: 11,
    currentBatters: [],
    currentBowler: null,
  },
  innings: [],
  recentDeliveries: [],
};

describe('Phase 9 — PWA Manifest & Service Worker Security', () => {
  it('defines a valid standalone Stadium Dark manifest.json', () => {
    const raw = readFileSync(resolve(__dirname, '../public/manifest.json'), 'utf8');
    const manifest = JSON.parse(raw) as {
      name: string;
      short_name: string;
      start_url: string;
      display: string;
      background_color: string;
      theme_color: string;
      icons: { src: string; type: string }[];
    };

    expect(manifest.name).toContain('Krikbuzz Live');
    expect(manifest.short_name).toBe('Krikbuzz');
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.background_color).toBe('#0b1120');
    expect(manifest.theme_color).toBe('#0b1120');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(1);
    expect(manifest.icons[0]?.src).toBe('/icon.svg');
  });

  it('enforces strict non-caching rules for auth, tokens, POST, chat, and push routes in sw.js', () => {
    const sw = readFileSync(resolve(__dirname, '../public/sw.js'), 'utf8');

    expect(sw).toContain('CACHE_VERSION');
    expect(sw).toContain("if (req.method !== 'GET') return;");
    expect(sw).toContain("if (req.headers.has('Authorization')) return;");
    expect(sw).toContain('/api/auth/');
    expect(sw).toContain('/api/users/');
    expect(sw).toContain('/api/admin/');
    expect(sw).toContain('/api/push/');
    expect(sw).toContain('/chat');
    expect(sw).toContain('/predictions/me');
    expect(sw).toContain('/ask');
    expect(sw).toContain("addEventListener('push'");
    expect(sw).toContain("addEventListener('notificationclick'");
    expect(sw).toContain('caches.delete(k)');
  });
});

describe('Phase 9 — Offline Scorecard Cache', () => {
  it('saves, loads, and clears a versioned public scorecard snapshot', () => {
    const store = createMemoryStorage();
    expect(loadScorecardSnapshot('demo', store)).toBeNull();

    expect(saveScorecardSnapshot('demo', SAMPLE_SCOREBOARD, store)).toBe(true);
    const loaded = loadScorecardSnapshot('demo', store);
    expect(loaded).not.toBeNull();
    expect(loaded?.version).toBe(1);
    expect(loaded?.matchId).toBe('demo');
    expect(loaded?.scoreboard.currentScore?.runs).toBe(22);
    expect(typeof loaded?.syncedAt).toBe('string');

    clearScorecardSnapshot('demo', store);
    expect(loadScorecardSnapshot('demo', store)).toBeNull();
  });

  it('rejects stale schema versions, wrong match IDs, and corrupted JSON safely', () => {
    const store = createMemoryStorage();
    store.setItem('krikbuzz:scorecard:v1:demo', '{invalid-json');
    expect(loadScorecardSnapshot('demo', store)).toBeNull();

    store.setItem(
      'krikbuzz:scorecard:v1:demo',
      JSON.stringify({
        version: 999,
        matchId: 'demo',
        syncedAt: new Date().toISOString(),
        scoreboard: SAMPLE_SCOREBOARD,
      }),
    );
    expect(loadScorecardSnapshot('demo', store)).toBeNull();

    store.setItem(
      'krikbuzz:scorecard:v1:demo',
      JSON.stringify({
        version: 1,
        matchId: 'other-match',
        syncedAt: new Date().toISOString(),
        scoreboard: SAMPLE_SCOREBOARD,
      }),
    );
    expect(loadScorecardSnapshot('demo', store)).toBeNull();
  });

  it('never writes auth tokens or passwords into the scorecard cache entry', () => {
    const store = createMemoryStorage();
    saveScorecardSnapshot('demo', SAMPLE_SCOREBOARD, store);
    const raw = store.getItem('krikbuzz:scorecard:v1:demo') ?? '';
    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('token');
    expect(raw).not.toContain('JWT');
    expect(raw).not.toContain('email');
  });
});

describe('Phase 9 — Voice Ask Capabilities & Helpers', () => {
  it('detects standard and webkit SpeechRecognition constructors and SpeechSynthesis', () => {
    class MockRecognition implements SpeechRecognitionLike {
      lang = 'en-IN';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult = null;
      onerror = null;
      onend = null;
      start() {
        // Intentional no-op mock
      }
      stop() {
        // Intentional no-op mock
      }
      abort() {
        // Intentional no-op mock
      }
    }

    expect(isSpeechRecognitionSupported({})).toBe(false);
    expect(isSpeechRecognitionSupported({ SpeechRecognition: MockRecognition })).toBe(true);
    expect(isSpeechRecognitionSupported({ webkitSpeechRecognition: MockRecognition })).toBe(true);
    expect(getSpeechRecognitionConstructor({ webkitSpeechRecognition: MockRecognition })).toBe(
      MockRecognition,
    );

    expect(isSpeechSynthesisSupported({})).toBe(false);
    const MockUtterance = { name: 'MockUtterance' };
    expect(
      isSpeechSynthesisSupported({ speechSynthesis: {}, SpeechSynthesisUtterance: MockUtterance }),
    ).toBe(true);
  });

  it('sanitizes recognized speech text and enforces length limits', () => {
    expect(sanitizeSpeechText('  who  is\ttop\nscorer?  ')).toBe('who is top scorer?');
    expect(sanitizeSpeechText('hello\u0000world')).toBe('hello world');
    expect(sanitizeSpeechText('a'.repeat(400), 280)).toHaveLength(280);
  });

  it('maps Web Speech error codes to actionable user-friendly messages', () => {
    expect(mapSpeechErrorMessage('not-allowed')).toContain('denied');
    expect(mapSpeechErrorMessage('no-speech')).toContain('No speech');
    expect(mapSpeechErrorMessage('audio-capture')).toContain('No microphone');
    expect(mapSpeechErrorMessage('network')).toContain('network');
    expect(mapSpeechErrorMessage('aborted')).toContain('stopped');
    expect(mapSpeechErrorMessage('unknown-code')).toContain('type your question');
  });
});
