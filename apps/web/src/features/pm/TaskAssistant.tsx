import { AssistantProviderSettings } from './AssistantProviderSettings.js';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks } from 'lucide-react';
import { communicationKinds, type CommunicationKind, type AssistantStatus, type TaskReview } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { ApiClientError, apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const path = '/api/v1/assistant';
function useAssistantStatus() {
  const { session } = useAuth();
  const queryKey = ['assistant', session?.workspace.id, session?.user.id];
  const query = useQuery({ queryKey, queryFn: ({ signal }) => apiFetch<AssistantStatus>(path, { signal }), retry: false, gcTime: 0, staleTime: 0 });
  return { query, queryKey };
}

export function AssistantSettings() {
  const { t } = useLocale();
  const client = useQueryClient();
  const { query, queryKey } = useAssistantStatus();
  const change = useMutation({
    mutationFn: (settings: {
      enabled: boolean;
      documentExtraction?: boolean;
      reportQuestions?: boolean;
      overdueReview?: boolean;
      customerSummaries?: boolean;
      communication?: { kind: CommunicationKind; enabled: boolean };
    }) => apiFetch<AssistantStatus>(path, { method: 'PUT', body: JSON.stringify(settings) }),
    onSuccess: status => client.setQueryData(queryKey, status),
    onError: () => void query.refetch(),
    retry: false,
  });
  const status = query.data;
  return (
    <section className="sblock col" style={{ gap: 10, maxWidth: 440 }}>
      <h2>{t('Workspace assistant')}</h2>
      <p>{t('Task suggestions use status, priority and whether an assignee and due date are set. Suggestions cannot change tasks.')}</p>
      {query.isLoading && <span role="status">{t('Checking assistant settings…')}</span>}
      {status && status.used !== undefined && status.limit !== undefined && (
        <>
          <span role="status">{t('{used} of {limit} workspace reviews used today. Resets at midnight UTC.', { used: status.used, limit: status.limit })}</span>
          <div>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={change.isPending || query.isFetching}
              onClick={() => change.mutate({ enabled: !status.enabled })}
            >
              {t(status.enabled ? 'Disable task assistant' : 'Enable task assistant')}
            </button>
          </div>
          <AssistantProviderSettings
            status={status}
            disabled={change.isPending || query.isFetching}
            refresh={updated => {
              if (updated) client.setQueryData(queryKey, updated);
              else void query.refetch();
            }}
          />
          {status.enabled && (
            <>
              <strong>{t('Collections assistant')}</strong>
              <p>{t('Process questions and overdue reviews locally. Each preview or shortlist uses one review. No reports are shared or reminders sent.')}</p>
              {(['reportQuestions', 'overdueReview'] as const).map(option => (
                <label key={option}>
                  <input
                    type="checkbox"
                    disabled={change.isPending || query.isFetching}
                    checked={status[option] ?? false}
                    onChange={e => change.mutate({ enabled: true, [option]: e.target.checked })}
                  />{' '}
                  {t(option === 'reportQuestions' ? 'Allow report questions' : 'Allow overdue invoice review')}
                </label>
              ))}
              <strong>{t('Invoices and receipts')}</strong>
              <p>{t('Read PDF and image files on this server. Each job uses one review. Staff must check the details before saving a draft.')}</p>
              <label>
                <input
                  type="checkbox"
                  disabled={change.isPending || query.isFetching}
                  checked={status.documentExtraction ?? false}
                  onChange={e => change.mutate({ enabled: true, documentExtraction: e.target.checked })}
                />{' '}
                {t('Allow document extraction')}
              </label>
              <strong>{t('Shared inbox drafts')}</strong>
              <p>
                {t(
                  'Choose which email drafts staff can request. Each uses one daily review. A connected model sees only the draft type, topic category and whether a source matches.',
                )}
              </p>
              {communicationKinds.map(kind => (
                <label key={kind}>
                  <input
                    type="checkbox"
                    disabled={change.isPending || query.isFetching}
                    checked={status.communications?.includes(kind) ?? false}
                    onChange={e => change.mutate({ enabled: true, communication: { kind, enabled: e.target.checked } })}
                  />{' '}
                  {t({ reply: 'Reply suggestions', proposal: 'Proposal drafts', knowledge: 'Knowledge base answers' }[kind])}
                </label>
              ))}
              <strong>{t('Customer summaries')}</strong>
              <p>
                {t(
                  'Include customer activities and selected meeting outcomes. Only staff with customer access can generate drafts. Both features share the daily limit.',
                )}
              </p>
              <div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={change.isPending || query.isFetching}
                  onClick={() => change.mutate({ enabled: true, customerSummaries: !status.customerSummaries })}
                >
                  {t(status.customerSummaries ? 'Disable customer summaries' : 'Allow customer summaries')}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {(query.isError || change.isError) && (
        <div className="record-labels" role="alert">
          {t('Could not confirm assistant settings.')}
          <button
            className="btn btn-secondary btn-sm"
            type="button"
            onClick={() => {
              change.reset();
              void query.refetch();
            }}
          >
            {t('Retry')}
          </button>
        </div>
      )}
    </section>
  );
}

const suggestions: Record<TaskReview['suggestion'], string> = {
  assign: 'No one is assigned. Confirm who will take this task.',
  schedule: 'There is no due date. Check the expected delivery date with the assignee.',
  review: 'This task is in review. Check who needs to sign off.',
  prioritize: 'This task has high or urgent priority. Check for blockers before the due date.',
  check: 'An assignee and due date are set. Check that the work still fits the schedule.',
  complete: 'This task is marked done. Check that the deliverable was accepted.',
};

export function TaskAssistant({ taskId }: { taskId: string }) {
  const { t } = useLocale();
  const { query } = useAssistantStatus();
  const [review, setReview] = useState<TaskReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const panel = useRef<HTMLElement>(null);
  function closeReview(confirmed: boolean) {
    setReview(undefined);
    setReviewed(confirmed);
    panel.current?.focus();
  }
  if (!query.data?.enabled || query.isError) return null;
  async function requestReview() {
    setBusy(true);
    setReviewed(false);
    setError('');
    try {
      const result = await apiFetch<TaskReview>(path + '/review', { method: 'POST', body: JSON.stringify({ taskId }) });
      if (result.source.taskId !== taskId) throw new Error();
      setReview(result);
      panel.current?.focus();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'ASSISTANT_LIMIT') setError('Daily review limit reached. Try again after midnight UTC.');
      else if (err instanceof ApiClientError && [403, 404, 409].includes(err.status)) setError('Task or access changed. Reopen the task before reviewing.');
      else setError('Assistant unavailable. You can still work on the task.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={t('Task assistant')}
      className="col"
      style={{ gap: 8, background: 'var(--surface-2)', borderRadius: 'var(--r-lg)', padding: 12 }}
    >
      <div className="record-labels">
        <ListChecks size={16} aria-hidden="true" />
        <strong>{t('Task assistant')}</strong>
        <span className="muted">{t(query.data.remote ? 'OpenAI-compatible model' : 'Local mock')}</span>
        <span className="sp" />
        {!review && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void requestReview()}>
            {t(busy ? 'Reviewing…' : error ? 'Retry' : 'Suggest next step')}
          </button>
        )}
      </div>
      {error && <span role="alert">{t(error)}</span>}
      {reviewed && <span role="status">{t('Reviewed. No task changes made.')}</span>}
      {review && (
        <>
          <strong role="status">{t(suggestions[review.suggestion])}</strong>
          <div className="record-labels">
            <button type="button" className="link" onClick={() => document.getElementById('task-fields')?.focus()}>
              {t('Check source · {key}', { key: review.source.key })}
            </button>
            <span className="muted">{t('Review before making any changes yourself.')}</span>
          </div>
          <div className="record-labels">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => closeReview(true)}>
              {t('Mark reviewed')}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => closeReview(false)}>
              {t('Dismiss suggestion')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
