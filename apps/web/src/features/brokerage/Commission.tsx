import { useRef, useState } from 'react';
import {
  collectionTotals,
  commissionCommandSchema,
  commissionPreviewSchema,
  type CommissionAmounts,
  type CommissionPreview,
  type CommissionRegister,
  type CommissionRule,
  type InsurancePolicy,
  type PolicyCommission,
  type PolicyRegister,
} from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { Field, fields, useText } from './PolicyFields.js';

const path = '/api/v1/brokerage/commissions';
type Props = { data: PolicyRegister; reg: CommissionRegister; reload: () => Promise<unknown> };
function useCommand({ data, reload }: Props) {
  const t = useText(),
    { toast } = useToast();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  async function send(input: object, preview = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const base = { ...input, setupRevision: data.setupRevision };
      const key = JSON.stringify(base);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      const parsed = preview ? commissionPreviewSchema.safeParse(base) : commissionCommandSchema.safeParse({ ...base, requestId: retry.current.requestId });
      if (!parsed.success)
        throw new Error(
          t(
            'Check the dates, evidence and rates. Use zero VAT only with no VAT.',
            'Vérifiez les dates, justificatifs et taux. Saisissez zéro uniquement en l’absence de TVA.',
          ),
        );
      const options = { method: 'POST', body: JSON.stringify(parsed.data) };
      if (preview) return await apiFetch<CommissionPreview>(path + '/preview', options);
      await apiFetch(path, options);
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
  return { send, busy, error };
}
function vatNames(t: ReturnType<typeof useText>) {
  return {
    none: t('No VAT', 'Sans TVA'),
    inclusive: t('VAT included', 'TVA incluse'),
    separate: t('VAT billed separately', 'TVA facturée séparément'),
    retained: t('Exclusive VAT · authorised deduction', 'TVA en sus · déduction autorisée'),
  };
}
function Rule({ rule: r }: { rule: CommissionRule }) {
  const t = useText(),
    { date, decimal } = useLocale();
  const percent = (n: number) => decimal(n, 'NGN') + '%';
  return (
    <>
      <p>
        {date(r.effectiveFrom)} – {date(r.expiresOn)} · {vatNames(t)[r.vat]} {percent(r.vatBps)} · {t('Withholding on income', 'Retenue sur revenu')}{' '}
        {percent(r.withholdingBps)} · {t('Levy', 'Prélèvement')} {percent(r.levyBps)} ({r.levyBase === 'fee' ? t('fee', 'commission') : t('income', 'revenu')})
        · {r.rounding === 'half-up' ? t('Half up', 'Demi supérieur') : t('Half even', 'Demi au pair')}
      </p>
      <p className="muted">{r.source}</p>
    </>
  );
}

export function CommissionDesk(props: Props & { openPolicy: (id: string) => void }) {
  const { reg, data, openPolicy } = props;
  const t = useText(),
    { parseMoney, money, date } = useLocale();
  const { session } = useAuth();
  const { send, busy, error } = useCommand(props);
  const pending = reg.rules.at(-1)?.status === 'pending' ? reg.rules.at(-1) : undefined;
  const current = reg.rules.find(r => r.version === reg.current);
  const exceptions = reg.policies.filter(p => p.held || !current || reg.expiring);
  return (
    <fieldset className="br-body" disabled={busy}>
      {error && (
        <p className="br-error" role="alert">
          {error}
        </p>
      )}
      <section className="sblock">
        <h2>{t('Commission review', 'Contrôle des commissions')}</h2>
        {!current ? (
          <p className="br-urgent">
            {t('No approved rule applies today. Recognition is paused.', 'Aucune règle approuvée en vigueur. Comptabilisation suspendue.')}
          </p>
        ) : (
          <>
            <strong>
              {t('Active rule', 'Règle active')} · v{current.version}
            </strong>
            <Rule rule={current.rule} />
            {reg.expiring && <p className="br-urgent">{t('Rule expires within 30 days.', 'La règle expire dans les 30 prochains jours.')}</p>}
          </>
        )}
        {reg.canRecognise && (
          <>
            <h3>
              {t('Exceptions', 'Exceptions')} · {exceptions.length}
            </h3>
            {exceptions.map(s => {
              const p = data.policies.find(p => p.id === s.policyId)!;
              return (
                <button key={s.policyId} className="br-policy-row" onClick={() => openPolicy(p.id)}>
                  <strong>{p.customer}</strong>
                  <span>{p.policyNumber ?? p.reference}</span>
                  <span className="br-urgent">
                    {s.held ? t('Disputed', 'Litige') : !current ? t('Missing rule', 'Règle manquante') : t('Expiring rule', 'Expiration proche')}
                  </span>
                  <span>
                    {money(collectionTotals(data.collections, p.id).received, 'NGN')}
                    <small>{t('Verified', 'Vérifié')}</small>
                  </span>
                </button>
              );
            })}
          </>
        )}
      </section>
      <section className="sblock">
        <h2>{t('Brokerage tax rules', 'Règles fiscales du courtage')}</h2>
        <p className="muted">
          {t(
            'A different reviewer must approve each version. New terms apply to future postings only.',
            'Chaque version exige un autre approbateur. Les nouvelles conditions concernent les écritures à venir.',
          )}
        </p>
        {pending ? (
          <div className="br-terms">
            <strong>
              {t('Awaiting review', 'En attente de contrôle')} · v{pending.version}
            </strong>
            <Rule rule={pending.rule} />
            {reg.canReview && pending.proposedBy !== session?.user.id && (
              <form
                onSubmit={e => {
                  const v = fields(e);
                  void send({ action: v('decision'), reason: v('reason'), revision: reg.revision });
                }}
              >
                <div className="br-grid">
                  <Field name="decision" label={t('Decision', 'Décision')}>
                    <option value="approve">{t('Approve', 'Approuver')}</option>
                    <option value="reject">{t('Reject', 'Refuser')}</option>
                  </Field>
                  <Field name="reason" label={t('Review evidence', 'Justificatif du contrôle')} />
                </div>
                <button className="btn btn-primary">{t('Record review', 'Consigner le contrôle')}</button>
              </form>
            )}
          </div>
        ) : (
          reg.canRecognise && (
            <details open={!current}>
              <summary>{t('Propose a rule', 'Proposer une règle')}</summary>
              <form
                onSubmit={e => {
                  const v = fields(e);
                  void send({
                    action: 'propose',
                    revision: reg.revision,
                    rule: {
                      effectiveFrom: v('from'),
                      expiresOn: v('expires'),
                      source: v('source'),
                      rounding: v('rounding'),
                      vat: v('vat'),
                      vatBps: parseMoney(v('vatRate'), 'NGN'),
                      withholdingBps: parseMoney(v('wht'), 'NGN'),
                      levyBps: parseMoney(v('levy'), 'NGN'),
                      levyBase: v('levyBase'),
                    },
                  });
                }}
              >
                <div className="br-grid">
                  <Field name="from" type="date" label={t('Effective from', 'En vigueur le')} />
                  <Field name="expires" type="date" label={t('Expires on', 'Expire le')} />
                  <Field name="rounding" label={t('Rounding', 'Arrondi')}>
                    <option value="half-up">{t('Half up', 'Demi supérieur')}</option>
                    <option value="half-even">{t('Half even', 'Demi au pair')}</option>
                  </Field>
                  <Field name="vat" label={t('VAT treatment', 'Traitement TVA')}>
                    {Object.entries(vatNames(t)).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </Field>
                  <Field name="vatRate" type="decimal" label={t('VAT (%)', 'TVA (%)')} />
                  <Field name="wht" type="decimal" label={t('Withholding on income (%)', 'Retenue sur revenu (%)')} />
                  <Field name="levy" type="decimal" label={t('Annual levy (%)', 'Prélèvement annuel (%)')} />
                  <Field name="levyBase" label={t('Levy base', 'Assiette')}>
                    <option value="income">{t('Commission income', 'Revenu de commission')}</option>
                    <option value="fee">{t('Agreed fee', 'Commission convenue')}</option>
                  </Field>
                </div>
                <Field name="source" label={t('Source and authority for deductions', 'Source et autorisation des déductions')} />
                <button className="btn btn-primary">{t('Submit for review', 'Soumettre au contrôle')}</button>
              </form>
            </details>
          )
        )}
        {!!reg.rules.length && (
          <details>
            <summary>{t('Rule history', 'Historique des règles')}</summary>
            {[...reg.rules].reverse().map(r => (
              <div className="br-change" key={r.version}>
                <strong>
                  v{r.version} ·{' '}
                  {r.status === 'pending' ? t('Pending', 'En attente') : r.status === 'approved' ? t('Approved', 'Approuvée') : t('Rejected', 'Refusée')}
                </strong>
                <Rule rule={r.rule} />
                {r.reviewedOn && (
                  <p>
                    {date(r.reviewedOn)} · {r.reason}
                  </p>
                )}
              </div>
            ))}
          </details>
        )}
      </section>
      {reg.canRecognise && (
        <section className="sblock">
          <h2>{t('Annual levy schedule', 'Échéancier du prélèvement annuel')}</h2>
          <p className="muted">
            {t(
              'Recognised amounts in your policy scope, grouped by calendar year and rule. No payment is initiated.',
              'Montants comptabilisés sur vos polices, par année civile et règle. Aucun paiement déclenché.',
            )}
          </p>
          {!reg.schedule.length && <p>{t('No commission recorded.', 'Aucune commission enregistrée.')}</p>}
          {reg.schedule.map(r => (
            <div className="br-change" key={r.period + '/' + r.ruleVersion}>
              <strong>
                {r.period} · v{r.ruleVersion}
              </strong>{' '}
              · {t('Base', 'Assiette')} {money(r.baseMinor, 'NGN')} · {t('Levy', 'Prélèvement')} {money(r.levyMinor, 'NGN')}
            </div>
          ))}
        </section>
      )}
    </fieldset>
  );
}

function Amounts({ amounts: a }: { amounts: CommissionAmounts }) {
  const t = useText(),
    { money } = useLocale();
  const amounts: [string, number][] = [
    [t('Eligible premium to date', 'Prime admissible cumulée'), a.eligibleMinor],
    [t('Fee earned', 'Commission acquise'), a.feeMinor],
    [t('Gross consideration', 'Contrepartie brute'), a.grossMinor],
    [t('Commission income', 'Revenu de commission'), a.incomeMinor],
    [t('VAT payable', 'TVA due'), a.vatMinor],
    [t('VAT billed separately', 'TVA facturée séparément'), a.separateVatMinor],
    [t('Withholding recoverable', 'Retenue à récupérer'), a.withholdingMinor],
    [t('Due to office', 'Dû au cabinet'), a.deductionMinor],
    [t('Levy for this entry', 'Prélèvement de cette écriture'), a.levyMinor],
  ];
  return (
    <dl className="br-grid br-breakdown">
      {amounts.map(([label, n]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{money(n, 'NGN')}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PolicyEarnings(props: Props & { p: InsurancePolicy; state: PolicyCommission }) {
  const { p, reg, state: s } = props;
  const t = useText(),
    { money, date } = useLocale();
  const { send, error, busy } = useCommand(props);
  const [quote, setQuote] = useState<{ preview: CommissionPreview; input: object }>();
  const current = reg.rules.find(r => r.version === reg.current);
  const base = { policyId: p.id, policyRevision: p.revision, revision: s.revision };
  const messages = {
    correction: t('See the correction and return history.', 'Consultez les retours et corrections.'),
    rule: t('An approved rule is required. Open Commission review.', 'Une règle approuvée est requise. Ouvrez le contrôle des commissions.'),
    risk: t('Record the risk disclosure first.', 'Consignez d’abord la transmission du risque.'),
    receipt: t('Verify a premium receipt first.', 'Vérifiez d’abord un encaissement.'),
    full: t('This agreement requires full payment.', 'Cet accord exige un paiement intégral.'),
    limit: t('No further commission available.', 'Aucune commission supplémentaire disponible.'),
    hold: t('Commission on hold. Resolve the dispute before continuing.', 'Commission bloquée. Résolvez le litige avant de continuer.'),
  };
  return (
    <section className="sblock">
      <h2>{t('Commission', 'Commission')}</h2>
      <dl className="br-grid">
        <div>
          <dt>{t('Expected', 'Prévue')}</dt>
          <dd>{money(s.expectedMinor, 'NGN')}</dd>
        </div>
        <div>
          <dt>{t('Earned', 'Acquise')}</dt>
          <dd>{money(s.earnedMinor, 'NGN')}</dd>
        </div>
        <div>
          <dt>{t('Reserved for transfer', 'Réservé au transfert')}</dt>
          <dd>{money(s.reservedMinor, 'NGN')}</dd>
        </div>
        <div>
          <dt>{t('Transferred', 'Transféré')}</dt>
          <dd>{money(s.transferredMinor, 'NGN')}</dd>
        </div>
        <div>
          <dt>{t('Available for transfer', 'Disponible au transfert')}</dt>
          <dd>{money(s.availableMinor, 'NGN')}</dd>
        </div>
      </dl>
      <p className="muted">
        {t('Recognition does not move bank funds.', 'La comptabilisation ne déplace aucun fonds.')}{' '}
        {p.agreement.partialCommission ? t('Pro rata', 'Au prorata') : t('Full receipt required', 'Paiement intégral requis')}
      </p>
      <fieldset className="br-body" disabled={busy}>
        {error && <p role="alert">{error}</p>}
        {s.issue ? (
          <p className={s.held ? 'br-urgent' : 'muted'}>{messages[s.issue]}</p>
        ) : (
          current && (
            <>
              <strong>
                {t('Agreement', 'Accord')} v{p.agreementVersion} · {t('Rule', 'Règle')} v{current.version}
              </strong>
              <Rule rule={current.rule} />
              <form
                onChange={() => setQuote(undefined)}
                onSubmit={async e => {
                  const v = fields(e);
                  const input = {
                    ...base,
                    placement: v('placementProof'),
                    entitlement: v('entitlement'),
                    ...(v('payer') || v('certificate') ? { withholding: { payer: v('payer'), certificate: v('certificate') } } : {}),
                  };
                  const preview = await send(input, true);
                  setQuote(preview ? { preview, input } : undefined);
                }}
              >
                <div className="br-grid">
                  <Field name="placementProof" label={t('Placement confirmation', 'Confirmation de placement')} />
                  <Field name="entitlement" label={t('Entitlement evidence', 'Preuve du droit à commission')} />
                  {!!current.rule.withholdingBps && (
                    <>
                      <Field name="payer" optional label={t('Withholding payer', 'Payeur de la retenue')} />
                      <Field name="certificate" optional label={t('Certificate reference', 'Référence du certificat')} />
                    </>
                  )}
                </div>
                {!!current.rule.withholdingBps && (
                  <p className="muted">
                    {t(
                      'Record the payer and certificate for any withholding above zero.',
                      'Indiquez le payeur et le certificat pour toute retenue supérieure à zéro.',
                    )}
                  </p>
                )}
                <button className="btn btn-secondary">{t('Preview commission', 'Aperçu de la commission')}</button>
              </form>
              {quote && (
                <div className="br-terms">
                  <strong>
                    {t('Accountant preview', 'Aperçu comptable')} · {date(quote.preview.postingDate)}
                  </strong>
                  <Amounts amounts={quote.preview.amounts} />
                  <p>
                    {t('Remaining insurer payable', 'Solde dû à l’assureur')} · {money(quote.preview.payableMinor, 'NGN')}
                  </p>
                  <button className="btn btn-primary" onClick={() => void send({ ...quote.input, action: 'recognise', token: quote.preview.token })}>
                    {t('Post both books', 'Comptabiliser dans les deux registres')}
                  </button>
                </div>
              )}
            </>
          )
        )}
        {s.issue !== 'correction' && (
          <details open={s.held}>
            <summary>{s.held ? t('Resolve dispute', 'Résoudre le litige') : t('Dispute commission', 'Contester la commission')}</summary>
            <form className="br-evidence" onSubmit={e => void send({ ...base, action: s.held ? 'release' : 'hold', reason: fields(e)('reason') })}>
              <Field name="reason" label={t('Reason and evidence', 'Motif et justificatif')} />
              <button className="btn btn-secondary">{s.held ? t('Release hold', 'Lever le blocage') : t('Place on hold', 'Bloquer')}</button>
            </form>
          </details>
        )}
      </fieldset>
      {s.history.map((h, i) => (
        <p className="br-change" key={i}>
          {date(h.date)} · {h.action === 'hold' ? t('Disputed', 'Litige') : t('Resolved', 'Résolu')} · {h.reason}
        </p>
      ))}
      {s.entries.map(e => (
        <details key={e.eventId}>
          <summary>
            {e.reversed && t('Reversed · ', 'Contrepassée · ')}
            {date(e.date)} · {money(e.amounts.feeMinor, 'NGN')} · {t('Rule', 'Règle')} v{e.amounts.ruleVersion}
          </summary>
          <Amounts amounts={e.amounts} />
          <p>
            {e.placement} · {e.entitlement}
          </p>
          {e.withholding && (
            <p>
              {e.withholding.payer} · {e.withholding.certificate}
            </p>
          )}
          <p className="muted">
            {t('Journal', 'Journal')} · BR-{e.eventId.toUpperCase()}
          </p>
        </details>
      ))}
    </section>
  );
}
