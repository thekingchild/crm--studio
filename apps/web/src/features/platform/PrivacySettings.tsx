import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  PrivacyAction,
  PrivacyDirectory,
  PrivacyForecast,
  PrivacyIdentity,
  PrivacyKind,
  PrivacyPeriods,
  PrivacyPreview,
  PrivacyReason,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';

const path = '/api/v1/privacy';
const post = <T,>(body: PrivacyAction) => apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });
const method = { in_person: 'In person', verified_channel: 'Existing verified channel' };
const labels = { erase: 'Erasure', export: 'Export' };
const reasons = { dispute: 'Dispute', legal: 'Legal obligation', investigation: 'Investigation' };

export default function PrivacySettings() {
  const { session } = useAuth();
  const [selected, setSelected] = useState('');
  const key = ['privacy', session?.workspace.id, session?.user.id];
  const query = useQuery({ queryKey: key, queryFn: () => apiFetch<PrivacyDirectory>(path), gcTime: 0, refetchOnWindowFocus: false, retry: false });
  if (query.isError)
    return (
      <div role="alert">
        Privacy settings unavailable. Check your permissions.{' '}
        <button className="btn btn-secondary" onClick={() => void query.refetch()}>
          Retry
        </button>
      </div>
    );
  if (!query.data) return <p role="status">Loading privacy requests…</p>;
  return (
    <PrivacyPanel
      contactId={query.data.contacts.some(c => c.id === selected) ? selected : ''}
      select={setSelected}
      key={query.data.revision}
      data={query.data}
      owner={session?.user.role.key === 'owner'}
      reload={() => query.refetch()}
    />
  );
}

