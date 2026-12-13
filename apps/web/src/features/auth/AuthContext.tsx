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

  const queryClient = useQueryClient();
  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } finally {
      setSession(null);
      queryClient.clear();
    }
  }, [queryClient]);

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
