import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  fetchMe,
  hasMemberSpace,
  hasMinistryAccess,
  isOrgDelegate,
  login as loginRequest,
  register as registerRequest,
  type MeResponse,
  type RegisterRequest,
  type UserDTO,
} from '../services/authApi';
import { getAuthToken, setAuthToken, setSessionExpiredHandler } from '../services/apiClient';
import { applyUserLanguage } from '../i18n';
import { subscribeOffers } from '../utils/offers';

interface AuthState {
  ready: boolean;
  token: string | null;
  user: UserDTO | null;
  me: MeResponse | null;
}

interface AuthContextValue extends AuthState {
  isAuthenticated: boolean;
  /**
   * True when the user may access the Web Espace ministère (dirigeant+ or superAdmin), or administers a
   * city or a team (JP 29/12) — a delegate without leader role only reaches Organisation (AppShell).
   */
  canAccessWeb: boolean;
  /** Feature A — espace membre minimal « Mes objectifs » (MEMBRE Goals rattaché à une assemblée). */
  canAccessMemberSpace: boolean;
  login: (payload: { identifier: string; password: string }) => Promise<MeResponse>;
  /** Feature B — inscription libre : crée le compte puis ouvre la session (parcours `/join`). */
  register: (payload: RegisterRequest) => Promise<MeResponse>;
  /** Établit la session à partir d'un token déjà obtenu (ex. acceptation d'invitation). */
  establishSession: (token: string) => Promise<MeResponse>;
  /** Recharge le /me (ex. après approbation d'une demande de rattachement — Feature B). */
  refreshMe: () => Promise<MeResponse>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [state, setState] = useState<AuthState>({
    ready: false,
    token: null,
    user: null,
    me: null,
  });

  // Session expirée (401 sur un appel authentifié) : on purge et on renvoie vers /login
  // par une navigation SPA. L'ancien `window.location.assign` rechargeait toute l'appli et
  // détruisait l'écran en cours ; le cache React Query est purgé ici, explicitement, puisque
  // ce n'est plus le rechargement qui s'en charge.
  useEffect(() => {
    setSessionExpiredHandler((from) => {
      queryClient.clear();
      setState({ ready: true, token: null, user: null, me: null });
      // Lot D4 (plan Documents du 18/10, RG-DOC-02) : un lien de document `/d/{slug}` reçu par un
      // visiteur dont le jeton a expiré (401 du /me au démarrage) reste sur le lecteur public — la
      // session est purgée, mais on ne l'éjecte pas vers /login (jamais de lien « cassé »).
      if (from.startsWith('/d/')) return;
      // Lot ABO4 (23/10) : même règle pour la page PUBLIQUE des offres (/abonnements) — le visiteur
      // y reste, déconnecté ; les pages authentifiées (/abonnements/…) renvoient, elles, à /login.
      if (from === '/abonnements' || from.startsWith('/abonnements?')) return;
      // O10 (JP 27/10, plan 05) : /offres, page publique qui remplace /abonnements — même règle.
      if (from === '/offres' || from.startsWith('/offres?')) return;
      const next = from && !from.startsWith('/login') ? `?next=${encodeURIComponent(from)}` : '';
      navigate(`/login${next}`, { replace: true });
    });
    return () => setSessionExpiredHandler(null);
  }, [navigate, queryClient]);

  useEffect(() => {
    (async () => {
      const token = getAuthToken();
      if (token) {
        try {
          const me = await fetchMe();
          applyUserLanguage(me.language);
          setState({ ready: true, token, user: null, me });
          return;
        } catch {
          setAuthToken(null);
        }
      }
      setState({ ready: true, token: null, user: null, me: null });
    })();
  }, []);

  // JP 29/12 (contrat 29_12_2026/02 §3.6) : l'interrupteur des offres a basculé → les refus gardés en cache
  // n'ont plus la même lecture, on relit tout.
  useEffect(() => subscribeOffers(() => void queryClient.invalidateQueries()), [queryClient]);

  const establishSession = useCallback(async (token: string) => {
    // Cache vierge pour le nouvel utilisateur : pas de fuite des données du compte précédent
    // (listes scopées par périmètre — un chef de zone ne doit pas voir le cache d'un coordinateur).
    queryClient.clear();
    setAuthToken(token);
    const me = await fetchMe();
    applyUserLanguage(me.language);
    setState({ ready: true, token, user: null, me });
    return me;
  }, [queryClient]);

  const login = useCallback(async (payload: { identifier: string; password: string }) => {
    const res = await loginRequest(payload);
    return establishSession(res.token);
  }, [establishSession]);

  const register = useCallback(async (payload: RegisterRequest) => {
    const res = await registerRequest(payload);
    return establishSession(res.token);
  }, [establishSession]);

  const refreshMe = useCallback(async () => {
    const me = await fetchMe();
    applyUserLanguage(me.language);
    setState((s) => ({ ...s, me }));
    return me;
  }, []);

  const logout = useCallback(async () => {
    setAuthToken(null);
    setState({ ready: true, token: null, user: null, me: null });
    queryClient.clear(); // purge des données scopées de l'utilisateur précédent
  }, [queryClient]);

  const value: AuthContextValue = {
    ...state,
    isAuthenticated: !!state.token,
    canAccessWeb: hasMinistryAccess(state.me) || isOrgDelegate(state.me),
    canAccessMemberSpace: hasMemberSpace(state.me),
    login,
    register,
    establishSession,
    refreshMe,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
