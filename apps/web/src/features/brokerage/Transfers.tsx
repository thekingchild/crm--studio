import { useRef, useState } from 'react';
import {
  transferCommandSchema,
  transferPreviewSchema,
  type TransferKind,
  type TransferPreview,
  type TransferRegister,
  type TransferView,
  type PolicyRegister,
} from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { Field, fields, useText } from './PolicyFields.js';

const path = '/api/v1/brokerage/transfers';
type Props = { data: PolicyRegister; reg: TransferRegister; reload: () => Promise<unknown>; selected: string };
function useLabels() {
  const t = useText();
  return {
    remittance: t('Remit to insurer', 'Régler l’assureur'),
    transfer: t('Transfer earned commission', 'Virer la commission acquise'),
    pending: t('Awaiting approval', 'En attente d’approbation'),
    approved: t('Approved', 'Approuvé'),
    rejected: t('Rejected', 'Refusé'),
    expired: t('Expired', 'Expiré'),
    confirmed: t('Confirmed', 'Confirmé'),
    failed: t('No debit', 'Aucun débit'),
    uncertain: t('Pending investigation', 'Vérification en cours'),
  };
}

function Summary({ plan }: { plan: TransferPreview }) {
  const t = useText(),
    { money } = useLocale();
  const m = (v: number) => money(v, 'NGN');
  return (
    <div className="br-terms">
      <dl className="br-grid">
        <div>
          <dt>{t('From Client Bank', 'Compte clients débité')}</dt>
          <dd>{plan.source}</dd>
        </div>
        <div>
          <dt>{t('Beneficiary', 'Bénéficiaire')}</dt>
          <dd>{plan.beneficiary}</dd>
        </div>
        <div>
          <dt>{t('Total', 'Total')}</dt>
          <dd>{m(plan.amountMinor)}</dd>
        </div>
      </dl>
      {plan.allocations.map(a => (
        <div className="br-change" key={a.policyId}>
          <strong>
            {a.reference} · {m(a.amountMinor)}
          </strong>
          <p>
            {t('Previously paid', 'Déjà versé')} {m(a.previousMinor)} · {t('Remaining after payment', 'Solde après règlement')}{' '}
            <strong>{m(a.remainingMinor)}</strong>
          </p>
          <p>
            {t('Allocated premium', 'Prime affectée')} {m(a.receivedMinor)} · {t('Commission to date', 'Commission à ce jour')} {m(a.feeMinor)} ·{' '}
            {t('VAT', 'TVA')} {m(a.vatMinor)} · {t('Separate VAT', 'TVA séparée')} {m(a.separateVatMinor)} · {t('Withholding', 'Retenue')}{' '}
            {m(a.withholdingMinor)} · {t('Deducted', 'Déduit')} {m(a.deductionMinor)}
          </p>
          {a.held && (
            <p className="br-urgent">
              {t('Disputed commission included in this remittance', 'Commission contestée incluse dans ce règlement')} {m(a.disputedMinor)}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

type Submit = (input: object) => Promise<void>;
function Payment({ row: r, reg, submit }: { row: TransferView; reg: TransferRegister; submit: Submit }) {
  const t = useText(),
    labels = useLabels(),
    { money, locale, parseMoney, date } = useLocale();
  const [outcome, setOutcome] = useState('');
  const base = { transferId: r.id, revision: r.revision, fingerprint: r.fingerprint };
  const live = r.status === 'pending' || r.status === 'approved';
  const when = (value: string) => new Date(value).toLocaleString(locale);
  return (
    <details className="br-receipt" open={r.canDecide || r.status === 'uncertain' || (reg.canSettle && r.status === 'approved')}>
      <summary>
        {r.insurer} · {labels[r.kind]} · {money(r.amountMinor, 'NGN')} ·{' '}
        <span className={r.status === 'uncertain' ? 'br-urgent' : ''}>{r.reversed ? t('Reversed entry', 'Écriture contrepassée') : labels[r.status]}</span>
      </summary>
      <p>
        {t('Requested by', 'Demandé par')} {r.requester} · {when(r.requestedAt)}{' '}
        {live && (
          <>
            {' '}
            · {t('Reserved until', 'Réservé jusqu’au')} {when(r.expiresAt)}
          </>
        )}
      </p>
      {r.reviewer && (
        <p>
          {t('Reviewed by', 'Examiné par')} {r.reviewer} · {r.reason}
        </p>
      )}
      {r.investigation && <p className="br-urgent">{r.investigation}</p>}
      <Summary plan={r} />
      {r.canDecide && (
        <form
          onSubmit={e => {
            const v = fields(e);
            void submit({ ...base, action: v('action'), reason: v('reason') });
          }}
        >
          <div className="br-grid">
            <Field name="action" label={t('Decision', 'Décision')}>
              <option value="approve">{t('Approve', 'Approuver')}</option>
              <option value="reject">{t('Reject', 'Refuser')}</option>
            </Field>
            <Field name="reason" label={t('Review reason', 'Motif de la décision')} />
          </div>
          <button className="btn btn-primary">{t('Record decision', 'Enregistrer la décision')}</button>
        </form>
      )}
      {reg.canSettle && (r.status === 'approved' || r.status === 'uncertain') && (
        <form
          onSubmit={e => {
            const v = fields(e);
            void submit({
              ...base,
              action: outcome,
              ...(outcome === 'confirm'
                ? {
                    bank: { amountMinor: parseMoney(v('amount'), 'NGN'), reference: v('reference'), valueDate: v('valueDate'), proof: v('proof') },
                    officeEvidence: v('officeEvidence') || undefined,
                  }
                : { evidence: v('evidence') }),
            });
          }}
        >
          {r.status === 'uncertain' && (
            <p className="br-urgent">
              {t(
                'Keep funds reserved until the bank confirms the outcome. Do not repeat the payment.',
                'Les fonds restent réservés jusqu’à confirmation bancaire. Ne répétez pas le virement.',
              )}
            </p>
          )}
          <label className="field">
            {t('Bank outcome', 'Résultat bancaire')}
            <select className="input" required value={outcome} onChange={e => setOutcome(e.target.value)}>
              <option value="">—</option>
              <option value="confirm">{t('Confirmed movement', 'Mouvement confirmé')}</option>
              {r.status === 'approved' && <option value="uncertain">{labels.uncertain}</option>}
              <option value="failed">{t('Bank confirmed no debit', 'Absence de débit confirmée')}</option>
            </select>
          </label>
          {outcome === 'confirm' ? (
            <div className="br-grid">
              <Field name="amount" type="decimal" label={t('Actual amount (NGN)', 'Montant réel (NGN)')} />
              <Field name="valueDate" type="date" label={t('Bank value date', 'Date de valeur')} />
              <Field name="reference" label={t('Bank reference', 'Référence bancaire')} />
              <Field name="proof" label={t('Client Bank debit evidence', 'Preuve de débit du compte clients')} />
              {r.kind === 'transfer' && <Field name="officeEvidence" label={t('Office Bank credit evidence', 'Preuve de crédit du compte du cabinet')} />}
            </div>
          ) : (
            outcome && <Field key={outcome} name="evidence" label={t('Bank evidence and findings', 'Justificatif et constat bancaires')} />
          )}
          {outcome && <button className="btn btn-primary">{t('Record bank outcome', 'Enregistrer le résultat bancaire')}</button>}
        </form>
      )}
      {r.valueDate && (
        <p>
          {t('Value date', 'Date de valeur')} {date(r.valueDate)} · {r.reference}
        </p>
      )}
      {r.advice && (
        <a className="btn btn-secondary" href={path + '/' + r.id + '/advice.pdf'}>
          {t('Remittance advice', 'Avis de règlement')} · {r.advice} (PDF)
        </a>
      )}
    </details>
  );
}

export function TransferDesk({ data, reg, reload, selected }: Props) {
  const t = useText(),
    labels = useLabels(),
    { toast } = useToast(),
    { money, decimal, parseMoney } = useLocale();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [kind, setKind] = useState<TransferKind>('remittance');
  const [insurerId, setInsurer] = useState(data.policies.find(p => p.id === selected)?.insurerId ?? '');
  const [amounts, setAmounts] = useState<Record<string, string>>(() => {
    const b = reg.balances.find(b => b.policyId === selected);
    return b?.insurerMinor && b.beneficiary ? { [selected]: decimal(b.insurerMinor, 'NGN') } : {};
  });
  const [quote, setQuote] = useState<TransferPreview>();
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const office = kind === 'transfer';
  const allocations = Object.entries(amounts).map(([policyId, value]) => ({ policyId, amountMinor: parseMoney(value, 'NGN') }));
  const clear = () => {
    setQuote(undefined);
    setAmounts({});
    setError('');
  };
  const options = data.insurers.filter(i => reg.balances.some(b => data.policies.find(p => p.id === b.policyId)?.insurerId === i.id));
  const insurer = options.find(i => i.id === insurerId) ?? options[0];
  const balances = reg.balances.filter(b => data.policies.find(p => p.id === b.policyId)?.insurerId === insurer?.id);
  async function submit(input: object, preview = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const base = { ...input, setupRevision: data.setupRevision };
      const key = JSON.stringify(base);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      const parsed = preview ? transferPreviewSchema.safeParse(base) : transferCommandSchema.safeParse({ ...base, requestId: retry.current.requestId });
      if (!parsed.success)
        throw new Error(t('Check the allocations, amounts and required evidence.', 'Vérifiez les affectations, montants et justificatifs requis.'));
      const options = { method: 'POST', body: JSON.stringify(parsed.data) };
      if (preview) setQuote(await apiFetch<TransferPreview>(path + '/preview', options));
      else {
        await apiFetch(path, options);
        retry.current = null;
        clear();
        await reload();
        toast(t('Saved', 'Enregistré'));
      }
    } catch (e) {
      setQuote(undefined);
      setError(e instanceof Error ? e.message : t('Unable to save.', 'Enregistrement impossible.'));
      await reload();
    } finally {
      setBusy(false);
    }
  }
  const queue = reg.requests.filter(r => ['pending', 'approved', 'uncertain'].includes(r.status));
  const history = reg.requests.filter(r => !queue.includes(r));
  return (
    <fieldset className="br-body" disabled={busy}>
      {error && (
        <p role="alert" className="br-error">
          {error}
        </p>
      )}
      <p className="muted">
        {t(
          'Record payments made at the bank. This screen never sends money.',
          'Consignez les paiements effectués à la banque. Cet écran n’envoie jamais de fonds.',
        )}
      </p>
      {reg.canRequest && (
        <section className="sblock">
          <div className="br-actions">
            {(['remittance', 'transfer'] as const).map(k => (
              <button
                key={k}
                className={'btn ' + (k === kind ? 'btn-primary' : 'btn-secondary')}
                aria-pressed={k === kind}
                onClick={() => {
                  clear();
                  setKind(k);
                }}
              >
                {labels[k]}
              </button>
            ))}
          </div>
          {!insurer ? (
            <p>{t('No allocated premium yet.', 'Aucune prime affectée.')}</p>
          ) : (
            <>
              <label className="field">
                {t('Insurer', 'Assureur')}
                <select
                  className="input"
                  value={insurer.id}
                  onChange={e => {
                    setInsurer(e.target.value);
                    clear();
                  }}
                >
                  {options.map(i => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </label>
              {!office && (
                <p>
                  {balances[0]?.beneficiary ??
                    t('Add a beneficiary under Insurers before requesting a payment.', 'Ajoutez un bénéficiaire dans Assureurs avant toute demande.')}
                </p>
              )}
              <p className="muted">
                {office
                  ? t('Choose one placement with earned, undisputed commission.', 'Choisissez une police dont la commission est acquise et non contestée.')
                  : t(
                      'Select one or more policies. Edit each amount for a partial payment.',
                      'Sélectionnez une ou plusieurs polices. Modifiez les montants pour un règlement partiel.',
                    )}
              </p>
              <form
                onSubmit={e => {
                  e.preventDefault();
                  void submit({ kind, allocations }, true);
                }}
              >
                {balances.map(b => {
                  const p = data.policies.find(p => p.id === b.policyId)!;
                  const available = office ? b.officeMinor : b.insurerMinor,
                    reserved = office ? b.reservedOfficeMinor : b.reservedInsurerMinor;
                  const id = p.id,
                    checked = id in amounts;
                  return (
                    <div className="br-change br-grid" key={id}>
                      <label>
                        <input
                          type={office ? 'radio' : 'checkbox'}
                          name="allocation"
                          checked={checked}
                          disabled={!available || (!office && !b.beneficiary)}
                          onChange={e => {
                            setQuote(undefined);
                            const next = office ? ({} as Record<string, string>) : { ...amounts };
                            if (e.target.checked) next[id] = decimal(available, 'NGN');
                            else delete next[id];
                            setAmounts(next);
                          }}
                        />{' '}
                        <strong>{p.customer}</strong>
                        <br />
                        {p.policyNumber ?? p.reference}
                      </label>
                      <div>
                        {t('Available', 'Disponible')} <strong>{money(available, 'NGN')}</strong>
                        <br />
                        {t('Reserved', 'Réservé')} {money(reserved, 'NGN')}
                        {b.held && <p className="br-urgent">{t('Commission on hold', 'Commission suspendue')}</p>}
                      </div>
                      {checked && (
                        <label className="field">
                          {t('Amount (NGN)', 'Montant (NGN)')}
                          <input
                            className="input"
                            required
                            inputMode="decimal"
                            value={amounts[id]}
                            onChange={e => {
                              setQuote(undefined);
                              setAmounts({ ...amounts, [id]: e.target.value });
                            }}
                          />
                        </label>
                      )}
                    </div>
                  );
                })}
                <button className="btn btn-secondary" disabled={!allocations.length}>
                  {t('Preview payment', 'Aperçu du paiement')}
                </button>
              </form>
              {quote && (
                <>
                  <Summary plan={quote} />
                  <p>{t('A different staff member must approve within 24 hours.', 'Un autre membre doit approuver sous 24 heures.')}</p>
                  <button
                    className="btn btn-primary"
                    onClick={() => void submit({ action: 'request', revision: 0, kind, allocations, fingerprint: quote.fingerprint })}
                  >
                    {t('Request approval', 'Demander une approbation')}
                  </button>
                </>
              )}
            </>
          )}
        </section>
      )}
      {[queue, history].map((group, index) => (
        <section key={index} className="sblock">
          <h2>
            {index ? t('Payment history', 'Historique des paiements') : t('Open requests', 'Demandes en cours')} · {group.length}
          </h2>
          {!group.length && <p className="muted">{t('No payments here.', 'Aucun paiement.')}</p>}
          {group.map(r => (
            <Payment key={r.id + r.revision} row={r} reg={reg} submit={submit} />
          ))}
        </section>
      ))}
    </fieldset>
  );
}
