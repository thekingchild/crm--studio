import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { BOOTSTRAP_KEY } from './useWorkspace.js';

export function memberCapacity({ members, memberLimit }: WorkspaceBootstrapPayload) {
  const team = members.filter(m => m.role.key !== 'owner');
  const active = team.filter(m => m.status === 'active').length;
  const invited = team.filter(m => m.status === 'invited').length;
  const used = active + invited;
  const limit = memberLimit ?? null;
  return { active, invited, used, limit, full: limit !== null && used >= limit };
}

export function MemberLimit({ capacity, owner }: { capacity: ReturnType<typeof memberCapacity>; owner: boolean }) {
  const { active, invited, used, limit, full } = capacity;
  const [value, setValue] = useState(String(limit ?? ''));
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();
  const qc = useQueryClient();

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/v1/members/limit', { method: 'PUT', body: JSON.stringify({ limit: value === '' ? null : Number(value) }) });
      toast(value === '' ? 'Team member limit removed' : 'Team member limit saved');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the team member limit');
    } finally {
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      setSaving(false);
    }
  }

  return (
    <section className="panel col" aria-label="Team capacity" style={{ padding: 16, gap: 12, marginBottom: 14 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' }}>
        <div className="col" style={{ gap: 5 }}>
          <strong>Team members · {limit === null ? 'Unlimited' : used + ' of ' + limit + ' places used'}</strong>
          <span className="muted">
            {active} active · {invited} invited · Owner excluded
          </span>
        </div>
        {owner && (
          <form className="col" style={{ gap: 5 }} onSubmit={save}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <label className="row" style={{ gap: 8 }}>
                Member limit
                <input
                  className="input"
                  style={{ width: 120 }}
                  type="number"
                  step="1"
                  min={used}
                  max={Number.MAX_SAFE_INTEGER}
                  placeholder="Unlimited"
                  value={value}
                  onChange={e => setValue(e.target.value)}
                  disabled={saving}
                />
              </label>
              <button type="submit" className="btn btn-secondary" disabled={saving || value === String(limit ?? '')}>
                {saving ? 'Saving…' : 'Save limit'}
              </button>
            </div>
            <span className="hint">Invitations reserve a place. Leave blank for unlimited members.</span>
          </form>
        )}
      </div>
      {full && (
        <div className="alert warn" role="status">
          Team member limit reached. {owner ? 'Raise the limit or suspend a member' : 'Suspend a member or ask the owner to raise the limit'} to add or restore
          someone.
        </div>
      )}
    </section>
  );
}
