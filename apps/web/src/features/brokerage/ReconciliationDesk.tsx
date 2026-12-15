import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ClientReport, PolicyRegister } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useLocale } from '../../components/Localization.js';
import { BankStatements } from '../accounting/BankStatements.js';
import { StatementReview } from '../accounting/StatementReview.js';
import { useAuth } from '../auth/AuthContext.js';
import { ClientBalances } from './ClientBalances.js';
import { useText } from './PolicyFields.js';
import '../accounting/accounting.css';

type Props = { data: PolicyRegister; onPolicy: (id: string) => void };
type Selection = { id: string; office: boolean; line?: string };

export function ReconciliationDesk({ data, onPolicy }: Props) {
  const t = useText(),
    { money, day, date } = useLocale();
  const { session } = useAuth();
  const [through, setThrough] = useState(day());
  const [mode, setMode] = useState<'review' | 'bank'>('review');
  const [detail, setDetail] = useState<Selection>();
  const query = useQuery({
    queryKey: ['client-review', session?.workspace.id, session?.user.id, data.setupRevision, through],
    queryFn: ({ signal }) => apiFetch<ClientReport>('/api/v1/brokerage/reconciliation?through=' + through, { signal }),
    gcTime: 0,
    retry: false,
    enabled: !!through,
  });
  const report = query.data;
  const m = (n: number) => money(n, 'NGN');
  const owner = (id: string) => report?.owners.find(o => o.id === id)?.name ?? id;
  const source = (id?: string | null) => {
    const p = data.policies.find(p => p.id === id);
    if (p)
      return (
        <button className="btn btn-sm btn-secondary" onClick={() => onPolicy(p.id)}>
          {p.customer} · {p.policyNumber ?? p.reference}
        </button>
      );
  };
  const reasons = {
    bank: t('Client transaction needs sign-off', 'Opération client à valider'),
    office: t('Office transaction needs sign-off', 'Opération du cabinet à valider'),
    link: t('Incomplete journal link', 'Lien comptable incomplet'),
    statement: t('Statement needs review', 'Relevé à vérifier'),
    balance: t('Balance difference', 'Écart de solde'),
    uncertain: t('Payment under investigation', 'Paiement en cours de vérification'),
    unapplied: t('Unapplied funds', 'Fonds non affectés'),
  };
  const statement = (id: string | undefined, office: boolean, line?: string) =>
    id ? (
      <button className="btn btn-secondary btn-sm" onClick={() => setDetail({ id, office, line })}>
        {office ? t('Office statement', 'Relevé du cabinet') : t('Client statement', 'Relevé clients')}
      </button>
    ) : office ? (
      <a className="btn btn-secondary btn-sm" href="/accounting?tab=statements">
        {t('Office Bank', 'Banque du cabinet')}
      </a>
    ) : (
      <button className="btn btn-secondary btn-sm" onClick={() => setMode('bank')}>
        {t('Client Bank', 'Compte clients')}
      </button>
    );
  if (detail && report && !query.isError)
    return (
      <div className="client-reconciliation">
        <StatementReview
          id={detail.id}
          initialLine={detail.line}
          scope={detail.office ? 'accounting' : report.bank.id}
          path={detail.office ? undefined : '/api/v1/brokerage/statements'}
          close={() => {
            setDetail(undefined);
            void query.refetch();
          }}
          closeLabel={t('Return to reconciliation', 'Retour au rapprochement')}
        />
      </div>
    );
  return (
    <div className="client-reconciliation">
      <div className="br-actions">
        <button className="btn btn-secondary" aria-pressed={mode === 'review'} onClick={() => setMode('review')}>
          {t('Client balances', 'Soldes clients')}
        </button>
        <button className="btn btn-secondary" aria-pressed={mode === 'bank'} onClick={() => setMode('bank')}>
          {t('Client Bank statements', 'Relevés du compte clients')}
        </button>
        <a className="btn btn-secondary" href="/accounting?tab=statements">
          {t('Office Bank statements', 'Relevés du cabinet')}
        </a>
        <a className="btn btn-secondary" href="/accounting?tab=periods">
          {t('Period close', 'Clôture')}
        </a>
      </div>
      {mode === 'review' && (
        <div className="br-actions">
          <label className="field">
            {t('Through', 'Au')}
            <input className="input" type="date" value={through} onChange={e => setThrough(e.target.value)} />
          </label>
          <button className="btn btn-secondary" disabled={query.isFetching || !through} onClick={() => void query.refetch()}>
            {t('Refresh', 'Actualiser')}
          </button>
          {report?.after && (
            <span>
              {t('Activity after', 'Activité après le')} {date(report.after)}
            </span>
          )}
        </div>
      )}
      {query.isError ? (
        <p role="alert">
          {t(
            'Unable to review these books. Check access to the complete client register.',
            'Impossible de vérifier les comptes. Vérifiez votre accès au registre complet.',
          )}
        </p>
      ) : !report ? (
        <p role="status">{through ? t('Checking client funds…', 'Vérification des fonds…') : t('Select a date.', 'Choisissez une date.')}</p>
      ) : mode === 'bank' ? (
        <section className="sblock">
          <BankStatements accounts={[]} currency="NGN" clientBank={{ ...report.bank, number: t('Client Bank', 'Compte clients') }} />
        </section>
      ) : (
        <>
          <section className="sblock">
            <h2>
              {t('Unmatched items and exceptions', 'Écarts et opérations non rapprochées')} · {report.exceptions.length}
            </h2>
            {!report.exceptions.length && (
              <p>
                {t('No outstanding exceptions through', 'Aucun écart au')} {date(through)}.
              </p>
            )}
            {report.exceptions.map((e, i) => (
              <div key={i} className="br-change">
                <strong className={e.blocking ? 'br-urgent' : ''}>{reasons[e.kind]}</strong> · {date(e.date)} · {owner(e.ownerId)}{' '}
                {e.amountMinor !== undefined && ' · ' + m(e.amountMinor)}
                <div className="br-actions">
                  {source(e.policyId)}
                  {e.kind === 'bank' || e.kind === 'office' || e.kind === 'statement'
                    ? statement(e.statementId, e.kind === 'office' || e.side === 'office', e.lineId)
                    : null}
                  <small>{e.sourceId}</small>
                </div>
              </div>
            ))}
          </section>
          <ClientBalances data={report} />
          <section className="sblock">
            <h2>
              {t('Commission transfers and recoveries', 'Virements et reprises de commissions')} · {report.links.length}
            </h2>
            <p>
              {t(
                'Check each debit against its corresponding credit. Each bank statement requires its own sign-off.',
                'Rapprochez chaque débit du crédit correspondant. Chaque relevé doit être validé séparément.',
              )}
            </p>
            {report.links.map(link => (
              <div className="br-change" key={link.eventId}>
                <strong>{m(link.amountMinor)}</strong> · {link.eventId}
                <div className="br-actions">
                  {statement(link.clientStatement, false)}
                  {statement(link.officeStatement, true)}
                  <a className="btn btn-secondary btn-sm" href={'/accounting?tab=journals&journal=' + link.journalId}>
                    {t('Office journal', 'Journal du cabinet')}
                  </a>
                </div>
              </div>
            ))}
          </section>
          <section className="sblock">
            <h2>
              {t('Insurer statements', 'Relevés des assureurs')} · {report.insurers.length}
            </h2>
            {report.insurers.map(s => (
              <details key={s.id}>
                <summary>
                  {s.name} · {m(s.closingMinor)}
                </summary>
                <p>
                  {t('Opening', 'Ouverture')} {m(s.openingMinor)} · {t('Closing', 'Clôture')} {m(s.closingMinor)}
                </p>
                {s.entries.map(e => (
                  <div className="br-change" key={e.id}>
                    {date(e.date)} · {e.kind} · {e.debitMinor ? 'Dr ' + m(e.debitMinor) : 'Cr ' + m(e.creditMinor)}
                    <div className="br-actions">
                      {source(e.policyId)} <small>{e.id}</small>
                    </div>
                  </div>
                ))}
              </details>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
