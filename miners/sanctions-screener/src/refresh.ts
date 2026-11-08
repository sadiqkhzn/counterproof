import { ScreeningService } from './service.ts';
import type { ListStore } from './sources.ts';
import type { Regime } from './types.ts';

export type RefreshOutcome = { updated: boolean; failures: { regime: Regime; error: string }[] };
// How long the last rebuild spent reading the lists and building the index, in ms.
export type RebuildTimings = { load_ms: number; build_ms: number };

// Holds the live service and swaps in a rebuilt one after each refresh, so requests never see a half-built index.
export class ServiceHolder {
  current: ScreeningService | null = null;
  lastTimings: RebuildTimings | null = null;
  private readonly store: Pick<ListStore, 'loadAll'>;
  private inFlight: Promise<RefreshOutcome> | null = null;

  constructor(store: Pick<ListStore, 'loadAll'>) {
    this.store = store;
  }

  // True while any list is missing or only an old copy is loaded, so the caller should try again soon.
  get incomplete(): boolean {
    const service = this.current;
    return !service || service.missingRegimes.length > 0 || service.lists.some((l) => l.stale);
  }

  refresh(now: Date = new Date()): Promise<RefreshOutcome> {
    this.inFlight ??= this.rebuild(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async rebuild(now: Date): Promise<RefreshOutcome> {
    const started = performance.now();
    const { loaded, failures } = await this.store.loadAll(now);
    const loadedAt = performance.now();
    // Never replace a working service with one that checks fewer lists.
    const previous = this.current?.lists.length ?? 0;
    if (loaded.length === 0 || loaded.length < previous) return { updated: false, failures };
    this.current = new ScreeningService(
      loaded.flatMap((l) => l.entries),
      loaded.map((l) => l.status),
      now,
    );
    this.lastTimings = { load_ms: Math.round(loadedAt - started), build_ms: Math.round(performance.now() - loadedAt) };
    return { updated: true, failures };
  }
}
