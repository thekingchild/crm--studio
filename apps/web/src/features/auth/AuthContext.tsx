import { purgeTaskCopies } from '../../lib/taskCopy.js';
import { disconnectPush, sessionChannel } from '../../lib/device.js';
import { useToast } from '../../components/ui.js';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { hasPermission, type AuthSessionPayload, type AuthWorkspaceSummary, type Permission } from '@crm-studio/shared';
import { ApiClientError, apiFetch } from '../../lib/api.js';

interface AuthStatusResponse {
  needsSetup: boolean;
  workspace: AuthWorkspaceSummary | null;
}

interface AuthContextValue {
  loading: boolean;
  apiOffline: boolean;
  needsSetup: boolean;
  publicWorkspace: AuthWorkspaceSummary | null;
  session: AuthSessionPayload | null;
  setSession: (session: AuthSessionPayload | null) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [apiOffline, setApiOffline] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [publicWorkspace, setPublicWorkspace] = useState<AuthWorkspaceSummary | null>(null);
  const [session, setSession] = useState<AuthSessionPayload | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const status = await apiFetch<AuthStatusResponse>('/api/v1/auth/status');
      setApiOffline(false);
      setNeedsSetup(status.needsSetup);
      setPublicWorkspace(status.workspace);

      if (status.needsSetup) {
        setSession(null);
        return;
      }

      try {
        const me = await apiFetch<AuthSessionPayload>('/api/v1/auth/me');
        setSession(me);
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          purgeTaskCopies(true);
          setSession(null);
        } else {
          throw err;
        }
      }
    } catch {
      setApiOffline(true);
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (session && !session.demoVisitor) setPublicWorkspace(session.workspace);
  }, [session]);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let checking = false;
    const check = async () => {
      if (checking || stopped) return;
      checking = true;
      try {
        const next = await apiFetch<AuthSessionPayload>('/api/v1/auth/me');
        if (stopped) return;
        if (
          next.workspace.id !== session.workspace.id ||
          next.user.id !== session.user.id ||
          next.user.role.id !== session.user.role.id ||
          next.signIn?.enrollmentRequired !== session.signIn?.enrollmentRequired
        )
          queryClient.clear();
        if (next.workspace.id !== session.workspace.id || next.user.id !== session.user.id) purgeTaskCopies(true);
        if (JSON.stringify(session) !== JSON.stringify(next)) setSession(next);
      } catch (e) {
        if (!stopped && e instanceof ApiClientError && e.status === 401) {
          purgeTaskCopies(true);
          setSession(null);
          queryClient.clear();
          if (session.demoVisitor) void refresh();
        }
      } finally {
        checking = false;
      }
    };
    const interval = window.setInterval(check, 60000);
    const reset = session.demoVisitor ? window.setTimeout(check, Math.max(1000, Date.parse(session.demoVisitor.resetsAt) - Date.now() + 250)) : undefined;
    const remaining = session.signIn ? Date.parse(session.signIn.deadline) - Date.now() : 0;
    const timer = remaining > 0 && remaining < 2147483000 ? window.setTimeout(check, remaining + 100) : undefined;
    window.addEventListener('focus', check);
    window.addEventListener('staff-access-changed', check);
    return () => {
      stopped = true;
      clearInterval(interval);
      clearTimeout(timer);
      clearTimeout(reset);
      window.removeEventListener('focus', check);
      window.removeEventListener('staff-access-changed', check);
    };
  }, [session, queryClient, refresh]);
  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      toast(
        session?.user.prefs?.locale === 'fr-FR'
          ? 'Déconnexion non confirmée. Vérifiez votre connexion et réessayez.'
          : 'Sign-out was not confirmed. Check your connection and try again.',
      );
      return;
    }
    purgeTaskCopies(true);
    sessionChannel?.postMessage('staff');
    void disconnectPush().catch(() => {});
    setSession(null);
    queryClient.clear();
  }, [queryClient, session, toast]);

  const can = useCallback(
    (permission: Permission) => {
      if (!session) return false;
      if (session.user.role.key === 'owner') return true;
      return hasPermission(session.user.role.permissions, permission);
    },
    [session],
  );

  return (
    <AuthContext.Provider
      value={{
        loading,
        apiOffline,
        needsSetup,
        publicWorkspace,
        session,
        setSession,
        refresh,
        logout,
        can,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
