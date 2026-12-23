import {
  CricketProviderError,
  type CricketDataProvider,
  type CricketProviderCapabilities,
  type ProviderCommentaryEntry,
  type ProviderDelivery,
  type ProviderMatchSummary,
  type ProviderPlayerProfile,
  type ProviderPlayerStatLine,
  type ProviderPlayingXIPlayer,
  type ProviderScorecardPayload,
  type ProviderSeriesDetails,
  type ProviderStandingRow,
} from './cricket-provider.types.js';

/**
 * Honest unconfigured provider used when `CRICKET_API_KEY` is missing or a placeholder.
 * NEVER returns fabricated, demo, or fallback matches/scores.
 */
export class UnconfiguredCricketProvider implements CricketDataProvider {
  public readonly name = 'unconfigured';

  getCapabilities(): CricketProviderCapabilities {
    return {
      configured: false,
      provider: 'sportmonks',
      supportsBallByBall: false,
      supportsCommentary: false,
      supportsPlayingXI: false,
      supportsStandings: false,
      message:
        'Live cricket data provider is not configured. Set CRICKET_PROVIDER=sportmonks and a valid CRICKET_API_KEY in your server .env to enable real live matches.',
    };
  }

  private throwNotConfigured(): never {
    throw new CricketProviderError(
      503,
      'PROVIDER_NOT_CONFIGURED',
      'Live cricket data provider is not configured. Configure CRICKET_API_KEY on the API server.',
      false,
    );
  }

  async getLiveMatches(): Promise<ProviderMatchSummary[]> {
    return [];
  }

  async getUpcomingMatches(): Promise<ProviderMatchSummary[]> {
    return [];
  }

  async getRecentMatches(): Promise<ProviderMatchSummary[]> {
    return [];
  }

  async getMatchDetails(): Promise<ProviderMatchSummary> {
    this.throwNotConfigured();
  }

  async getScorecard(_providerMatchId: string): Promise<ProviderScorecardPayload> {
    this.throwNotConfigured();
  }

  async getBallByBall(): Promise<ProviderDelivery[]> {
    this.throwNotConfigured();
  }

  async getCommentary(): Promise<ProviderCommentaryEntry[]> {
    this.throwNotConfigured();
  }

  async getPlayingXI(): Promise<ProviderPlayingXIPlayer[]> {
    this.throwNotConfigured();
  }

  async getPlayerProfile(): Promise<ProviderPlayerProfile> {
    this.throwNotConfigured();
  }

  async getPlayerStats(): Promise<ProviderPlayerStatLine[]> {
    this.throwNotConfigured();
  }

  async getSeriesDetails(): Promise<ProviderSeriesDetails> {
    this.throwNotConfigured();
  }

  async getSeriesStandings(): Promise<ProviderStandingRow[]> {
    this.throwNotConfigured();
  }
}
