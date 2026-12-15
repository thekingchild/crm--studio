import { Download } from 'lucide-react';
import { collectionTotals, type CollectionView, type InsurancePolicy, type PolicyRegister } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { Field, fields, useText } from './PolicyFields.js';

type Props = { data: PolicyRegister; policy?: InsurancePolicy; collect: (input: object) => void; openPolicy?: (id: string) => void };

export function collectionLabel(data: PolicyRegister, policy: InsurancePolicy, t: ReturnType<typeof useText>) {
  const totals = collectionTotals(data.collections, policy.id);
  if (data.cancelled.includes(policy.id)) return t('Cancelled', 'Annulée');
  if (data.pendingCorrections.includes(policy.id)) return t('Under review', 'En cours de contrôle');
  if (totals.received === policy.premiumMinor) return t('Paid', 'Payée');
  if (totals.pending) return t('Proof pending', 'Justificatif en attente');
  return totals.received ? t('Partly paid', 'Paiement partiel') : t('Unpaid', 'Impayée');
}

export function Collections({ data, policy, collect, openPolicy }: Props) {
  const t = useText();
  const { money, parseMoney } = useLocale();
  const rows = policy ? data.collections.filter(c => c.policyId === policy.id) : data.collections;
  const totals = policy ? collectionTotals(rows, policy.id) : null;
  return (
    <section className="sblock">
      <h2>{t('Receipts and notices', 'Encaissements et avis')}</h2>
      {policy && totals ? (
        <p>
          {t('Verified premium', 'Prime vérifiée')} · <strong>{money(totals.received, 'NGN')}</strong> · {t('Outstanding', 'Solde')} ·{' '}
          <strong>{money(policy.premiumMinor - totals.received, 'NGN')}</strong>
        </p>
      ) : (
        <p className="muted">
          {t(
            'Open a placement to record its premium. Record unidentified transfers here until matched.',
            'Ouvrez un placement pour enregistrer une prime. Conservez ici les virements non identifiés.',
          )}
        </p>
      )}
      {(policy
        ? !data.cancelled.includes(policy.id) && !data.pendingCorrections.includes(policy.id) && (data.canDocument || data.canVerify)
        : data.canVerify) && (
        <details key={rows.length} className="br-proof">
          <summary>
            {policy ? t('Record payment proof', 'Enregistrer un justificatif') : t('Record unmatched deposit', 'Enregistrer un dépôt non affecté')}
          </summary>
          <p>
            {t(
              'Proof stays pending until the Client Bank entry is verified. Use a private file reference.',
              'Le justificatif reste en attente de vérification bancaire. Utilisez une référence de fichier privée.',
            )}
          </p>
          <form
            onSubmit={e => {
              const v = fields(e);
              collect({
                action: 'recordProof',
                revision: 0,
                placement: policy ? { policyId: policy.id, policyRevision: policy.revision } : null,
                bank: {
                  amountMinor: parseMoney(v('amount'), 'NGN'),
                  reference: v('reference'),
                  proof: v('proof'),
                  valueDate: v('valueDate'),
                  timing: {
                    receivedAt: new Date(v('receivedAt')).toISOString(),
                    coverEffectiveOn: v('effective') || null,
                    coverDueOn: v('dueOn') || null,
                    holidays: v('holidays')
                      .split(/[,\s]+/)
                      .filter(Boolean),
                  },
                },
              });
            }}
          >
            <div className="br-grid">
              <Field name="amount" type="decimal" label={t('Amount received (NGN)', 'Montant reçu (NGN)')} />
              <Field name="receivedAt" type="datetime-local" label={t('Actual receipt (local time)', 'Réception (heure locale)')} />
              <Field name="valueDate" type="date" label={t('Bank value date', 'Date de valeur bancaire')} />
              <Field name="reference" label={t('Bank reference', 'Référence bancaire')} />
              <Field name="proof" label={t('Proof reference', 'Référence du justificatif')} />
            </div>
            <p className="muted">
              {t(
                'Enter known cover dates only. The payment due date is separate.',
                'Indiquez les dates de couverture connues. L’échéance de paiement est distincte.',
              )}
            </p>
            <div className="br-grid">
              <Field name="effective" optional type="date" label={t('Cover effective date', 'Prise d’effet de la couverture')} />
              <Field name="dueOn" optional type="date" label={t('Cover due date', 'Échéance de couverture')} />
              <Field name="holidays" optional label={t('Holidays (YYYY-MM-DD, comma separated)', 'Jours fériés (AAAA-MM-JJ, séparés par virgules)')} />
            </div>
            <button className="btn btn-primary">{t('Save pending proof', 'Enregistrer en attente')}</button>
          </form>
        </details>
      )}
      {!rows.length && <p className="muted">{t('No receipts recorded.', 'Aucun encaissement enregistré.')}</p>}
      {rows.map(row => (
        <Receipt
          key={row.id + row.revision}
          data={data}
          policy={policy ?? data.policies.find(p => p.id === row.policyId)}
          collect={collect}
          row={row}
          openPolicy={openPolicy}
        />
      ))}
    </section>
  );
}

