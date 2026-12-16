import { useQueryClient } from '@tanstack/react-query';
import { Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { demoAccounts, demoAccountSchema, type AuthSessionPayload, type DemoAccount, type DemoSetup } from '@crm-studio/shared';
import { confirmEditorExit } from '../../components/EditorDraft.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from './AuthContext.js';

export function DemoAccountPicker({
  scenario,
  account,
  disabled,
  onSelect,
  compact = false,
}: {
  scenario: DemoSetup['scenario'];
  account: DemoAccount;
  disabled: boolean;
  onSelect: (value: DemoAccount) => void;
  compact?: boolean;
}) {
  const profiles = demoAccounts(scenario);
  return (
    <label className={compact ? 'demo-picker' : 'field'}>
      <span className="label">{compact ? 'Switch account' : 'Demo account'}</span>
      <select className="input" value={account} disabled={disabled} onChange={event => onSelect(demoAccountSchema.parse(event.target.value))}>
        {demoAccountSchema.options.map(key => (
          <option key={key} value={key}>
            {profiles[key].title} · {profiles[key].name}
          </option>
        ))}
      </select>
    </label>
  );
}

function ResetCountdown({ resetsAt }: { resetsAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const remaining = Math.max(0, Math.ceil((Date.parse(resetsAt) - now) / 1000));
  const digits = [Math.floor(remaining / 3600), Math.floor(remaining / 60) % 60, remaining % 60].map(n => String(n).padStart(2, '0')).join(':');
  return (
    <div className={'demo-clock' + (remaining <= 60 ? ' urgent' : '')}>
      <span role="status">{!remaining ? 'Resetting…' : remaining <= 60 ? 'Changes clear in' : 'Resets in'}</span>
      <span role="timer" aria-label="Time until demo reset" title={'Resets at ' + new Date(resetsAt).toLocaleTimeString()}>
        <Timer size={17} aria-hidden="true" />
        {digits}
      </span>
    </div>
  );
}

export function DemoBanner() {
  const { session, setSession, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  if (!session?.demoVisitor) return null;
  const { account, scenario, resetsAt } = session.demoVisitor;
  const workspaceId = session.workspace.id;
  async function switchAccount(next: DemoAccount) {
    if (busy || next === account || !confirmEditorExit()) return;
    setBusy(true);
    try {
      const updated = await apiFetch<AuthSessionPayload>('/api/v1/auth/demo/switch', { method: 'POST', body: JSON.stringify({ account: next, workspaceId }) });
      queryClient.clear();
      window.history.replaceState({}, '', '/');
      setSession(updated);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Unable to switch demo accounts.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="demo-banner" aria-label="Demo mode">
      <div className="demo-notice">
        <strong>Demo mode</strong>
        <span>Fictional data only. Edits clear on reset.</span>
      </div>
      <ResetCountdown resetsAt={resetsAt} />
      <DemoAccountPicker compact scenario={scenario} account={account} disabled={busy} onSelect={next => void switchAccount(next)} />
      <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => void logout()}>
        Exit demo
      </button>
    </aside>
  );
}
