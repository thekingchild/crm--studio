import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { collectionMeasures, type CollectionsOptions, type CustomReportPreview, type OverdueReview, type ReportPlan } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';
import { buildWorkspacePath } from '../../lib/router.js';
import { CollectionResults } from './CustomReports.js';

export const collectionsAssistantPath = '/api/v1/assistant/collections';
function post<T>(action: string, body: unknown) {
  return apiFetch<T>(collectionsAssistantPath + '/' + action, { method: 'POST', body: JSON.stringify(body) });
}
export function CollectionsAssistant({ options }: { options: CollectionsOptions }) {
  return (
    <div className="col custom-reports" style={{ gap: 16, minWidth: 0 }}>
      {options.reportQuestions && <QuestionPanel />}
      {options.overdueReview && <OverduePanel />}
    </div>
  );
}

function QuestionPanel() {
  const { t } = useLocale();
  const [question, setQuestion] = useState('');
  const preview = useMutation({ mutationFn: (value: string) => post<ReportPlan>('preview', { question: value }), gcTime: 0, retry: false });
  const run = useMutation({
    mutationFn: ({ query, token }: ReportPlan) => post<{ report: CustomReportPreview }>('run', { query, token, confirmed: true }),
    gcTime: 0,
    retry: false,
  });
  const plan = preview.data;
  const busy = preview.isPending || run.isPending;
  const edit = (value: string) => {
    setQuestion(value);
    preview.reset();
    run.reset();
  };
  const examples = [
    t('Billed and collected by customer for the last 30 complete dates'),
    t('Average days to pay by month in NGN in 2024'),
    t('Open at day 30 in March 2024 compared with the previous period'),
  ];
  return (
    <section className="panel" aria-label={t('Ask about collections')}>
      <div className="panel-h">
        <h2>{t('Ask about collections')}</h2>
      </div>
      <div className="col" style={{ padding: 16, gap: 12 }}>
        <p className="muted">{t('Use invoice issue dates. Collections measures payments through day 30. Each valid preview uses one review.')}</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {examples.map(text => (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ whiteSpace: 'normal', height: 'auto', paddingBlock: 6, textAlign: 'left' }}
              key={text}
              disabled={busy}
              onClick={() => edit(text)}
            >
              {text}
            </button>
          ))}
        </div>
        <form
          className="custom-actions"
          onSubmit={event => {
            event.preventDefault();
            if (!busy && question.trim()) {
              run.reset();
              preview.mutate(question);
            }
          }}
        >
          <label className="field" style={{ flexBasis: 360 }}>
            <span className="label">{t('Report question')}</span>
            <input className="input" value={question} disabled={busy} maxLength={240} required onChange={e => edit(e.target.value)} placeholder={examples[0]} />
          </label>
          <button type="submit" className="btn btn-secondary" disabled={busy || !question.trim()}>
            {t(preview.isPending ? 'Checking question…' : 'Preview definition')}
          </button>
        </form>
        <small className="muted">
          {t(
            'Ask about billed, net collected, open at day 30, invoices, paid in full, excluded or average days to pay. To filter by customer, add for "Acme".',
          )}
        </small>
        {preview.isError && <div role="alert">{t(preview.error.message)}</div>}
        {plan && (
          <>
            <div className="custom-fields" style={{ background: 'var(--surface-2)', padding: 14, borderRadius: 'var(--r)', overflowWrap: 'anywhere' }}>
              {[
                [t('Issue dates'), plan.query.range.from + ' – ' + plan.query.range.to],
                [t('Measures'), plan.query.measures.map(m => t(collectionMeasures[m].label)).join(', ')],
                [t('Currency'), plan.query.currency ?? t('Each currency separately')],
                [t('Customer contains'), plan.query.customer ?? t('All customers')],
                [t('Group by'), t({ customer: 'Customer', month: 'Issue month', currency: 'Currency only' }[plan.query.groupBy])],
                [t('Previous period'), plan.previous ? plan.previous.from + ' – ' + plan.previous.to : t('No comparison')],
              ].map(([label, value]) => (
                <div className="col" key={label}>
                  <small className="muted">{label}</small>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            {plan.current && plan.comparableDays < plan.requestedDays && (
              <div role="status">{t('Only issue dates through {date} have a full 30 days of follow-up.', { date: plan.current.to })}</div>
            )}
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run.mutate(plan)}>
                {t(run.isPending ? 'Running report…' : 'Run reviewed report')}
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => edit('')}>
                {t('Clear')}
              </button>
              <span className="muted">{t('Source · Custom collections report')}</span>
            </div>
            {run.isError && <div role="alert">{t(run.error.message)}</div>}
          </>
        )}
      </div>
      {plan && run.data && (
        <CollectionResults
          query={plan.query}
          report={run.data.report}
          filters={new URLSearchParams({ source: JSON.stringify({ query: plan.query }) }).toString()}
        />
      )}
    </section>
  );
}

