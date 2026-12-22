import type { BallBroadcastEvent } from '@krikbuzz/shared';

export type ReplayClientMode = 'buffering' | 'live' | 'overflow';

/**
 * Race-safe per-client replay & deduplication state machine.
 *
 * 1. Client starts in `buffering` mode.
 * 2. Live events arriving during DB replay are queued in a bounded buffer.
 * 3. `completeReplay(highWaterSeq, historical)` emits historical events in ascending
 *    `seq` order, then drains buffered events strictly greater than `highWaterSeq`,
 *    deduplicating every event by `seq` before switching to `live` mode.
 */
export class ClientReplayBuffer {
  private mode: ReplayClientMode = 'buffering';
  private lastSentSeq: number;
  private readonly buffer: BallBroadcastEvent[] = [];

  constructor(
    initialSinceSeq: number,
    private readonly maxBufferSize = 500,
    private readonly sendFn: (event: BallBroadcastEvent) => void,
  ) {
    this.lastSentSeq = Math.max(0, initialSinceSeq);
  }

  get currentMode(): ReplayClientMode {
    return this.mode;
  }

  get currentLastSentSeq(): number {
    return this.lastSentSeq;
  }

  handleIncomingLiveEvent(event: BallBroadcastEvent): boolean {
    if (this.mode === 'overflow') {
      return false;
    }

    if (this.mode === 'buffering') {
      if (this.buffer.length >= this.maxBufferSize) {
        this.mode = 'overflow';
        this.buffer.length = 0;
        return false;
      }
      this.buffer.push(event);
      return true;
    }

    return this.emitIfNew(event);
  }

  completeReplay(highWaterSeq: number, historical: readonly BallBroadcastEvent[]): boolean {
    if (this.mode === 'overflow') {
      return false;
    }

    // 1. Emit historical DB deliveries strictly ascending.
    const sortedHistory = [...historical].sort((a, b) => a.seq - b.seq);
    for (const event of sortedHistory) {
      this.emitIfNew(event);
    }

    // 2. Drain buffered live events arriving during replay where seq > highWaterSeq.
    const sortedBuffered = [...this.buffer].sort((a, b) => a.seq - b.seq);
    this.buffer.length = 0;

    for (const event of sortedBuffered) {
      if (event.seq > highWaterSeq) {
        this.emitIfNew(event);
      }
    }

    this.mode = 'live';
    return true;
  }

  private emitIfNew(event: BallBroadcastEvent): boolean {
    if (event.seq <= this.lastSentSeq) {
      return false;
    }
    this.lastSentSeq = event.seq;
    this.sendFn(event);
    return true;
  }
}
