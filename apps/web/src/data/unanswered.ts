import { useCallback, useSyncExternalStore } from 'react';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { isTemporary } from './errors';
import { LIVE_ROOT } from './view';

/** True while something on screen could not be refreshed, so that it may be out of date. */
export function useUnansweredRefresh(): boolean {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback(
    (notify: () => void) => cache.subscribe(notifyManager.batchCalls(notify)),
    [cache],
  );
  return useSyncExternalStore(subscribe, () =>
    cache
      .findAll({ queryKey: [LIVE_ROOT], type: 'active' })
      .some(({ state }) => state.data !== undefined && isTemporary(state.error)),
  );
}
