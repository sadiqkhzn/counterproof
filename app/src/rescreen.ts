import type { ScreenResult, ScreenerClient } from '../../packages/engine/src/screener.ts';
import { listsKey, type WatchlistStore } from '../../packages/engine/src/watchlist.ts';

export type ListsStatus = { lists: ScreenResult['lists']; unavailable: string[] };

export type RescreenOutcome = { ran: boolean; reason: string; changed: number };

// One pass: if the screener has all four lists, re-screen every entry still labelled against older versions.
// Passes are idempotent, so a missed or failed one is simply caught up by the next.
export async function rescreenPass(
  store: Pick<WatchlistStore, 'rescreen'>,
  screener: Pick<ScreenerClient, 'screen'>,
  fetchLists: () => Promise<ListsStatus | null>,
  now = new Date(),
): Promise<RescreenOutcome> {
  const status = await fetchLists().catch(() => null);
  if (!status) return { ran: false, reason: 'screener unreachable', changed: 0 };
  if (status.unavailable.length > 0) return { ran: false, reason: `waiting for lists: ${status.unavailable.join(', ')}`, changed: 0 };
  const changed = await store.rescreen(screener, listsKey(status.lists), now);
  return { ran: true, reason: 'lists complete', changed: changed.length };
}
