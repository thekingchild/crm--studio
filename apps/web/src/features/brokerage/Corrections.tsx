import { useRef, useState } from 'react';
import { correctionCommandSchema, type CorrectionView, type CorrectionRegister, type InsurancePolicy, type PolicyRegister } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { Field, fields, useText } from './PolicyFields.js';

type Props = { data: PolicyRegister; reg: CorrectionRegister; selected: string; reload: () => Promise<unknown> };
type Send = (input: object) => Promise<void>;
function useLabels() {
  const t = useText();
  return {
    cancel: t('Cancel policy', 'Annuler la police'),
    replace: t('Replace debit note', 'Remplacer la note de débit'),
    reverse: t('Reverse a bookkeeping error', 'Contrepasser une écriture erronée'),
    approve: t('Approve', 'Approuver'),
    reject: t('Reject', 'Refuser'),
    requestRefund: t('Request refund approval', 'Demander l’approbation du remboursement'),
    approveRefund: t('Approve refund', 'Approuver le remboursement'),
    rejectRefund: t('Reject instructions', 'Refuser les instructions'),
    recover: t('Record recovery', 'Enregistrer le recouvrement'),
    refund: t('Confirm client refund', 'Confirmer le remboursement'),
    noDebit: t('No debit confirmed', 'Absence de débit confirmée'),
    pending: t('Awaiting review', 'En attente de contrôle'),
    rejected: t('Rejected', 'Refusé'),
    completed: t('Completed', 'Terminé'),
    recovering: t('Awaiting cleared funds', 'Fonds attendus'),
    funded: t('Funds available', 'Fonds disponibles'),
    reviewRefund: t('Check refund instructions', 'Vérifier les instructions'),
    authorised: t('Refund approved', 'Remboursement autorisé'),
    uncertain: t('Under investigation', 'En cours de vérification'),
    refunded: t('Refunded', 'Remboursé'),
  };
}
function Proposal({ p, reg, send, canIssue }: { p: InsurancePolicy; reg: CorrectionRegister; send: Send; canIssue: boolean }) {
  const t = useText(),
    labels = useLabels(),
    { money, decimal, parseMoney, date } = useLocale();
  const [action, setAction] = useState('cancel');
  const record = reg.policies.find(r => r.policyId === p.id);
  const note = p.notes.at(-1)?.number;
  if (!record || !note) return null;
  const { source, receivedMinor, eventRevision } = record;
  return (
    <form
      onSubmit={e => {
        const v = fields(e);
        void send({
          action,
          revision: 0,
          policyId: p.id,
          policyRevision: p.revision,
          eventRevision,
          reason: v('reason'),
          evidence: v('evidence'),
          postingDate: v('postingDate'),
          ...(action === 'reverse'
            ? { sourceId: source?.id }
            : action === 'replace'
              ? { replaces: note }
              : { amountMinor: receivedMinor ? parseMoney(v('amount'), 'NGN') : 0 }),
        });
      }}
    >
      <div className="br-grid">
        <label className="field">
          {t('Action', 'Opération')}
          <select className="input" value={action} onChange={e => setAction(e.target.value)}>
            <option value="cancel">{labels.cancel}</option>
            {source && <option value="reverse">{labels.reverse}</option>}
            {canIssue && <option value="replace">{labels.replace}</option>}
          </select>
        </label>
        <Field name="postingDate" label={t('Open posting date', 'Date comptable ouverte')} type="date" defaultValue={reg.today} />
        {action === 'cancel' && receivedMinor > 0 && (
          <Field name="amount" label={t('Return premium (NGN)', 'Prime à restituer (NGN)')} type="decimal" defaultValue={decimal(receivedMinor, 'NGN')} />
        )}
      </div>
      {action === 'cancel' && (
        <p className="muted">
          {receivedMinor
            ? t(
                'Enter the agreed return. A partial return leaves the remaining premium allocated.',
                'Saisissez le remboursement convenu. Le solde reste affecté en cas de remboursement partiel.',
              )
            : t('No premium collected. Cancellation creates no refund.', 'Aucune prime encaissée. L’annulation ne génère aucun remboursement.')}
        </p>
      )}
      {action === 'reverse' && source && (
        <div className="br-terms">
          <strong>
            {source.kind} · {date(source.date)} · {money(source.amountMinor, 'NGN')}
          </strong>
          <p>
            {t(
              'Only the latest independent posting can be reversed. This records a bookkeeping correction without refunding the client.',
              'Seule la dernière écriture indépendante peut être contrepassée. Cette correction comptable ne rembourse pas le client.',
            )}
          </p>
        </div>
      )}
      {action === 'replace' && (
        <p>
          {t('Keep the original and issue a new version of', 'Conserver l’original et émettre une nouvelle version de')} {note}
        </p>
      )}
      <div className="br-grid">
        <Field name="reason" label={t('Reason', 'Motif')} />
        <Field name="evidence" label={t('Supporting evidence', 'Justificatif')} />
      </div>
      <button className="btn btn-primary">{t('Submit for review', 'Soumettre au contrôle')}</button>
    </form>
  );
}

