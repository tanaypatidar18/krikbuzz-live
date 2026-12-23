import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FORBIDDEN_FAKE_PATTERNS = [
  /Mumbai Mariners/i,
  /Bengaluru Strikers/i,
  /154\/4/,
  /DEMO_MATCH_DATA/,
  /data\/mock\/match/,
  /Coastal T20/i,
  /Pranav Hegde/i,
  /Ishaan Kapoor/i,
];

const REAL_SURFACE_FILES = [
  '../app/page.tsx',
  '../app/match/[id]/page.tsx',
  '../components/landing/live-matches-hub.tsx',
  '../components/match/real-match-centre-view.tsx',
  '../components/layout/site-header.tsx',
  '../components/layout/site-footer.tsx',
  '../lib/api/live.ts',
];

describe('Strict Fake Data Removal Guard — Real Match Surfaces', () => {
  for (const relPath of REAL_SURFACE_FILES) {
    it(`contains zero hardcoded/demo cricket fixtures in ${relPath}`, () => {
      const content = readFileSync(resolve(__dirname, relPath), 'utf8');
      for (const pattern of FORBIDDEN_FAKE_PATTERNS) {
        expect(content, `${relPath} matched forbidden fake pattern ${pattern}`).not.toMatch(
          pattern,
        );
      }
    });
  }
});
