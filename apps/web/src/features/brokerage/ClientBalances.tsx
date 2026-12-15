import type { ClientSnapshot } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { useText } from './PolicyFields.js';
import './reconciliation.css';

export function useClientAccounts() {
  const t = useText();
  return {
    clientBank: t('Client Bank', 'Compte clients'),
    insurerPayable: t('Due to insurers', 'Dû aux assureurs'),
    dueToOffice: t('Commission awaiting transfer', 'Commissions à virer'),
    returnPayable: t('Client refunds due', 'Remboursements dus'),
    unapplied: t('Unapplied funds', 'Fonds non affectés'),
  };
}
export function ClientBalances({ data }: { data: ClientSnapshot }) {
  const t = useText(),
    labels = useClientAccounts();
  const { money } = useLocale();
  const m = (n: number) => money(n, 'NGN');
  const balance = (n: number) => m(Math.abs(n)) + (n < 0 ? ' Cr' : n ? ' Dr' : '');
  const sum = (field: 'debitMinor' | 'creditMinor') => m(data.trial.reduce((total, row) => total + row[field], 0));
  const liabilities = data.heldMinor - data.differenceMinor;
  return (
    <section className="sblock client-accounts">
      <h2>{t('Client statement of financial position', 'État de la situation financière des clients')}</h2>
      <dl className="client-position">
        {[
          [t('Money held', 'Fonds détenus'), m(data.heldMinor)],
          [t('Total liabilities', 'Total des dettes'), m(liabilities)],
          [t('Difference', 'Écart'), m(data.differenceMinor)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p>
        {t(
          'Client Bank funds cover amounts owed to insurers, commission awaiting transfer, refunds and unapplied receipts. These funds are restricted.',
          'Les fonds du compte clients couvrent les dettes envers les assureurs, les commissions à virer, les remboursements et les encaissements non affectés. Leur utilisation est limitée.',
        )}
      </p>
      <h3>{t('Client trial balance', 'Balance des comptes clients')}</h3>
      <div className="client-table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>{t('Account', 'Compte')}</th>
              <th>{t('Opening', 'Ouverture')}</th>
              <th>{t('Debits', 'Débits')}</th>
              <th>{t('Credits', 'Crédits')}</th>
              <th>{t('Closing', 'Clôture')}</th>
            </tr>
          </thead>
          <tbody>
            {data.trial.map(r => (
              <tr key={r.account}>
                <th scope="row">{labels[r.account]}</th>
                <td>{balance(r.openingMinor)}</td>
                <td>{m(r.debitMinor)}</td>
                <td>{m(r.creditMinor)}</td>
                <td>{balance(r.closingMinor)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>{t('Total movements', 'Total des mouvements')}</th>
              <td />
              <td>{sum('debitMinor')}</td>
              <td>{sum('creditMinor')}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <details>
        <summary>
          {t('Outstanding obligations', 'Dettes à reporter')} · {data.obligations.length}
        </summary>
        {data.obligations.map((o, i) => (
          <p key={i}>
            {labels[o.account]} · {m(o.amountMinor)} · {t('Due for review', 'À vérifier le')} {o.dueOn} · {o.sourceId}
          </p>
        ))}
      </details>
    </section>
  );
}
