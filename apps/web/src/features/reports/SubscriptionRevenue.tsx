import { formatMoney, type RevenueMrrReportDto } from '@crm-studio/shared';

export function SubscriptionRevenue({ report }: { report: RevenueMrrReportDto }) {
  const { subscriptionMovements, recurringByCurrency, mrrAsOf, range, unconvertedCurrencies } = report;
  return (
    <section className="panel" aria-label="Subscription MRR" style={{ padding: 16, minWidth: 0 }}>
      <h3 style={{ margin: '0 0 6px', fontSize: 14.5 }}>Subscription MRR</h3>
      <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
        Changes from {range.from} to {range.to > mrrAsOf ? mrrAsOf : range.to} in each plan’s currency. Pauses and overdue holds reduce MRR until service
        resumes.
      </p>
      {!subscriptionMovements.length && <p className="muted">No recurring subscriptions in this period.</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,230px),1fr))', gap: 16 }}>
        {subscriptionMovements.map(m => (
          <div key={m.currency}>
            <h4 style={{ margin: '14px 0 6px' }}>{m.currency}</h4>
            <dl style={{ margin: 0, fontSize: 13 }}>
              {(
                [
                  ['Opening MRR', m.openingMinor],
                  ['New', m.newMinor],
                  ['Expansion', m.expansionMinor],
                  ['Contraction', -m.contractionMinor],
                  ['Suspended', -m.suspendedMinor],
                  ['Resumed', m.resumedMinor],
                  ['Churn', -m.churnMinor],
                  ['Closing MRR', m.closingMinor],
                ] as const
              ).map(([label, value]) => (
                <div
                  key={label}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 4,
                    padding: '5px 0',
                    fontWeight: label.endsWith('MRR') ? 600 : 400,
                    borderTop: label === 'Closing MRR' ? '1px solid var(--border)' : undefined,
                  }}
                >
                  <dt>{label}</dt>
                  <dd style={{ margin: 0, fontVariantNumeric: 'tabular-nums', color: value < 0 ? 'var(--red)' : 'inherit' }}>
                    {formatMoney(value, m.currency)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      {!!recurringByCurrency.length && (
        <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12, fontSize: 13 }}>
          <strong>Active MRR on {mrrAsOf}</strong>
          {recurringByCurrency.map(c => (
            <div key={c.currency} style={{ marginTop: 6 }}>
              {c.currency} · {formatMoney(c.subscriptionMinor, c.currency)} subscriptions + {formatMoney(c.standaloneMinor, c.currency)} standalone ={' '}
              <strong>{formatMoney(c.subscriptionMinor + c.standaloneMinor, c.currency)}</strong>
            </div>
          ))}
          {!!unconvertedCurrencies.length && (
            <p role="status">The workspace MRR and ARR totals exclude {unconvertedCurrencies.join(', ')}. Add the missing exchange rates to include them.</p>
          )}
        </div>
      )}
    </section>
  );
}
