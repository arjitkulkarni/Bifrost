import { useSyncExternalStore } from 'react';

/**
 * Whether this browser has a session with the API, told from the one cookie that scripts can read.
 * The page asks the server nothing, so the session may have run out: the workspace finds that out.
 * The name is CSRF_COOKIE in lib/api.ts, repeated here because importing it brings the whole client.
 */
const hasSession = () => /(?:^|; )bf_csrf=/.test(document.cookie);

/** Somebody who signs in or out in another tab comes back to a page that knows it. */
function subscribe(listener: () => void) {
  window.addEventListener('focus', listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    window.removeEventListener('focus', listener);
    document.removeEventListener('visibilitychange', listener);
  };
}

export const useHasSession = () => useSyncExternalStore(subscribe, hasSession);
