import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  customerPolicyFields,
  dealPolicyFields,
  recordScopes,
  type AccessField,
  type RecordDirectory,
  type RoleAccess,
  type CustomerDto,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { useWorkspaceBootstrap } from '../pm/useWorkspace.js';

const base = '/api/v1/record-access';
const grid = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))' };
export const fieldLabels: Record<AccessField, string> = {
  email: 'Billing email',
  phone: 'Phone',
  whatsappPhone: 'WhatsApp number',
  website: 'Website',
  taxId: 'Tax ID',
  billingAddress: 'Billing address',
  shippingAddress: 'Shipping address',
  notes: 'Internal notes',
  customFields: 'Custom fields',
  valueMinor: 'Opportunity value',
  lossReason: 'Loss reason',
};
const scopeNames = { own: 'Own records', team: 'Own and teammates’ records', department: 'Own and department records', all: 'All permitted records' };
function useUpdateAccess() {
  const { toast } = useToast();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => apiFetch(base + path, { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: async () => {
      toast('CRM access updated');
      await Promise.all(
        ['record-directory', 'crm-customers', 'crm-customer-360', 'workspace-bootstrap'].map(key => client.invalidateQueries({ queryKey: [key] })),
      );
    },
    onError: (e: Error) => toast(e.message),
  });
}
export function CustomerOwner({ customer }: { customer: CustomerDto }) {
  const { data } = useWorkspaceBootstrap(true);
  const save = useUpdateAccess();
  return (
    <label>
      Customer owner
      <select
        className="input"
        value={customer.ownerId ?? ''}
        disabled={save.isPending || !data}
        onChange={e => save.mutate({ path: '/customers/' + customer.id, body: { ownerId: e.target.value || null } })}
      >
        <option value="">Unassigned</option>
        {data?.members
          .filter(m => m.status === 'active' || m.id === customer.ownerId)
          .map(m => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
      </select>
    </label>
  );
}

export function RecordAccessPanel() {
  const { session } = useAuth();
  const directory = useQuery({ queryKey: ['record-directory', session?.workspace.id], queryFn: () => apiFetch<RecordDirectory>(base), gcTime: 0 });
  return (
    <section className="panel" style={{ padding: 18, marginBottom: 20 }}>
      <h3>CRM record access</h3>
      <p>Choose which customers and opportunities a role can use. Existing permissions still apply. Owners always have full access.</p>
      {directory.data ? (
        <Editor key={directory.data.policy.revision} directory={directory.data} />
      ) : (
        <p>{directory.isError ? 'Unable to load CRM access.' : 'Loading CRM access…'}</p>
      )}
    </section>
  );
}

function Editor({ directory: { staff, roles, teams, policy } }: { directory: RecordDirectory }) {
  const [selected, select] = useState(roles.find(r => policy.rules[r.id])?.id ?? roles[0]?.id ?? '');
  const [teamId, setTeam] = useState(teams[0]?.id);
  const [rules, setRules] = useState(policy.rules);
  const [departments, setDepartments] = useState(policy.departments);
  const team = teams.find(t => t.id === teamId);
  const rule = rules[selected];
  const save = useUpdateAccess();
  function change(next?: RoleAccess) {
    const copy = { ...rules };
    if (next) copy[selected] = next;
    else delete copy[selected];
    setRules(copy);
  }
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <label>
        CRM role
        <select className="input" value={selected} onChange={e => select(e.target.value)}>
          {roles.map(r => (
            <option key={r.id} value={r.id}>
              {r.name}
              {rules[r.id] ? ' · Restricted' : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!rule}
          disabled={!selected}
          onChange={e => change(e.target.checked ? { customers: 'own', opportunities: 'own', fields: {} } : undefined)}
        />{' '}
        Limit this role to the CRM pilot
      </label>
      <div className="muted">
        This limits staff and their API keys to customers, opportunities, filtered search, customer totals and CSV, and account access. Other modules, mixed
        reports and scheduled deliveries are blocked. Clearing the checkbox restores the role’s usual access when saved.
      </div>
      {rule && (
        <>
          <div style={grid}>
            {(['customers', 'opportunities'] as const).map(key => (
              <label key={key}>
                {key === 'customers' ? 'Customer visibility' : 'Opportunity visibility'}
                <select className="input" value={rule[key]} onChange={e => change({ ...rule, [key]: e.target.value })}>
                  {recordScopes.map(s => (
                    <option key={s} value={s}>
                      {scopeNames[s]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <p>
            Assign existing customers from their detail page. New customers belong to their creator. Only “All permitted records” includes unassigned customers.
          </p>
          <div style={grid}>
            {[...customerPolicyFields, ...dealPolicyFields].map(key => (
              <label key={key}>
                {fieldLabels[key]}
                <select
                  className="input"
                  value={rule.fields[key] ?? ''}
                  onChange={e => {
                    const fields = { ...rule.fields };
                    const value = e.target.value;
                    if (value === 'hidden' || value === 'readOnly') fields[key] = value;
                    else delete fields[key];
                    change({ ...rule, fields });
                  }}
                >
                  <option value="">Use role permissions</option>
                  <option value="readOnly">Read only</option>
                  <option value="hidden">Hidden</option>
                </select>
              </label>
            ))}
          </div>
          {rule.fields.valueMinor && <p>Creating opportunities requires an editable opportunity value.</p>}
        </>
      )}
      <details>
        <summary>CRM departments</summary>
        <p>Enter the same name for staff who share a department. Names are case sensitive. Leave blank for no department.</p>
        <div style={grid}>
          {staff.map(m => (
            <label key={m.id}>
              {m.name}
              <input
                className="input"
                maxLength={80}
                value={departments[m.id] ?? ''}
                onChange={e => setDepartments({ ...departments, [m.id]: e.target.value })}
              />
            </label>
          ))}
        </div>
      </details>
      <div>
        <button
          className="btn btn-primary"
          type="button"
          disabled={save.isPending}
          onClick={() =>
            save.mutate({
              path: '',
              body: {
                revision: policy.revision,
                rules: Object.fromEntries(roles.filter(r => rules[r.id]).map(r => [r.id, rules[r.id]])),
                departments: Object.fromEntries(staff.filter(m => departments[m.id]?.trim()).map(m => [m.id, departments[m.id]!.trim()])),
              },
            })
          }
        >
          Save CRM rules and departments
        </button>
      </div>
      <details>
        <summary>Workspace team membership</summary>
        <p>Changes here also affect shared reports and other workspace features. Create teams under Members.</p>
        {team && (
          <form
            key={team.id + team.memberIds.join()}
            onSubmit={e => {
              e.preventDefault();
              save.mutate({ path: '/teams/' + team.id, body: { memberIds: new FormData(e.currentTarget).getAll('staff') } });
            }}
          >
            <label>
              Team
              <select className="input" value={team.id} onChange={e => setTeam(e.target.value)}>
                {teams.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <div style={{ ...grid, marginBlock: 14 }}>
              {staff.map(m => (
                <label key={m.id}>
                  <input type="checkbox" name="staff" value={m.id} defaultChecked={team.memberIds.includes(m.id)} /> {m.name}
                </label>
              ))}
            </div>
            <button disabled={save.isPending} className="btn btn-secondary">
              Update team membership
            </button>
          </form>
        )}
      </details>
    </div>
  );
}