function OverduePanel() {
  const { t, money } = useLocale();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const review = useMutation({ mutationFn: () => post<OverdueReview>('priorities', {}), gcTime: 0, retry: false, onSuccess: () => setDismissed([]) });
  const data = review.data;
  return (
    <section className="panel" aria-label={t('Overdue invoice review')}>
      <div className="panel-h">
        <h2>{t('Overdue invoice review')}</h2>
        <button type="button" className="btn btn-secondary" disabled={review.isPending} onClick={() => review.mutate()}>
          {t(review.isPending ? 'Reviewing…' : 'Review overdue invoices')}
        </button>
      </div>
      <div className="col" style={{ padding: 16, gap: 12 }}>
        <p className="muted">
          {t(
            'Review up to five open invoices, oldest first. Skip invoices less than seven days overdue or with a payment or reminder in the last seven days. Each list uses one review.',
          )}
        </p>
        {review.isError && <div role="alert">{t(review.error.message)}</div>}
        {data && (
          <>
            <div role="status">{t('{count} eligible on {date}. High confidence starts at 30 days overdue.', { count: data.eligible, date: data.asOf })}</div>
            {!data.items.length && <p>{t('No invoices need review under these rules.')}</p>}
            {data.items
              .filter(i => !dismissed.includes(i.id))
              .map(i => (
                <div key={i.id} className="row" style={{ borderTop: '1px solid var(--border)', gap: 12, paddingTop: 12, flexWrap: 'wrap' }}>
                  <div className="col" style={{ flex: '1 1 200px', minWidth: 0, gap: 5, overflowWrap: 'anywhere' }}>
                    <div>
                      <a className="report-source-link" href={buildWorkspacePath('invoices', { id: i.id })}>
                        {i.invoiceNumber}
                      </a>{' '}
                      ·{' '}
                      <strong>
                        {money(i.balanceDueMinor, i.currency)} {i.currency}
                      </strong>
                    </div>
                    <span>{t('Due {date} · {days} days overdue', { date: i.dueDate, days: i.daysLate })}</span>
                    <small className="muted">
                      {t('Last payment {payment} · Last reminder {reminder}', { payment: i.lastPayment ?? t('None'), reminder: i.lastReminder ?? t('None') })}
                    </small>
                  </div>
                  <span className={'badge ' + (i.confidence === 'high' ? 'green' : 'amber')}>
                    {t(i.confidence === 'high' ? 'High confidence' : 'Medium confidence')}
                  </span>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDismissed(old => [...old, i.id])}>
                    {t('Dismiss')}
                  </button>
                </div>
              ))}
            {dismissed.length > 0 && (
              <div>
                <button className="btn btn-secondary btn-sm" onClick={() => setDismissed([])}>
                  {t('Restore dismissed suggestions')}
                </button>
              </div>
            )}
            <small className="muted">{t('Dismissal applies to this list only. No reminder is sent and balances stay unchanged.')}</small>
          </>
        )}
      </div>
    </section>
  );
}