function Receipt({ data, policy, collect, openPolicy, row: r }: Props & { row: CollectionView }) {
  const t = useText();
  const { money, date, locale } = useLocale();
  const when = (iso: string) => new Date(iso).toLocaleString(locale);
  const labels = {
    pending: t('Awaiting bank verification', 'Vérification bancaire attendue'),
    unmatched: t('Unmatched funds', 'Fonds non affectés'),
    reviewOnly: t('Held for review', 'En attente de contrôle'),
    prepared: t('Notice prepared', 'Avis préparé'),
    review: t('Notice reviewed', 'Avis vérifié'),
    dispatch: t('Dispatched', 'Envoyé'),
    failed: t('Delivery failed', 'Échec de remise'),
    delivered: t('Delivery confirmed', 'Remise confirmée'),
  };
  const d = r.deadlines;
  const base = { collectionId: r.id, revision: r.revision };
  const url = '/api/v1/brokerage/collections/' + r.id;
  const recipients = data.insurers.find(i => i.id === policy?.insurerId)?.recipients ?? [];
  const issued = data.policies.filter(p => p.notes.length && !data.cancelled.includes(p.id) && !data.pendingCorrections.includes(p.id));
  if (r.reversed)
    return (
      <article className="br-receipt">
        <strong>
          {r.receipt} · {money(r.amountMinor, 'NGN')}
        </strong>
        <p>
          {t('Reversed entry', 'Écriture contrepassée')} · {date(r.valueDate)}
        </p>
      </article>
    );
  return (
    <article className="br-receipt">
      <div className="br-actions">
        <strong>
          {money(r.amountMinor, 'NGN')} · {r.receipt ?? r.reference ?? date(r.valueDate)}
        </strong>
        <span className={r.escalated ? 'br-urgent' : 'muted'}>{labels[r.state]}</span>
        {openPolicy && policy && (
          <button className="btn btn-secondary btn-sm" onClick={() => openPolicy(policy.id)}>
            {policy.customer} · {policy.policyNumber ?? policy.reference}
          </button>
        )}
      </div>
      <p>
        {t('Received', 'Reçu')} {when(r.timing.receivedAt)} · {t('Value date', 'Date de valeur')} {date(r.valueDate)}
        {r.verifiedAt && (
          <>
            {' '}
            · {t('Verified', 'Vérifié')} {when(r.verifiedAt)}
          </>
        )}
      </p>
      {r.proof && (
        <p className="muted">
          {t('Bank reference', 'Référence bancaire')} · {r.reference} · {r.proof} {r.verification && ' · ' + r.verification}
        </p>
      )}
      {r.verifiedAt && (
        <p>
          {t('Allocated', 'Affecté')} · {money(r.allocatedMinor, 'NGN')}
          {r.reviewMinor > 0 && (
            <strong className="br-urgent">
              {' '}
              · {t('Restricted review', 'Fonds bloqués')} {money(r.reviewMinor, 'NGN')}
            </strong>
          )}
        </p>
      )}
      {r.escalated && (
        <p className="br-urgent" role="status">
          {t('Escalated to', 'Signalé à')} {r.escalateTo}
        </p>
      )}
      {r.state !== 'reviewOnly' && (
        <>
          <dl className="br-grid">
            <div>
              <dt>{t('Notice due · 48 hours', 'Avis sous 48 heures')}</dt>
              <dd>{when(d.noticeDueAt)}</dd>
            </div>
            <div>
              <dt>{t('20 working days', '20 jours ouvrables')}</dt>
              <dd>{date(d.working)}</dd>
            </div>
            <div>
              <dt>{t('30 calendar days', '30 jours calendaires')}</dt>
              <dd>{date(d.calendar)}</dd>
            </div>
          </dl>
          <p className={r.remittanceAlert ? 'br-urgent' : 'muted'}>
            {r.insurerSettled ? (
              t('Allocated premium settled', 'Prime affectée réglée')
            ) : (
              <>
                {t('Remittance alert', 'Alerte de reversement')} · {date(d.alertOn)}
              </>
            )}{' '}
            · {t('Owner', 'Responsable')} · {r.owner}
          </p>
          <p className="muted">
            {t('Provisional dates from', 'Dates provisoires à partir du')} {date(d.anchor)} ({d.timezone}).{' '}
            {d.missingCoverDates && t('Check missing cover dates.', 'Vérifiez les dates de couverture manquantes.')}
          </p>
          <details>
            <summary>{t('Deadline inputs', 'Données de calcul des délais')}</summary>
            <p>
              {t('Cover effective date', 'Prise d’effet de la couverture')} · {r.timing.coverEffectiveOn ? date(r.timing.coverEffectiveOn) : '—'}
              <br />
              {t('Cover due date', 'Échéance de couverture')} · {r.timing.coverDueOn ? date(r.timing.coverDueOn) : '—'}
              <br />
              {t('Holidays', 'Jours fériés')} · {r.timing.holidays.map(day => date(day)).join(', ') || '—'}
            </p>
          </details>
          {(r.missed || r.lateVerification) && (
            <p className="br-urgent">
              {r.lateVerification && t('Late verification. ', 'Vérification tardive. ')}
              {r.missed && t('Notice deadline missed.', 'Délai de notification dépassé.')}
            </p>
          )}
        </>
      )}
      {r.state === 'pending' && data.canVerify && (
        <form className="br-evidence" onSubmit={e => collect({ ...base, action: 'verify', verification: fields(e)('verification') })}>
          <Field name="verification" label={t('Verified statement reference', 'Référence du relevé vérifié')} />
          <button className="btn btn-primary">{t('Confirm Client Bank value', 'Confirmer le crédit en banque client')}</button>
        </form>
      )}
      {r.state === 'unmatched' &&
        data.canVerify &&
        (issued.length ? (
          <form
            className="br-evidence"
            onSubmit={e => {
              const policyId = fields(e)('policy');
              const p = issued.find(p => p.id === policyId);
              if (p) collect({ ...base, action: 'allocate', policyId: p.id, policyRevision: p.revision });
            }}
          >
            <Field name="policy" label={t('Match debit note', 'Associer une note de débit')}>
              {issued.map(p => (
                <option key={p.id} value={p.id}>
                  {p.customer} · {p.notes.at(-1)?.number} · {p.insurer}
                </option>
              ))}
            </Field>
            <button className="btn btn-secondary">{t('Allocate deposit', 'Affecter le dépôt')}</button>
          </form>
        ) : (
          <p>{t('Issue a debit note before matching.', 'Émettez une note avant affectation.')}</p>
        ))}
      <div className="br-actions">
        {r.receipt && data.canDocument && (
          <a className="btn btn-secondary" href={url + '/receipt.pdf'}>
            <Download size={14} />
            {r.receipt} · {t('Client receipt', 'Reçu client')}
          </a>
        )}
        {r.credit && data.canNotify && (
          <a className="btn btn-secondary" href={url + '/notice.pdf'}>
            <Download size={14} />
            {r.credit} · {r.state === 'prepared' ? t('Review draft', 'Vérifier le brouillon') : t('Credit note and notice', 'Note de crédit et avis')}
          </a>
        )}
      </div>
      {r.credit && data.canNotify && (
        <>
          {r.log.map((entry, i) => (
            <div key={i} className="br-change">
              {labels[entry.action]} · {when(entry.at)} · {entry.recipient} {entry.channel} {entry.evidence}
            </div>
          ))}
          {r.state !== 'delivered' && (
            <p className="muted">
              {t(
                'Review the PDF and log actual delivery manually. No message or money is sent.',
                'Vérifiez le PDF et consignez la remise. Aucun envoi ni virement automatique.',
              )}
            </p>
          )}
          {['prepared', 'review', 'failed'].includes(r.state) && (
            <form className="br-evidence" onSubmit={e => collect({ ...base, action: 'review', recipientId: fields(e)('recipient') })}>
              <Field name="recipient" label={t('Authorised recipient', 'Destinataire autorisé')}>
                {recipients.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.email}
                  </option>
                ))}
              </Field>
              <button className="btn btn-secondary">{t('Confirm notice review', 'Confirmer la vérification')}</button>
            </form>
          )}
          {['review', 'failed', 'dispatch'].includes(r.state) && (
            <form
              onSubmit={e => {
                const v = fields(e);
                const action = r.state === 'dispatch' ? v('outcome') : 'dispatch';
                collect({
                  ...base,
                  action,
                  at: v('at') ? new Date(v('at')).toISOString() : new Date().toISOString(),
                  evidence: v('evidence'),
                  ...(action === 'dispatch' ? { channel: v('channel') } : {}),
                });
              }}
            >
              <div className="br-grid">
                {r.state === 'dispatch' ? (
                  <Field name="outcome" label={t('Delivery outcome', 'Résultat de la remise')}>
                    <option value="failed">{labels.failed}</option>
                    <option value="delivered">{labels.delivered}</option>
                  </Field>
                ) : (
                  <Field name="channel" label={t('Dispatch channel', 'Mode d’envoi')}>
                    <option value="email">{t('Email', 'Courriel')}</option>
                    <option value="hand">{t('By hand', 'En main propre')}</option>
                    <option value="courier">{t('Courier', 'Coursier')}</option>
                  </Field>
                )}
                <Field type="datetime-local" optional name="at" label={t('Local time (blank for now)', 'Heure locale (vide pour maintenant)')} />
                <Field name="evidence" label={t('Delivery log evidence', 'Preuve d’envoi ou de remise')} />
              </div>
              <button className="btn btn-primary">
                {r.state === 'dispatch' ? t('Record outcome', 'Consigner le résultat') : t('Record dispatch', 'Consigner l’envoi')}
              </button>
            </form>
          )}
        </>
      )}
    </article>
  );
}
