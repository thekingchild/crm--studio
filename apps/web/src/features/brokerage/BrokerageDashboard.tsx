import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, RefreshCw } from 'lucide-react';
import { brokerageReportFilter, type PolicyRegister, type BrokerageReport, type BrokerageRegister } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useText } from './PolicyFields.js';
import { Figures, ReportTables } from './ReportTables.js';

const path = '/api/v1/brokerage/reports';
type Props = { data: PolicyRegister; onPolicy: (id: string) => void; onReview: () => void };

export function BrokerageDashboard({ data, onPolicy, onReview }: Props) {
  const t = useText(),
    { day, date, money } = useLocale(),
    { session } = useAuth();
  const today = day();
  const initial = { from: today.slice(0, 8) + '01', through: today, insurerId: '', insuranceClass: '', policyId: '', customerId: '' };
  const [filter, setFilter] = useState(initial);
  const [combined, setCombined] = useState(false);
  const change = (values: Partial<typeof filter>) => {
    setFilter({ ...filter, ...values });
    setCombined(false);
  };
  const params = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
  const valid = brokerageReportFilter.safeParse(Object.fromEntries(params)).success;
  const queryString = '?' + params.toString() + (combined ? '&combined=1' : '');
  const query = useQuery({
    queryKey: ['brokerage-report', session?.workspace.id, session?.user.id, session?.user.role.id, data.setupRevision, queryString],
    queryFn: ({ signal }) => apiFetch<BrokerageReport>(path + queryString, { signal }),
    enabled: valid,
    gcTime: 0,
    retry: false,
    refetchInterval: 60000,
  });
  const policies = data.policies;
  const select = (key: keyof typeof filter, label: string, options: Map<string, string>) => (
    <label className="field">
      {label}
      <select className="input" value={filter[key]} onChange={e => change({ [key]: e.target.value })}>
        <option value="">{t('All', 'Tous')}</option>
        {[...options]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
      </select>
    </label>
  );
  const r = query.isError ? undefined : query.data;
  const f = r?.finance;
  const m = (n: number) => money(n, 'NGN');
  const rows = new Map(r?.policies.map(p => [p.id, p]));
  const policy = (id: string) => {
    const p = rows.get(id);
    return (
      <button className="btn btn-secondary btn-sm" onClick={() => onPolicy(id)}>
        {p?.policyNumber ?? p?.reference ?? id} · {p?.customer}
      </button>
    );
  };
  const issue = {
    renewal: t('Renewal within 90 days', 'Renouvellement sous 90 jours'),
    notice: t('Notice overdue', 'Avis en retard'),
    pendingNotice: t('Notice due', 'Avis à remettre'),
    cover: t('Missing cover document', 'Justificatif de couverture manquant'),
    risk: t('Risk delivery missing', 'Transmission du risque manquante'),
    number: t('Policy number missing', 'Numéro de police manquant'),
  };
  const exceptions = {
    bank: t('Client sign-off missing', 'Validation clients manquante'),
    office: t('Office sign-off missing', 'Validation cabinet manquante'),
    link: t('Incomplete journal link', 'Lien comptable incomplet'),
    statement: t('Statement needs review', 'Relevé à vérifier'),
    balance: t('Balance difference', 'Écart de solde'),
    uncertain: t('Payment under investigation', 'Paiement en cours de vérification'),
    unapplied: t('Unapplied funds', 'Fonds non affectés'),
  };
  const names: Record<BrokerageRegister, string> = {
    premiums: t('Premium register', 'Registre des primes'),
    returns: t('Return register', 'Registre des restitutions'),
    renewals: t('Renewals', 'Renouvellements'),
    insurers: t('Insurer statements', 'Relevés assureurs'),
    commissions: t('Commission schedule', 'Commissions'),
    tax: t('Tax schedule', 'Taxes'),
    movements: t('Client movements', 'Mouvements clients'),
    aged: t('Aged remittances', 'Ancienneté des reversements'),
    'follow-up': t('Notices and payments for review', 'Avis et paiements à vérifier'),
    regulatory: t('Regulatory extracts', 'Extraits réglementaires'),
  };
  const demanded = t('Premium demanded', 'Primes appelées'),
    collected = t('Premium collected', 'Primes encaissées'),
    outstanding = t('Premium outstanding', 'Primes impayées');
  const filters = (
    <section className="br-books">
      <div className="br-actions">
        <h2>{t('Brokerage dashboard', 'Tableau de bord du courtage')}</h2>
        <button className="btn btn-secondary btn-sm" onClick={() => change(initial)}>
          {t('Reset filters', 'Réinitialiser')}
        </button>
        <button className="btn btn-secondary btn-sm" disabled={!valid || query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCw size={14} />
          {t('Refresh', 'Actualiser')}
        </button>
      </div>
      <div className="br-grid">
        {(['from', 'through'] as const).map(k => (
          <label key={k} className="field">
            {k === 'from' ? t('From', 'Du') : t('Through', 'Au')}
            <input className="input" type="date" value={filter[k]} onChange={e => change({ [k]: e.target.value })} />
          </label>
        ))}
        {select('insurerId', t('Insurer', 'Assureur'), new Map(policies.map(p => [p.insurerId, p.insurer])))}
        {select('customerId', t('Customer', 'Client'), new Map(policies.map(p => [p.customerId, p.customer])))}
        {select('insuranceClass', t('Class', 'Branche'), new Map(policies.map(p => [p.agreement.insuranceClass, p.agreement.insuranceClass])))}
        {select('policyId', t('Policy', 'Police'), new Map(policies.map(p => [p.id, (p.policyNumber ?? p.reference) + ' · ' + p.customer])))}
      </div>
      {(r?.canCombine || combined) && (
        <label>
          <input type="checkbox" checked={combined} onChange={e => setCombined(e.target.checked)} />{' '}
          {t('Include firm-wide office income and service activity', 'Inclure les revenus et les services du cabinet')}
        </label>
      )}
    </section>
  );
  if (!valid || !r)
    return (
      <div className="client-accounts">
        {filters}
        <p role={query.isError || !valid ? 'alert' : 'status'}>
          {!valid
            ? t('Choose a valid date range.', 'Vérifiez les dates.')
            : query.isError
              ? t('Report unavailable. Check your access.', 'Rapport indisponible. Vérifiez vos droits.')
              : t('Loading report…', 'Chargement du rapport…')}
        </p>
      </div>
    );
  return (
    <div className="client-accounts">
      {filters}
      <section className="sblock">
        <h2>
          {t('Period activity', 'Activité de la période')} · {date(r.from)} – {date(r.through)}
        </h2>
        <Figures
          items={[
            [demanded, m(r.activity.demandedMinor)],
            [collected, m(r.activity.collectedMinor)],
            [t('Returns recognised', 'Restitutions comptabilisées'), m(r.activity.returnedMinor)],
            [t('Refunds paid', 'Remboursements versés'), m(r.activity.refundedMinor)],
          ]}
        />
        {f && (
          <Figures
            items={[
              [t('Remitted to insurers', 'Versé aux assureurs'), m(f.activity.remittedMinor)],
              [t('Commission earned', 'Commission acquise'), m(f.activity.earnedMinor)],
              [t('Commission income', 'Revenu de commission'), m(f.activity.incomeMinor)],
              [t('Transferred to office', 'Viré au cabinet'), m(f.activity.transferredMinor)],
            ]}
          />
        )}
        <p className="muted">
          {t(
            'Demand uses the first debit note. Collections count applied premium. Returns and refunds are shown separately.',
            'La première note de débit fixe la demande. Les encaissements sont les primes affectées. Restitutions et remboursements sont distincts.',
          )}
        </p>
      </section>
      <section className="sblock">
        <h2>
          {t('Balances at', 'Soldes au')} {date(r.through)}
        </h2>
        <Figures items={[[outstanding, m(r.outstandingMinor)]]} />
        {f && (
          <>
            <Figures
              items={[
                [t('Client Bank', 'Compte clients'), m(f.heldMinor)],
                [t('Unapplied', 'Non affecté'), m(f.unappliedMinor)],
                [t('Refunds due', 'Remboursements dus'), m(f.position.returnMinor)],
                [t('Trial difference', 'Écart de balance'), m(f.differenceMinor)],
              ]}
            />
            <div className="client-table" tabIndex={0} role="region" aria-label={t('Transfer balances', 'Soldes des virements')}>
              <table>
                <thead>
                  <tr>
                    <th>{t('Destination', 'Destination')}</th>
                    <th>{t('Payable', 'Dû')}</th>
                    <th>{t('Reserved', 'Réservé')}</th>
                    <th>{t('Available', 'Disponible')}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">{t('Insurers', 'Assureurs')}</th>
                    <td>{m(f.position.insurerMinor)}</td>
                    <td>{m(f.position.reservedInsurerMinor)}</td>
                    <td>{m(f.position.availableInsurerMinor)}</td>
                  </tr>
                  <tr>
                    <th scope="row">{t('Office', 'Cabinet')}</th>
                    <td>{m(f.position.officeMinor)}</td>
                    <td>{m(f.position.reservedOfficeMinor)}</td>
                    <td>{m(f.position.availableOfficeMinor)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
      <section className="sblock">
        <h2>
          {t('Follow-up', 'Suivi')} · {r.issues.length}
        </h2>
        {r.issues.map(i => (
          <div className="br-change br-actions" key={i.kind + i.policyId + i.sourceId}>
            {policy(i.policyId)} <strong>{issue[i.kind]}</strong> {date(i.date)}
          </div>
        ))}
        {r.reconciliation && (
          <details>
            <summary>
              {t('Reconciliation exceptions', 'Écarts de rapprochement')} · {r.reconciliation.exceptions.length}
            </summary>
            {r.reconciliation.exceptions.map((e, i) => (
              <p key={i}>
                {date(e.date)} · {exceptions[e.kind]} {e.amountMinor !== undefined && m(e.amountMinor)} · {e.policyId ? policy(e.policyId) : e.sourceId}
              </p>
            ))}
            <button className="btn btn-secondary" onClick={onReview}>
              {t('Open reconciliation', 'Ouvrir le rapprochement')}
            </button>
          </details>
        )}
      </section>
      <section className="sblock">
        <h2>
          {t('Policies', 'Polices')} · {r.policies.length}
        </h2>
        {r.policies.map(p => (
          <details key={p.id} className="br-change">
            <summary>
              {p.policyNumber ?? p.reference} · {p.customer} · {p.insurer} · {p.insuranceClass} ·{' '}
              {p.cancelledOn ? t('Cancelled', 'Annulée') : outstanding + ' ' + m(p.outstandingMinor)}
            </summary>
            <p>
              {p.note ?? t('Draft', 'Brouillon')} {p.issuedOn && date(p.issuedOn)} · {t('Expiry', 'Échéance')} {date(p.expiry)}
            </p>
            <Figures
              items={[
                [demanded, m(p.activity.demandedMinor)],
                [collected, m(p.activity.collectedMinor)],
                [t('Lifetime applied', 'Total affecté'), m(p.receivedMinor)],
                [outstanding, m(p.outstandingMinor)],
              ]}
            />
            {p.finance && (
              <Figures
                items={[
                  [t('Due to insurer', 'Dû à l’assureur'), m(p.finance.position.insurerMinor)],
                  [t('Due to office', 'Dû au cabinet'), m(p.finance.position.officeMinor)],
                  [t('Earned', 'Acquis'), m(p.finance.activity.earnedMinor)],
                  [t('Remitted', 'Reversé'), m(p.finance.activity.remittedMinor)],
                ]}
              />
            )}
            <div className="br-actions">
              {policy(p.id)}
              <button className="btn btn-secondary btn-sm" onClick={() => change({ policyId: p.id })}>
                {t('Filter to this policy', 'Filtrer sur cette police')}
              </button>
            </div>
          </details>
        ))}
      </section>
      <ReportTables report={r} policy={policy} />
      {!!r.exports.length && (
        <section className="sblock">
          <h2>{t('Download CSV', 'Télécharger en CSV')}</h2>
          <p>{t('Current filters apply. Amounts are in kobo.', 'Filtres actuels appliqués. Montants en kobos.')}</p>
          <div className="br-actions">
            {r.exports.map(name => (
              <a key={name} className="btn btn-secondary btn-sm" href={path + '/' + name + '/export.csv?' + params.toString()}>
                <Download size={14} />
                {names[name]}
                {name === 'regulatory' && f?.forms.some(form => form.status === 'Draft') && ' · ' + t('Draft', 'Brouillon')}
              </a>
            ))}
          </div>
          {f?.forms.map(form => (
            <p className="muted" key={form.name}>
              {form.name} · v{form.version} · {form.status === 'Draft' ? t('Draft for review only', 'Brouillon à vérifier') : form.review?.source} ·{' '}
              {date(r.from)} – {date(r.through)}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
