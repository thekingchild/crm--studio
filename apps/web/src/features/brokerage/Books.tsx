import { useState } from 'react';
import { brokerageControls, type BookPreview, type BrokerageSetup, type BookSelection } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';

type Decision =
  | { action: 'instructions'; instructions: { accountName: string; accountNumber: string } }
  | { action: 'provision'; numbers: BookSelection; token: string }
  | { action: 'verifyBank'; bank: 'client' | 'office'; evidence: string };

export function Books({
  data,
  dirty,
  reload,
  submit,
}: {
  data: BrokerageSetup;
  dirty: boolean;
  reload: () => Promise<void>;
  submit: (decision: Decision) => Promise<void>;
}) {
  const { locale } = useLocale();
  const t = (en: string, fr: string) => (locale === 'fr-FR' ? fr : en);
  const { books } = data;
  const [plan, setPlan] = useState<BookPreview>();
  const [numbers, setNumbers] = useState<BookSelection>(() => ({
    commissionReceivable: brokerageControls.commissionReceivable.number,
    commissionIncome: brokerageControls.commissionIncome.number,
    vatPayable: brokerageControls.vatPayable.number,
    withholdingRecoverable: brokerageControls.withholdingRecoverable.number,
  }));
  const [instructions, setInstructions] = useState({ accountName: '', accountNumber: '' });
  const [proof, setProof] = useState({ client: '', office: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function preview(initialise = false) {
    setBusy(true);
    setError('');
    setPlan(undefined);
    try {
      if (initialise) {
        await apiFetch('/api/v1/accounting/accounts');
        await reload();
      } else {
        const next = await apiFetch<BookPreview>('/api/v1/brokerage/books/preview', { method: 'POST', body: JSON.stringify(numbers) });
        setPlan(next);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Preview unavailable.', 'Aperçu indisponible.'));
    } finally {
      setBusy(false);
    }
  }
  const labels = {
    commissionReceivable: t('Commission receivable', 'Commissions à recevoir'),
    commissionIncome: t('Commission income', 'Revenus de commission'),
    vatPayable: t('VAT payable', 'TVA à payer'),
    withholdingRecoverable: t('Withholding recoverable', 'Retenue à récupérer'),
  };
  const conflicts: Record<string, string> = {
    office: t('Select an eligible Office Bank.', 'Sélectionnez une banque du cabinet admissible.'),
    currency: t('Set up the office ledger in NGN.', 'Configurez la comptabilité du cabinet en NGN.'),
    identity: t('Enter two distinct bank names and account suffixes.', 'Indiquez deux comptes bancaires distincts.'),
    channel: t(
      'The Client Bank matches an ordinary payment channel. Check the routing before continuing.',
      'La banque client correspond à un moyen de paiement ordinaire. Vérifiez les comptes.',
    ),
    duplicate: t('Use four different account numbers.', 'Utilisez quatre numéros de compte distincts.'),
  };
  return (
    <section className="br-books">
      <h3>{t('Separate books', 'Comptabilités séparées')}</h3>
      <p>
        {t(
          'The restricted register holds the Client Bank, amounts owed to each insurer and commission awaiting transfer. Only office controls appear in Accounting.',
          'Le registre séparé contient la banque client, les dettes par assureur et les commissions à transférer. Seuls les comptes du cabinet apparaissent en comptabilité.',
        )}
      </p>
      {books ? (
        <>
          <p>
            {t(
              'Controls are in place. Check each bank mandate, NGN currency and actual routing against a separate statement. Enter a private evidence reference only.',
              'Les comptes sont en place. Vérifiez chaque mandat, la devise NGN et les coordonnées avec un relevé distinct. Indiquez seulement une référence privée.',
            )}
          </p>
          {(['client', 'office'] as const).map(bank => {
            const verified = bank === 'client' ? books.clientVerified : books.officeVerified;
            const name = bank === 'client' ? t('Client Bank', 'Banque client') : t('Office Bank', 'Banque du cabinet');
            return (
              <div key={bank} className="br-evidence">
                {verified ? (
                  <strong>
                    {name} · {t('Verified', 'Vérifiée')}
                  </strong>
                ) : (
                  <>
                    <label className="field">
                      {name} · {t('Evidence reference', 'Référence du justificatif')}
                      <input
                        className="input"
                        value={proof[bank]}
                        autoComplete="off"
                        maxLength={180}
                        onChange={e => setProof({ ...proof, [bank]: e.target.value })}
                      />
                    </label>
                    <button
                      className="btn btn-secondary"
                      disabled={dirty || proof[bank].trim().length < 3}
                      onClick={() => void submit({ action: 'verifyBank', bank, evidence: proof[bank] })}
                    >
                      {t('Confirm verification', 'Confirmer la vérification')}
                    </button>
                  </>
                )}
              </div>
            );
          })}
          {books.clientVerified && (
            <details open={!books.instructionsReady} key={String(books.instructionsReady)}>
              <summary>
                {t('Client Bank payment instructions', 'Coordonnées de la banque client')} ·{' '}
                {books.instructionsReady ? t('Saved', 'Enregistrées') : t('Required for debit notes', 'Requises pour les notes de débit')}
              </summary>
              <p>
                {t('Confirm the verified NGN account ending in', 'Confirmez le compte NGN vérifié se terminant par')} {data.draft?.clientBank.last4}.{' '}
                {t('Only issued debit notes show these details.', 'Seules les notes émises affichent ces coordonnées.')}
              </p>
              <div className="br-evidence">
                <label className="field">
                  {t('Account holder', 'Titulaire du compte')}
                  <input
                    autoComplete="off"
                    className="input"
                    maxLength={160}
                    value={instructions.accountName}
                    onChange={e => setInstructions({ ...instructions, accountName: e.target.value })}
                  />
                </label>
                <label className="field">
                  {t('Client account number', 'Numéro du compte client')}
                  <input
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength={10}
                    className="input"
                    value={instructions.accountNumber}
                    onChange={e => setInstructions({ ...instructions, accountNumber: e.target.value })}
                  />
                </label>
                <button
                  className="btn btn-secondary"
                  disabled={
                    dirty ||
                    !instructions.accountName.trim() ||
                    !/^\d{10}$/.test(instructions.accountNumber) ||
                    !instructions.accountNumber.endsWith(data.draft!.clientBank.last4)
                  }
                  onClick={() => {
                    void submit({ action: 'instructions', instructions });
                    setInstructions({ accountName: '', accountNumber: '' });
                  }}
                >
                  {t('Confirm payment details', 'Confirmer les coordonnées')}
                </button>
              </div>
            </details>
          )}
        </>
      ) : !data.accounts?.length ? (
        <>
          <p>
            {t(
              'Open the ordinary chart to initialise or reload eligible office accounts. This creates the standard chart on first use.',
              'Ouvrez le plan comptable pour charger les comptes bancaires. Le premier accès crée le plan standard.',
            )}
          </p>
          <button className="btn btn-secondary" disabled={busy} onClick={() => void preview(true)}>
            {t('Load office accounts', 'Charger les comptes')}
          </button>
        </>
      ) : (
        <>
          <p>
            {t(
              'Choose numbers for the four office controls. Previewing makes no changes.',
              'Choisissez les numéros des quatre comptes du cabinet. L’aperçu ne modifie rien.',
            )}
          </p>
          <div className="br-grid">
            {(Object.keys(labels) as (keyof BookSelection)[]).map(key => (
              <label className="field" key={key}>
                {labels[key]}
                <input
                  value={numbers[key]}
                  maxLength={32}
                  className="input"
                  disabled={busy}
                  onChange={e => {
                    setNumbers({ ...numbers, [key]: e.target.value.toUpperCase() });
                    setPlan(undefined);
                  }}
                />
              </label>
            ))}
          </div>
          <button className="btn btn-secondary" disabled={busy || dirty} onClick={() => void preview()}>
            {t('Preview mappings', 'Aperçu des comptes')}
          </button>
          {plan && !dirty && plan.revision === data.revision && (
            <div aria-live="polite">
              <p>
                <strong>{t('Office Bank', 'Banque du cabinet')}</strong> · {plan.office || '—'}
              </p>
              <ul>
                {plan.controls.map(c => (
                  <li key={c.key}>
                    {c.number} · {labels[c.key]} · {c.existing ? t('Reuse', 'Réutiliser') : t('Create', 'Créer')}
                  </li>
                ))}
              </ul>
              {plan.conflicts.map(c => (
                <p role="alert" key={c}>
                  {conflicts[c] ?? labels[c as keyof BookSelection] + t(' needs a free account number.', ' nécessite un numéro libre.')}
                </p>
              ))}
              {!plan.conflicts.length && (
                <>
                  <p>
                    {t(
                      'This locks the bank selection. Cancelling setup later keeps the office accounts.',
                      'Les banques seront verrouillées. Annuler conservera les comptes du cabinet.',
                    )}
                  </p>
                  <button className="btn btn-primary" onClick={() => void submit({ action: 'provision', numbers, token: plan.token })}>
                    {t('Set up separate books', 'Créer les deux comptabilités')}
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
      {dirty && <p role="status">{t('Save the draft before reviewing or verifying accounts.', 'Enregistrez le brouillon avant de vérifier les comptes.')}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
