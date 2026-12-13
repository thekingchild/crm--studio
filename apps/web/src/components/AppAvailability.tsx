import { createContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../features/auth/AuthContext.js';
import type { AuthSessionPayload } from '@crm-studio/shared';
import { ApiClientError, apiFetch } from '../lib/api.js';
import { sessionChannel } from '../lib/device.js';
import './availability.css';

export const OfflineEditor = createContext<HTMLElement | null>(null);

export function AppAvailability({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [locked, setLocked] = useState(!navigator.onLine);
  const [changed, setChanged] = useState(false);
  const french = session?.user.prefs?.locale === 'fr-FR';

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let registration: ServiceWorkerRegistration | undefined;
    let stopped = false;
    const check = () => {
      if (registration?.waiting && registration.active) setWaiting(registration.waiting);
    };
    const found = () => registration?.installing?.addEventListener('statechange', check);
    const update = () => {
      if (document.visibilityState === 'visible') void registration?.update().catch(() => {});
    };
    void navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then(reg => {
        if (stopped) return;
        registration = reg;
        check();
        found();
        reg.addEventListener('updatefound', found);
        document.addEventListener('visibilitychange', update);
      })
      .catch(() => {
        /* Online use stays available when installation is blocked. */
      });
    return () => {
      stopped = true;
      registration?.removeEventListener('updatefound', found);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    const offline = () => setLocked(true);
    const invalidate = () => {
      setChanged(true);
      setLocked(true);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) invalidate();
    };
    const onSession = (event: MessageEvent) => {
      if (event.data === (location.pathname.startsWith('/portal') ? 'portal' : 'staff')) invalidate();
    };
    window.addEventListener('offline', offline);
    window.addEventListener('pageshow', restore);
    sessionChannel?.addEventListener('message', onSession);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('pageshow', restore);
      sessionChannel?.removeEventListener('message', onSession);
    };
  }, []);

  useEffect(() => {
    if (!locked || changed || !session || location.pathname.startsWith('/portal')) return;
    // Keep unsaved edits in memory through brief disconnects only for the same staff identity.
    let stopped = false;
    const reconnect = async () => {
      try {
        const current = await apiFetch<AuthSessionPayload>('/api/v1/auth/me');
        if (stopped || !navigator.onLine) return;
        if (JSON.stringify(current) === JSON.stringify(session)) setLocked(false);
        else setChanged(true);
      } catch (error) {
        if (!stopped && error instanceof ApiClientError && (error.status === 401 || error.status === 403)) setChanged(true);
        /* Keep the workspace covered until access can be verified. */
      }
    };
    if (navigator.onLine) void reconnect();
    window.addEventListener('online', reconnect);
    return () => {
      stopped = true;
      window.removeEventListener('online', reconnect);
    };
  }, [session, locked, changed]);

  if (locked)
    return (
      <>
        <OfflineEditor.Provider value={target}>{!changed && children}</OfflineEditor.Provider>
        {createPortal(
          <main id="connection-lock">
            <h1>{changed ? (french ? 'Session modifiée' : 'Session changed') : french ? 'CRM Studio est hors ligne' : 'CRM Studio is offline'}</h1>
            <p>{french ? 'Reconnectez-vous pour ouvrir votre espace de travail.' : 'Reconnect to open your workspace.'}</p>
            {!changed && <div ref={setTarget} />}
            <button className="btn btn-primary" onClick={() => location.reload()}>
              {french ? 'Recharger' : 'Reload'}
            </button>
          </main>,
          document.body,
        )}
      </>
    );

  const online = <OfflineEditor.Provider value={null}>{children}</OfflineEditor.Provider>;
  if (!waiting) return <>{online}</>;
  function activate() {
    if (!waiting || waiting.state === 'activated' || waiting.state === 'redundant') return location.reload();
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    waiting.postMessage('activate-update');
  }
  return (
    <>
      {online}
      <aside className="app-update panel" role="status">
        <strong>{french ? 'Mise à jour disponible' : 'Update available'}</strong>
        <span>{french ? 'Enregistrez votre travail avant de recharger.' : 'Save your work before reloading.'}</span>
        <div className="row">
          <button className="btn btn-primary" onClick={activate}>
            {french ? 'Mettre à jour' : 'Update now'}
          </button>
          <button className="btn btn-secondary" onClick={() => setWaiting(null)}>
            {french ? 'Plus tard' : 'Later'}
          </button>
        </div>
      </aside>
    </>
  );
}