function PrivacyPanel({
  data,
  owner,
  reload,
  contactId,
  select,
}: {
  contactId: string;
  select: (id: string) => void;
  data: PrivacyDirectory;
  owner: boolean;
  reload: () => Promise<unknown>;
}) {
  const [kind, setKind] = useState<PrivacyKind>('export');
  const [identity, setIdentity] = useState<PrivacyIdentity | ''>('');
  const [reason, setReason] = useState<PrivacyReason>('legal');
  const [preview, setPreview] = useState<PrivacyPreview>();
  const [review, setReview] = useState('');
  const [checked, confirm] = useState(false);
  const [periods, setPeriods] = useState<PrivacyPeriods>(data.periods);
  const [forecast, setForecast] = useState<PrivacyForecast>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const { toast } = useToast();
  const change = (id: string) => {
    select(id);
    setPreview(undefined);
    setReview('');
    setIdentity('');
    confirm(false);
    setError('');
  };
  const hold = data.holds.find(h => h.contactId === contactId);
  const subject = (id: string) => data.contacts.find(c => c.id === id)?.label ?? 'Unavailable contact';
  const pending = data.requests.filter(r => r.status === 'pending');
  const panel = { padding: 16, gap: 12, minWidth: 0, overflowWrap: 'anywhere' as const };
  async function run(task: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete request. Refresh and retry.');
    } finally {
      setBusy(false);
    }
  }
  async function save(action: PrivacyAction) {
    const result = await post<object>(action);
    if (action.action === 'approve' && preview?.kind === 'export') {
      const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'contact-' + action.id + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    toast(action.action === 'submit' ? 'Sent for owner review' : 'Privacy decision recorded');
    if (action.action === 'approve' && preview?.kind === 'erase') await client.invalidateQueries({ predicate: q => q.queryKey[0] !== 'privacy' });
    await reload();
  }
  return (
    <div className="col" style={{ gap: 16, minWidth: 0 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0 }}>Privacy requests</h1>
        <span className="sp" />
        <button
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => {
            change('');
            setForecast(undefined);
            void reload();
          }}
        >
          Refresh
        </button>
      </div>
      <p className="lead">Administrators verify identity and submit a contact request. An owner reviews the impact before approving it.</p>
      {error && (
        <div className="alert danger" role="alert">
          {error}
        </div>
      )}
      <section className="panel col" style={panel}>
        <strong>Awaiting review · {pending.length}</strong>
        {!pending.length && <span className="faint">No pending requests.</span>}
        {pending.map(r => (
          <div key={r.id} className="col" style={{ gap: 6 }}>
            <b>
              {labels[r.kind]} · {subject(r.contactId)}
            </b>
            <span>
              {method[r.identity]} · {new Date(r.submittedAt).toLocaleString()}
            </span>
            {owner && (
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      change(r.contactId);
                      setKind(r.kind);
                      const result = await post<PrivacyPreview>({ action: 'review', id: r.id });
                      setReview(r.id);
                      setPreview(result);
                    })
                  }
                >
                  Review {r.kind === 'erase' ? 'erasure' : 'export'}
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('Reject this request without changing the contact?')) void run(() => save({ action: 'reject', id: r.id }));
                  }}
                >
                  Reject
                </button>
              </div>
            )}
          </div>
        ))}
      </section>
      <section className="panel col" style={panel}>
        <strong>{review ? 'Review impact' : 'Contact dry run'}</strong>
        <div className="field">
          <label className="label" htmlFor="privacy-person">
            Contact
          </label>
          <select id="privacy-person" className="input" value={contactId} disabled={busy} onChange={e => change(e.target.value)}>
            <option value="">{data.contacts.length ? 'Select a contact' : 'No contacts available'}</option>
            {data.contacts.map(c => (
              <option key={c.id} value={c.id}>
                {c.label}
                {data.due.includes(c.id) ? ' · Due for review' : ''}
              </option>
            ))}
          </select>
        </div>
        {hold && (
          <div role="status">
            Erasure on hold · {reasons[hold.reason]} since {new Date(hold.at).toLocaleDateString()}
          </div>
        )}
        {owner && contactId && !review && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {!hold && (
              <select
                className="input"
                style={{ maxWidth: 230 }}
                value={reason}
                aria-label="Hold reason"
                onChange={e => setReason(e.target.value as PrivacyReason)}
              >
                {Object.entries(reasons).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            )}
            <button
              disabled={busy}
              className="btn btn-secondary"
              onClick={() => {
                if (window.confirm(hold ? 'Release this hold? A new erasure request will require review.' : 'Place this hold and cancel any pending erasure?'))
                  void run(() => save({ action: 'hold', contactId, reason: hold ? null : reason, revision: data.revision }));
              }}
            >
              {hold ? 'Release hold' : 'Place hold'}
            </button>
          </div>
        )}
        {!review && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <select
              className="input"
              style={{ maxWidth: 230 }}
              aria-label="Request type"
              value={kind}
              disabled={busy}
              onChange={e => {
                change(contactId);
                setKind(e.target.value as PrivacyKind);
              }}
            >
              <option value="export">Export</option>
              <option value="erase">Erasure</option>
            </select>
            <button
              disabled={!contactId || busy}
              className="btn btn-secondary"
              onClick={() => void run(async () => setPreview(await post<PrivacyPreview>({ action: 'preview', contactId, kind })))}
            >
              Preview impact
            </button>
          </div>
        )}
        {preview && (
          <>
            <strong>
              {labels[preview.kind]} · {subject(preview.contactId)}
            </strong>
            <div>
              1 contact · {preview.registrations} registrations · {preview.recipients} campaign deliveries
            </div>
            {preview.kind === 'erase' ? (
              <div>
                Redact the profile and linked copies, stop pending campaign deliveries, disable portal access and revoke {preview.sessions} sessions and{' '}
                {preview.magicLinks} magic links.
              </div>
            ) : (
              <div>Download contact details, preferences and linked status dates. Credentials and shared records are excluded.</div>
            )}
            <div>
              Financial hold · {preview.invoices.length} invoices retained
              {preview.invoices.length ? ' (' + preview.invoices.map(i => i.invoiceNumber).join(', ') + ')' : ''}.
            </div>
            <div className="faint">
              Shared customers, messages, attachments and external copies require separate review. Older archives may still contain personal data.
            </div>
            {!owner && (
              <>
                <select className="input" aria-label="Identity confirmation" value={identity} onChange={e => setIdentity(e.target.value as PrivacyIdentity)}>
                  <option value="">How did you confirm identity?</option>
                  {Object.entries(method).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <button
                  className="btn btn-primary"
                  disabled={busy || !identity || (kind === 'erase' && preview.held)}
                  onClick={() => {
                    if (identity) void run(() => save({ action: 'submit', kind, contactId, ticket: preview.ticket, identity }));
                  }}
                >
                  Submit for review
                </button>
              </>
            )}
            {review && (
              <>
                <label>
                  <input type="checkbox" checked={checked} onChange={e => confirm(e.target.checked)} /> I reviewed identity, scope, holds and archive handling.
                </label>
                <button
                  className="btn btn-primary"
                  disabled={busy || !checked}
                  onClick={() => {
                    if (kind === 'export' || window.confirm('Permanently redact this contact and linked personal data?'))
                      void run(() => save({ action: 'approve', id: review, confirmed: true, ticket: preview.ticket }));
                  }}
                >
                  {kind === 'erase' ? 'Approve erasure' : 'Approve and download'}
                </button>
              </>
            )}
          </>
        )}
      </section>
      <section className="panel col" style={panel}>
        <strong>Retention review · {data.due.length} contacts due</strong>
        <div>Review by age since creation. Blank turns off a review period. These reminders never erase data automatically.</div>
        {(['contacts', 'registrations'] as const).map(k => (
          <div className="field" key={k}>
            <label className="label" htmlFor={'days-' + k}>
              {k === 'contacts' ? 'Contact age in days' : 'Linked registration age in days'}
            </label>
            <input
              id={'days-' + k}
              className="input"
              type="number"
              min={1}
              max={36500}
              disabled={!owner || busy}
              value={periods[k] ?? ''}
              onChange={e => {
                setForecast(undefined);
                setPeriods({ ...periods, [k]: e.target.value === '' ? null : Number(e.target.value) });
              }}
            />
          </div>
        ))}
        {owner && (
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => void run(async () => setForecast(await post<PrivacyForecast>({ action: 'forecast', periods })))}
          >
            Preview retention
          </button>
        )}
        {forecast && (
          <>
            <div role="status">
              {forecast.contacts} contacts and {forecast.registrations} registrations meet the age limits. {forecast.held} contacts on hold.{' '}
              {forecast.due.length} due for review.
            </div>
            <button disabled={busy} className="btn btn-primary" onClick={() => void run(() => save({ action: 'policy', periods, ticket: forecast.ticket }))}>
              Save review periods
            </button>
          </>
        )}
        {data.approvedAt && <div className="faint">Approved {new Date(data.approvedAt).toLocaleString()}</div>}
        {data.due.map(id => (
          <button key={id} className="link" onClick={() => change(id)}>
            {subject(id)}
          </button>
        ))}
      </section>
      <section className="panel col" style={panel}>
        <strong>Active holds · {data.holds.length}</strong>
        {data.holds.map(h => (
          <div key={h.contactId}>
            {subject(h.contactId)} · {reasons[h.reason]} · {new Date(h.at).toLocaleDateString()}
          </div>
        ))}
      </section>
      <section className="panel col" style={panel}>
        <strong>Past decisions</strong>
        {data.requests.every(r => r.status === 'pending') && <span className="faint">No past decisions.</span>}
        {data.requests
          .filter(r => r.status !== 'pending')
          .map(r => (
            <div key={r.id}>
              {labels[r.kind]} · {r.status} · {r.id.slice(0, 8)} · {new Date(r.reviewedAt ?? r.submittedAt).toLocaleString()}
            </div>
          ))}
      </section>
    </div>
  );
}
