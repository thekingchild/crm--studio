import { HelpCenter } from '../help/HelpCenter.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, History, Landmark, X } from 'lucide-react';
import type { AccountingAccountDto, DocumentActivityDto } from '@crm-studio/shared';
import { ModalSurface } from '../../components/ModalSurface.js';
import { useAuth } from '../auth/AuthContext.js';
import { apiFetch } from '../../lib/api.js';
import './document-activity.css';

export function PostingAccount({
  kind,
  value,
  onChange,
  locked = false,
}: {
  kind: 'income' | 'expense' | 'return';
  value?: string | null;
  onChange?: (value: string) => void;
  locked?: boolean;
}) {
  const { can, session } = useAuth();
  const read = can('accounting:read');
  const query = useQuery({
    queryKey: ['posting-chart', session?.workspace.id, session?.user.id],
    queryFn: () => apiFetch<{ accounts: AccountingAccountDto[]; currency: string }>('/api/v1/accounting/accounts'),
    enabled: read,
    staleTime: 30000,
    gcTime: 0,
  });
  if (!read) return null;
  const rows = query.data?.accounts ?? [];
  const format = (a: AccountingAccountDto) => a.number + ' · ' + a.name;
  const fallback = rows.find(a => a.systemKey === (kind === 'income' ? 'revenue' : kind));
  const defaultName = fallback
    ? format(fallback)
    : kind === 'expense'
      ? '5110 · General Expenses'
      : kind === 'return'
        ? '4200 · Sales Returns and Credits'
        : '4100 · Sales Revenue';
  const selected = rows.find(a => a.id === value);
  const items = rows.filter(
    a =>
      a.accountClass === (kind === 'expense' ? 'expense' : 'income') &&
      !a.systemKey &&
      !a.isGroup &&
      !a.archived &&
      !a.channelRole &&
      (!a.currency || a.currency === query.data?.currency),
  );
  if (!onChange || locked || !(can('accounting:post') || can('accounting:accounts')))
    return (
      <div className="posting-caption">
        <Landmark size={14} /> Posting account · {value ? (selected ? format(selected) : 'Selected account') : defaultName}
      </div>
    );
  return (
    <div className="posting-field">
      <HelpCenter inline current="accounting" />
      <label className="posting-select">
        <span>
          <Landmark size={14} />
          {kind === 'return' ? 'Credit' : kind === 'expense' ? 'Expense' : 'Income'} posting account
        </span>
        <select className="input" value={value ?? ''} onChange={e => onChange(e.target.value)}>
          <option value="">Default · {defaultName}</option>
          {value && !items.some(a => a.id === value) && (
            <option disabled value={value}>
              {query.isLoading ? 'Loading…' : 'Unavailable account'}
            </option>
          )}
          {items.map(a => (
            <option key={a.id} value={a.id}>
              {format(a)}
            </option>
          ))}
        </select>
        <small>
          {query.isError
            ? 'Unable to load accounts. Reopen the form to try again.'
            : kind === 'expense'
              ? 'Applies to the net expense on approval. Payment and tax accounts stay separate.'
              : 'Applies to the net amount when issued. Tax and payment accounts stay separate.'}
        </small>
      </label>
    </div>
  );
}
type Props = { kind: 'invoices' | 'credit-notes' | 'estimates' | 'expenses' | 'contracts' | 'proposals'; id: string };
export function DocumentActivity({ kind, id }: Props) {
  const { session } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const q = useQuery({
    queryKey: ['document-activity', session?.workspace.id, session?.user.id, kind, id],
    queryFn: () => apiFetch<{ activity: DocumentActivityDto[] }>('/api/v1/document-activity/' + kind + '/' + id),
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
  const rows = q.data?.activity ?? [];
  return (
    <section className="doc-activity" aria-label="Recent activity">
      <div className="doc-activity-head">
        <History size={16} />
        <strong>Recent activity</strong>
        <HelpCenter inline current="activity" />
        {rows.length > 3 && (
          <button type="button" className="link" onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Show less' : 'Show all ' + rows.length}
          </button>
        )}
      </div>
      {q.error ? (
        <button className="link" onClick={() => void q.refetch()}>
          Retry activity
        </button>
      ) : !rows.length ? (
        <small>{q.isLoading ? 'Loading history…' : 'No changes recorded yet.'}</small>
      ) : (
        <ol>
          {rows.slice(0, expanded ? 12 : 3).map(item => (
            <li key={item.id}>
              <div className="doc-activity-head">
                <strong>{item.actor}</strong>
                <span>{item.action}</span>
                <time dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: session?.user.timezone || 'UTC' })} ·{' '}
                  {session?.user.timezone || 'UTC'}
                </time>
              </div>
              <div className="doc-changes">
                {item.changes.map((change, i) => (
                  <span key={i}>
                    {change.label}
                    {change.from !== undefined && (
                      <>
                        <del>{change.from}</del>
                        <ArrowRight size={12} />
                      </>
                    )}
                    {change.to !== undefined && <b>{change.to}</b>}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
export function ActivityButton({ name, account, ...props }: Props & { name: string; account?: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="link doc-activity-button"
        type="button"
        onClick={e => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <History size={13} />
        Activity
      </button>
      {open && (
        <ModalSurface label={'Activity for ' + name} className="doc-dialog" close={() => setOpen(false)}>
          <div className="doc-activity-head">
            <strong>{name}</strong>
            <button className="ibtn" aria-label="Close" onClick={() => setOpen(false)}>
              <X size={16} />
            </button>
          </div>
          {props.kind === 'credit-notes' && <PostingAccount kind="return" value={account} />}
          <DocumentActivity {...props} />
        </ModalSurface>
      )}
    </>
  );
}