function CaseActions({ row: r, reg, send }: { row: CorrectionView; reg: CorrectionRegister; send: Send }) {
  const t = useText(),
    labels = useLabels(),
    { parseMoney, decimal } = useLocale();
  const base = { caseId: r.id, revision: r.revision };
  const [from, setFrom] = useState(r.insurerOutstandingMinor ? 'insurer' : 'office');
  const [outcome, setOutcome] = useState('');
  if (r.canReview) {
    const refund = r.status === 'reviewRefund';
    return (
      <form
        className="br-evidence"
        onSubmit={e => {
          const v = fields(e);
          void send({ ...base, action: v('decision'), reason: v('reason') });
        }}
      >
        <Field name="decision" label={t('Decision', 'Décision')}>
          <option value={refund ? 'approveRefund' : 'approve'}>{refund ? labels.approveRefund : labels.approve}</option>
          <option value={refund ? 'rejectRefund' : 'reject'}>{refund ? labels.rejectRefund : labels.reject}</option>
        </Field>
        <Field name="reason" label={t('Review reason', 'Motif de la décision')} />
        <button className="btn btn-primary">{t('Record decision', 'Enregistrer la décision')}</button>
      </form>
    );
  }
  if (r.status === 'funded' && reg.canRequest)
    return (
      <form
        onSubmit={e => {
          const v = fields(e);
          void send({
            ...base,
            action: 'requestRefund',
            instructions: { bank: v('bank'), accountName: v('accountName'), accountNumber: v('accountNumber') },
            evidence: v('evidence'),
          });
        }}
      >
        <p>
          {t(
            'Verify the client’s instructions independently before requesting a refund.',
            'Vérifiez séparément les instructions du client avant de demander un remboursement.',
          )}
        </p>
        <div className="br-grid">
          <Field name="bank" label={t('Client bank', 'Banque du client')} />
          <Field name="accountName" label={t('Beneficiary', 'Bénéficiaire')} />
          <Field name="accountNumber" label={t('Account number · 10 digits', 'Numéro de compte · 10 chiffres')} />
          <Field name="evidence" label={t('Mandate evidence', 'Justificatif du mandat')} />
        </div>
        <button className="btn btn-primary">{labels.requestRefund}</button>
      </form>
    );
  const recovery = r.status === 'recovering';
  if (!reg.canSettle || (!recovery && r.status !== 'authorised' && r.status !== 'uncertain')) return null;
  return (
    <form
      onSubmit={e => {
        const v = fields(e);
        const bank = { valueDate: v('date'), amountMinor: parseMoney(v('amount'), 'NGN'), reference: v('reference'), proof: v('proof') };
        void send({
          ...base,
          ...(recovery
            ? { action: 'recover', from, bank, officeEvidence: v('officeEvidence') || undefined }
            : outcome === 'refund'
              ? { action: outcome, bank }
              : { action: outcome, evidence: v('evidence') }),
        });
      }}
    >
      {recovery ? (
        <label className="field">
          {t('Funds received from', 'Fonds reçus de')}
          <select className="input" value={from} onChange={e => setFrom(e.target.value)}>
            {!!r.insurerOutstandingMinor && <option value="insurer">{t('Insurer', 'Assureur')}</option>}
            {!!r.officeOutstandingMinor && <option value="office">{t('Office', 'Cabinet')}</option>}
          </select>
        </label>
      ) : (
        <label className="field">
          {t('Bank outcome', 'Résultat bancaire')}
          <select className="input" value={outcome} required onChange={e => setOutcome(e.target.value)}>
            <option value="">—</option>
            <option value="refund">{labels.refund}</option>
            {r.status === 'authorised' && <option value="uncertain">{labels.uncertain}</option>}
            <option value="noDebit">{labels.noDebit}</option>
          </select>
        </label>
      )}
      {recovery || outcome === 'refund' ? (
        <div className="br-grid" key={from}>
          <Field
            name="amount"
            type="decimal"
            label={t('Cleared amount (NGN)', 'Montant compensé (NGN)')}
            defaultValue={decimal(recovery ? (from === 'office' ? r.officeOutstandingMinor : r.insurerOutstandingMinor) : r.amountMinor, 'NGN')}
          />
          <Field name="date" type="date" label={t('Bank value date', 'Date de valeur')} />
          <Field name="reference" label={t('Bank reference', 'Référence bancaire')} />
          <Field name="proof" label={t('Client Bank evidence', 'Justificatif du compte clients')} />
          {recovery && from === 'office' && <Field name="officeEvidence" label={t('Office Bank debit evidence', 'Justificatif du débit du cabinet')} />}
        </div>
      ) : (
        outcome && <Field key={outcome} name="evidence" label={t('Bank findings', 'Constat bancaire')} />
      )}
      {(recovery || outcome) && (
        <button className="btn btn-primary">{recovery ? labels.recover : t('Record bank outcome', 'Enregistrer le résultat bancaire')}</button>
      )}
    </form>
  );
}
function CaseDetails({ row: r, p, reg, send }: { row: CorrectionView; p: InsurancePolicy; reg: CorrectionRegister; send: Send }) {
  const t = useText(),
    labels = useLabels(),
    { money, date, locale } = useLocale();
  const m = (n: number) => money(n, 'NGN');
  const open = !['rejected', 'completed', 'refunded'].includes(r.status);
  return (
    <details className="br-receipt" open={open}>
      <summary>
        {p.customer} · {r.note} · {labels[r.kind]} · {labels[r.status]}
      </summary>
      <p>
        {date(r.postingDate)} · {r.reason}
        {r.evidence && ' · ' + r.evidence}
      </p>
      {r.kind !== 'replace' && (
        <>
          <dl className="br-grid">
            <div>
              <dt>{t('Original amount', 'Montant initial')}</dt>
              <dd>{m(r.originalMinor)}</dd>
            </div>
            <div>
              <dt>{r.kind === 'cancel' ? t('Return premium', 'Prime à restituer') : t('Reversal', 'Contrepassation')}</dt>
              <dd>{m(r.amountMinor)}</dd>
            </div>
            <div>
              <dt>{t('Remaining allocation', 'Affectation restante')}</dt>
              <dd>{m(r.remainingMinor)}</dd>
            </div>
          </dl>
          {r.allocations.map(a => (
            <p className="br-change" key={a.eventId}>
              {date(a.date)} · {a.eventId}
              <br />
              {m(a.originalMinor)} − {m(a.appliedMinor)} = {m(a.remainingMinor)}
            </p>
          ))}
          {r.credits.map(c => (
            <p key={c.eventId}>
              {t('Original rule', 'Règle initiale')} v{c.ruleVersion} · {date(c.date)} · {t('Commission', 'Commission')} {m(c.feeMinor)} · {t('VAT', 'TVA')}{' '}
              {m(c.vatMinor)} · {t('Withholding', 'Retenue')} {m(c.withholdingMinor)} · {t('Levy', 'Prélèvement')} {m(c.levyMinor)}
            </p>
          ))}
          {r.kind === 'cancel' && !!r.amountMinor && (
            <div className="br-terms">
              <strong>{t('Recoveries still needed', 'Recouvrements attendus')}</strong>
              <p>
                {t('Insurer', 'Assureur')} {m(r.insurerOutstandingMinor)} / {m(r.insurerRecoveryMinor)} · {t('Office', 'Cabinet')} {m(r.officeOutstandingMinor)}{' '}
                / {m(r.officeRecoveryMinor)}
              </p>
              {r.beneficiary && (
                <strong>
                  {t('Refund beneficiary', 'Bénéficiaire du remboursement')} · {r.beneficiary}
                </strong>
              )}
              {r.status === 'uncertain' && (
                <p className="br-urgent">
                  {t('Funds remain reserved. Do not repeat the refund.', 'Les fonds restent réservés. Ne répétez pas le remboursement.')}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {r.history.map((h, i) => (
        <div key={i} className="br-change">
          {labels[h.action]} · {h.actor} · {new Date(h.at).toLocaleString(locale)} {i > 0 && h.reason}
          {h.reference && (
            <p>
              {h.from === 'office' ? t('Office', 'Cabinet') : h.from ? t('Insurer', 'Assureur') : t('Client', 'Client')} · {m(h.amountMinor!)} · {date(h.date!)}{' '}
              · {h.reference}
            </p>
          )}
        </div>
      ))}
      <CaseActions row={r} reg={reg} send={send} />
    </details>
  );
}

export function CorrectionDesk({ data, reg, selected, reload }: Props) {
  const t = useText(),
    { toast } = useToast();
  const [id, setId] = useState(selected),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const policies = data.policies.filter(p => p.notes.length);
  const current = policies.find(p => p.id === id);
  const visible = reg.cases.filter(r => !current || r.policyId === id);
  async function send(input: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const base = { ...input, setupRevision: data.setupRevision };
      const key = JSON.stringify(base);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      const parsed = correctionCommandSchema.safeParse({ ...base, requestId: retry.current.requestId });
      if (!parsed.success) throw new Error(t('Check the dates, amounts and required evidence.', 'Vérifiez les dates, montants et justificatifs.'));
      await apiFetch('/api/v1/brokerage/corrections', { method: 'POST', body: JSON.stringify(parsed.data) });
      retry.current = null;
      await reload();
      toast(t('Saved', 'Enregistré'));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Unable to save.', 'Enregistrement impossible.'));
      await reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="br-body">
      {error && (
        <p role="alert" className="br-error">
          {error}
        </p>
      )}
      <section className="sblock">
        <h2>{t('Returns and corrections', 'Retours et corrections')}</h2>
        <p className="muted">
          {t(
            'A separate reviewer must approve each correction and refund. Record only payments made at the bank.',
            'Chaque correction et remboursement exige un contrôle indépendant. Consignez uniquement les paiements effectués à la banque.',
          )}
        </p>
        <label className="field">
          {t('Policy', 'Police')}
          <select
            className="input"
            value={id}
            onChange={e => {
              setId(e.target.value);
              setError('');
            }}
          >
            <option value="">{t('All issued policies', 'Toutes les polices émises')}</option>
            {policies.map(p => (
              <option key={p.id} value={p.id}>
                {p.customer} · {p.notes.at(-1)!.number} · {p.policyNumber ?? p.reference}
              </option>
            ))}
          </select>
        </label>
        {current && reg.canCorrect && !data.pendingCorrections.includes(id) && !data.cancelled.includes(id) && (
          <Proposal key={id + current.revision} p={current} reg={reg} send={send} canIssue={data.canIssue} />
        )}
      </section>
      <section className="sblock">
        <h2>
          {t('Return-premium register', 'Registre des retours de prime')} · {visible.length}
        </h2>
        {!visible.length && <p>{t('No requests for this selection.', 'Aucune demande pour cette sélection.')}</p>}
        {visible.map(r => (
          <CaseDetails key={r.id + r.revision} p={policies.find(p => p.id === r.policyId)!} row={r} reg={reg} send={send} />
        ))}
      </section>
    </fieldset>
  );
}
