import type { TaskPushStatus } from '@crm-studio/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';
import { disconnectPush } from '../../lib/device.js';

const path = '/api/v1/auth/task-push';

async function readStatus() {
  const status = await apiFetch<TaskPushStatus>(path);
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  let active = false;
  if (subscription && status.endpointHash && Notification.permission === 'granted') {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(subscription.endpoint));
    active = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('') === status.endpointHash;
  }
  return { ...status, active, registration };
}

export function TaskPush() {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const supported = import.meta.env.PROD && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const query = useQuery({ queryKey: ['task-push'], queryFn: readStatus, enabled: supported, gcTime: 0, staleTime: 0 });
  const status = query.data;
  const denied = supported && Notification.permission === 'denied';

  async function change(enable: boolean) {
    if (!status) return;
    setBusy(true);
    setFailed(false);
    try {
      if (!enable) {
        await apiFetch(path, { method: 'DELETE' });
        await disconnectPush();
      } else if (status.registration && status.publicKey) {
        if ((await Notification.requestPermission()) !== 'granted') return;
        await disconnectPush();
        const subscription = await status.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: status.publicKey });
        try {
          await apiFetch(path, { method: 'PUT', body: JSON.stringify({ sessionId: status.sessionId, endpoint: subscription.endpoint }) });
        } catch (error) {
          await subscription.unsubscribe();
          throw error;
        }
      }
    } catch {
      setFailed(true);
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }

  const unavailable = 'Install the app or use a browser that supports push notifications.';
  const problem = !supported
    ? unavailable
    : !status
      ? null
      : !status.allowed
        ? 'Task access is required.'
        : !status.publicKey
          ? 'Push notifications are disabled on this server.'
          : !status.registration?.active
            ? unavailable
            : denied
              ? 'Allow notifications in your browser settings.'
              : null;
  const error = failed || query.isError;
  return (
    <section className="panel col" style={{ gap: 10, padding: 14, maxWidth: 580, marginBottom: 16, alignItems: 'start' }} aria-labelledby="task-alerts">
      <strong id="task-alerts">{t('Task alerts on this device')}</strong>
      <div role="status">
        {t(
          error
            ? 'Unable to update alerts. Check your connection and try again.'
            : (problem ??
                (!status || busy
                  ? 'Checking alerts…'
                  : status.active
                    ? 'Alerts are on for this session.'
                    : 'Get a private alert when someone creates a task for you. Signing out turns alerts off.')),
        )}
      </div>
      {query.isError && (
        <button className="btn btn-secondary" type="button" onClick={() => void query.refetch()}>
          {t('Retry')}
        </button>
      )}
      {status && !problem && !status.active && (
        <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} disabled={busy} onClick={() => void change(true)}>
          {t('Turn on alerts')}
        </button>
      )}
      {status?.binding && (
        <button type="button" className="btn btn-secondary" style={{ minHeight: 44 }} disabled={busy} onClick={() => void change(false)}>
          {t('Turn off alerts')}
        </button>
      )}
    </section>
  );
}
