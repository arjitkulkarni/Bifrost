import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { LoginInput, MeDTO, RegisterInput } from '@bifrost/shared';
import {
  api,
  CSRF_COOKIE,
  isApiError,
  onSessionEvent,
  readCookie,
  setActiveOrganization,
  setCsrfToken,
} from '@/lib/api';
import { chooseSample } from './workspaceChoice';

/**
 * The signed-in account. The session itself lives in cookies that all tabs share, so what is held
 * here is the last answer of /auth/me. It goes stale when another tab signs out or switches the
 * organisation, or when an admin changes the role, and this provider notices each of those.
 *
 * /auth/me is only requested when the readable CSRF cookie exists. That cookie is set together
 * with the httpOnly session cookies, so without it there is no session to ask about, and
 * anonymous visitors never trigger a failing request.
 */

export type AuthStatus = 'loading' | 'anonymous' | 'authenticated';
/** signed_out: on purpose, here or in another tab. expired: the API no longer accepts it. */
export type SessionEnd = 'signed_out' | 'expired';

interface AuthState {
  status: AuthStatus;
  me: MeDTO | null;
  /** A session may exist, but the API could not be reached to confirm it. */
  unreachable: boolean;
  /** How the last session ended, until somebody was told. */
  ended: SessionEnd | null;
}

export interface AuthContextValue extends AuthState {
  login: (input: LoginInput) => Promise<MeDTO>;
  register: (input: RegisterInput) => Promise<MeDTO>;
  logout: () => Promise<void>;
  switchOrg: (organizationId: string) => Promise<MeDTO>;
  /** Ask the API again who is signed in. */
  refresh: () => Promise<void>;
  acknowledgeEnd: () => void;
}

const ANONYMOUS: AuthState = {
  status: 'anonymous',
  me: null,
  unreachable: false,
  ended: null,
};

/** Coming back to a tab asks again who is signed in when the last answer is older than this. */
const RECHECK_MS = 60_000;
/** A refused request does so too, but not for every one of a page's requests. */
const REFUSED_RECHECK_MS = 5_000;

const hasSessionCookie = () => readCookie(CSRF_COOKIE) !== null;

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() =>
    hasSessionCookie() ? { ...ANONYMOUS, status: 'loading' } : ANONYMOUS,
  );
  const current = useRef(state);
  useEffect(() => {
    current.current = state;
  }, [state]);
  /** Counts questions. An answer is dropped when something newer has been asked or decided since. */
  const turn = useRef(0);
  const answeredAt = useRef(0);

  const accept = useCallback((me: MeDTO) => {
    turn.current += 1;
    answeredAt.current = Date.now();
    setCsrfToken(me.csrfToken);
    setActiveOrganization(me.activeOrganizationId);
    setState({ status: 'authenticated', me, unreachable: false, ended: null });
    return me;
  }, []);

  const end = useCallback((ended: SessionEnd | null) => {
    turn.current += 1;
    setCsrfToken(null);
    setActiveOrganization(null);
    setState({ ...ANONYMOUS, ended });
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const wasSignedIn = current.current.status === 'authenticated';
      if (!hasSessionCookie()) return end(wasSignedIn ? 'signed_out' : null);
      const mine = ++turn.current;
      answeredAt.current = Date.now();
      try {
        const me = await api.get<MeDTO>('/auth/me', { signal, silentUnauthorized: true });
        if (mine === turn.current) accept(me);
      } catch (error) {
        if (signal?.aborted || mine !== turn.current) return;
        if (isApiError(error) && error.status === 401) end('expired');
        // Somebody who is signed in stays so while the API does not answer.
        else if (!wasSignedIn) setState({ ...ANONYMOUS, unreachable: true });
      }
    },
    [accept, end],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(
    () =>
      onSessionEvent((event) => {
        if (current.current.status !== 'authenticated') return;
        if (event === 'unauthorized') end('expired');
        else if (event === 'organization_changed') void load();
        else if (Date.now() - answeredAt.current > REFUSED_RECHECK_MS) void load();
      }),
    [end, load],
  );

  useEffect(() => {
    const onFocus = () => {
      const { status, me } = current.current;
      const signedIn = hasSessionCookie();
      if (status !== 'authenticated') {
        if (signedIn) void load();
        return;
      }
      // Every sign-in gets a new CSRF token, so another one means another account or session.
      const replaced = readCookie(CSRF_COOKIE) !== me?.csrfToken;
      if (!signedIn || replaced || Date.now() - answeredAt.current > RECHECK_MS) void load();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const value = useMemo<AuthContextValue>(() => {
    // Whoever signs in or picks an organisation wants to see it, not the sample.
    const enter = (me: MeDTO) => {
      chooseSample(false);
      return accept(me);
    };
    return {
      ...state,
      login: async (input) => enter(await api.post<MeDTO>('/auth/login', input)),
      register: async (input) => enter(await api.post<MeDTO>('/auth/register', input)),
      switchOrg: async (organizationId) =>
        enter(await api.post<MeDTO>('/auth/switch-org', { organizationId })),
      logout: async () => {
        await api.post('/auth/logout');
        end('signed_out');
      },
      refresh: () => load(),
      acknowledgeEnd: () => setState((s) => (s.ended ? { ...s, ended: null } : s)),
    };
  }, [state, accept, end, load]);

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider (see RootProviders.tsx)');
  return value;
}
