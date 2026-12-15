import { useState } from 'react';
import type { DemoSettings as Settings } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from './AuthContext.js';

export const scenarios = { professional: 'Professional services', insurance: 'Insurance broker' };

export function ResetInterval({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span className="label">Reset after (minutes)</span>
      <input className="input" type="number" min={5} max={1440} step={1} required value={value} onChange={e => onChange(e.target.value)} />
      <span className="hint">Choose 5 to 1,440 minutes per visitor.</span>
    </label>
  );
}

export function DemoSettings({ settings }: { settings: Settings }) {
  const { session, setSession } = useAuth();
  const { toast } = useToast();
  const [minutes, setMinutes] = useState(String(settings.resetMinutes));
  const [busy, setBusy] = useState(false);
  async function update(enabled: boolean) {
    if (!session || busy) return;
    if (
      !window.confirm(
        enabled
          ? 'Restart all visitor sessions with this reset interval?'
          : 'End all visitor sessions and remove public demo access? This installation cannot re-enable demo mode.',
      )
    )
      return;
    setBusy(true);
    try {
      const result = await apiFetch<{ demo: Settings | null }>('/api/v1/auth/demo', {
        method: 'PUT',
        body: JSON.stringify({ enabled, revision: settings.revision, resetMinutes: enabled ? Number(minutes) : settings.resetMinutes }),
      });
      setSession({ ...session, workspace: { ...session.workspace, demo: result.demo ?? undefined } });
      toast(enabled ? 'Demo interval updated. Visitors can start a new session.' : 'Demo mode deactivated');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Unable to update demo mode');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="sblock col"
      style={{ gap: 12, maxWidth: 440 }}
      onSubmit={e => {
        e.preventDefault();
        void update(true);
      }}
    >
      <h2>Demo mode</h2>
      <p>
        <strong>{scenarios[settings.scenario]}</strong> is available on the sign-in page. Each visitor gets a private sample workspace. Your account and records
        stay separate.
      </p>
      <ResetInterval value={minutes} onChange={setMinutes} />
      <p className="hint">Changing the interval ends current demos. Deactivation permanently removes the demo option from this installation.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-primary" type="submit" disabled={busy || Number(minutes) === settings.resetMinutes}>
          Save interval
        </button>
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void update(false)}>
          Deactivate demo
        </button>
      </div>
    </form>
  );
}
