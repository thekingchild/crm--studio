import type { ReactNode } from 'react';
import type { BrokerageReport } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { buildWorkspacePath } from '../../lib/router.js';
import { useText } from './PolicyFields.js';
import { useClientAccounts } from './ClientBalances.js';

export function Figures({ items }: { items: [string, string][] }) {
  return (
    <dl className="client-position">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Table({ title, columns, rows }: { title: string; columns: string[]; rows: ReactNode[][] }) {
  return (
    <details className="br-change">
      <summary>
        {title} · {rows.length}
      </summary>
      {!!rows.length && (
        <div className="client-table" tabIndex={0} role="region" aria-label={title}>
          <table>
            <thead>
              <tr>
                {columns.map(col => (
                  <th key={col} scope="col">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([first, ...cells], i) => (
                <tr key={i}>
                  <th scope="row">{first}</th>
                  {cells.map((cell, index) => (
                    <td key={index}>{cell ?? '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

function journal(id?: string | null, label?: string) {
  return id ? <a href={'/accounting?tab=journals&journal=' + id}>{label ?? id}</a> : undefined;
}

export function ReportTables({ report, policy }: { report: BrokerageReport; policy: (id: string) => ReactNode }) {
  const t = useText(),
    { money, date } = useLocale(),
    accounts = useClientAccounts();
  const { finance: f, combined, reconciliation } = report;
  const m = (value: number) => money(value, 'NGN');
  const trial = [t('Account', 'Compte'), t('Opening', 'Ouverture'), t('Debits', 'Débits'), t('Credits', 'Crédits'), t('Closing', 'Clôture')];
  const balances = (r: { openingMinor: number; debitMinor: number; creditMinor: number; closingMinor: number }) => [
    m(r.openingMinor),
    m(r.debitMinor),
    m(r.creditMinor),
    m(r.closingMinor),
  ];
  const posted = t('Posted', 'Comptabilisé'),
    recorded = t('Recorded', 'Enregistré'),
    reference = t('Policy', 'Police'),
    source = t('Source', 'Origine'),
    amount = t('Amount', 'Montant');
  const kind = t('Entry', 'Écriture'),
    income = t('Commission income', 'Revenu de commission'),
    service = t('Service income', 'Revenu de services'),
    other = t('Other income', 'Autres revenus');
  const office = combined?.office;
  return (
    <>
      <section className="sblock">
        <h2>{t('Source rows', 'Détail des opérations')}</h2>
        <Table
          title={t('Applied receipts', 'Encaissements affectés')}
          columns={[reference, posted, recorded, t('Receipt', 'Reçu'), amount, source]}
          rows={report.receipts.map(e => [policy(e.policyId), date(e.date), date(e.recordedOn), e.number, m(e.amountMinor), e.id])}
        />
        <Table
          title={t('Cancellations and returns', 'Annulations et restitutions')}
          columns={[reference, posted, kind, amount, t('Case', 'Dossier'), source]}
          rows={report.returns.map(e => [policy(e.policyId), date(e.date), e.kind, m(e.amountMinor), e.caseId, e.id])}
        />
        {f && (
          <>
            <Table
              title={t('Insurer balances', 'Soldes assureurs')}
              columns={[t('Insurer', 'Assureur'), trial[1]!, trial[4]!]}
              rows={f.insurers.map(i => [i.name, m(i.openingMinor), m(i.closingMinor)])}
            />
            <Table
              title={t('Outstanding remittances', 'Reversements en attente')}
              columns={[reference, t('Review by', 'À vérifier avant'), t('Days overdue', 'Jours de retard'), amount, source]}
              rows={f.aged.map(o => [policy(o.policyId), date(o.dueOn), o.daysOverdue, m(o.amountMinor), o.sourceId])}
            />
            <Table
              title={t('Commission and tax', 'Commission et taxes')}
              columns={[
                reference,
                posted,
                kind,
                t('Rule', 'Règle'),
                t('Earned', 'Acquis'),
                income,
                t('VAT', 'TVA'),
                t('Separate VAT', 'TVA distincte'),
                t('Withholding', 'Retenue'),
                t('Levy', 'Prélèvement'),
                'Journal',
                source,
              ]}
              rows={f.commissions.map(e => [
                policy(e.policyId),
                date(e.date),
                e.kind,
                e.ruleVersion,
                m(e.feeMinor),
                m(e.incomeMinor),
                m(e.vatMinor),
                m(e.separateVatMinor),
                m(e.withholdingMinor),
                m(e.levyMinor),
                journal(e.journalId),
                e.eventId,
              ])}
            />
            <Table
              title={t('Client account movements', 'Mouvements du compte clients')}
              columns={[
                reference,
                posted,
                recorded,
                kind,
                t('Bank debit', 'Débit banque'),
                t('Bank credit', 'Crédit banque'),
                t('Insurer', 'Assureur'),
                t('Office', 'Cabinet'),
                t('Returns', 'Restitutions'),
                t('Unapplied', 'Non affecté'),
                'Journal',
                t('Client statement', 'Relevé clients'),
                t('Office statement', 'Relevé cabinet'),
                source,
              ]}
              rows={f.movements.map(e => [
                e.policyId ? policy(e.policyId) : '—',
                date(e.date),
                date(e.recordedOn),
                e.kind,
                m(e.debitMinor),
                m(e.creditMinor),
                m(e.insurerMinor),
                m(e.officeMinor),
                m(e.returnMinor),
                m(e.unappliedMinor),
                journal(e.journalId),
                e.clientStatement,
                e.officeStatement,
                e.id,
              ])}
            />
            <Table
              title={t('Client trial balance', 'Balance des comptes clients')}
              columns={trial}
              rows={f.trial.map(r => [accounts[r.account], ...balances(r)])}
            />
            {reconciliation && (
              <Table
                title={t('Signed statements', 'Relevés validés')}
                columns={[t('Bank', 'Banque'), t('Version', 'Version'), source]}
                rows={reconciliation.signed.map(s => [s.side, s.version, s.id])}
              />
            )}
            <p>
              {t('Trial balances show debits as positive and credits as negative.', 'Dans les balances, les débits sont positifs et les crédits négatifs.')}
            </p>
          </>
        )}
      </section>
      {combined && office && (
        <section className="sblock">
          <h2>{t('Office income from posted journals', 'Revenus du cabinet selon les écritures validées')}</h2>
          {office.pendingPostings && (
            <p role="status" className="br-urgent">
              {t('Accounting has unposted entries. They are excluded from office figures.', 'Des écritures en attente sont exclues des chiffres du cabinet.')}
            </p>
          )}
          <Figures
            items={[
              [t('Combined income', 'Revenu total'), m(office.totalIncomeMinor)],
              [service, m(office.serviceIncomeMinor)],
              [income, m(office.commissionIncomeMinor)],
              [other, m(office.otherIncomeMinor)],
              [t('Office Bank at close', 'Compte du cabinet à la clôture'), m(office.bankMinor)],
            ]}
          />
          <Table
            title={t('Posted journals', 'Écritures validées')}
            columns={['Journal', posted, service, income, other, t('Office Bank change', 'Variation du compte cabinet'), source]}
            rows={office.journals.map(j => [
              journal(j.id, j.voucher),
              date(j.date),
              m(j.serviceMinor),
              m(j.commissionMinor),
              m(j.otherMinor),
              m(j.bankMinor),
              j.sourceId,
            ])}
          />
          <Table title={t('Office trial balance', 'Balance du cabinet')} columns={trial} rows={office.trial.map(r => [r.label, ...balances(r)])} />
          <h3>{t('Service activity', 'Activité de services')}</h3>
          <p>
            {t(
              'Invoices and payments explain service activity. They are never added to journal income.',
              'Les factures et paiements détaillent les services sans être ajoutés au revenu comptabilisé.',
            )}
          </p>
          {!!combined.service.missingRates.length && (
            <p role="status" className="br-urgent">
              {t('Missing rates', 'Taux manquants')} · {combined.service.missingRates.join(', ')}
            </p>
          )}
          <Figures
            items={[
              [t('Invoiced', 'Facturé'), money(combined.service.invoicedMinor, combined.service.currency)],
              [t('Net collected', 'Encaissement net'), money(combined.service.collectedMinor, combined.service.currency)],
            ]}
          />
          <Table
            title={t('Invoices and payments', 'Factures et paiements')}
            columns={[source, 'Date', kind, amount]}
            rows={combined.service.rows.map(r => [
              <a key={r.id} href={buildWorkspacePath(r.kind === 'invoice' ? 'invoices' : 'payments', { id: r.id })}>
                {r.label || r.id}
              </a>,
              date(r.date),
              r.kind,
              money(r.amountMinor, combined.service.currency),
            ])}
          />
        </section>
      )}
    </>
  );
}
