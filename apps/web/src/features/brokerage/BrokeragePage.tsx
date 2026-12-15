import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, Download, ShieldCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  brokerageDraftSchema,
  brokerageMissing,
  brokerageSample,
  localDay,
  newBrokerageDraft,
  type BrokerageCommand,
  type BrokerageDraft,
  type BrokerageGrant,
  type BrokerageMember,
  type BrokeragePermission,
  type BrokerageSetup,
} from '@crm-studio/shared';
import { ApiClientError, apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';
import { useLocale } from '../../components/Localization.js';
import { PolicyDesk } from './PolicyDesk.js';
import { Books } from './Books.js';
import './brokerage.css';

function useText() {
  const { locale } = useLocale();
  return (en: string, fr: string) => (locale === 'fr-FR' ? fr : en);
}

export function BrokeragePage({ settings = false }: { settings?: boolean }) {
  const { session } = useAuth();
  const t = useText();
  const access = session?.workspace.brokerage;
  const owner = session?.user.role.key === 'owner';
  const allowed = settings ? owner || access?.permissions.includes('manage') : access && access.status !== 'off' && access.permissions.length > 0;
  const query = useQuery({
    queryKey: ['brokerage', session?.workspace.id, session?.user.id, session?.user.role.id, access?.permissions],
    queryFn: ({ signal }) => apiFetch<BrokerageSetup>('/api/v1/brokerage/setup', { signal }),
    enabled: !!allowed,
    retry: false,
    gcTime: 0,
  });
  const denied = !allowed || (query.error instanceof ApiClientError && [401, 403].includes(query.error.status));
  return (
    <section className={settings ? 'brokerage' : 'brokerage page set-in'}>
      {denied ? (
        <p role="alert">{t('This section is unavailable for your account.', 'Cette section est indisponible pour votre compte.')}</p>
      ) : query.isError ? (
        <p role="alert">
          {t('Setup unavailable.', 'Configuration indisponible.')}{' '}
          <button className="btn btn-secondary" onClick={() => void query.refetch()}>
            {t('Retry', 'Réessayer')}
          </button>
        </p>
      ) : !query.data ? (
        <p role="status">{t('Loading setup…', 'Chargement…')}</p>
      ) : !settings &&
        query.data.status !== 'off' &&
        (query.data.permissions.includes('read') ||
          query.data.permissions.includes('manage') ||
          (query.data.status === 'setup' &&
            query.data.permissions.includes('preview') &&
            (owner || session?.user.role.permissions.includes('customers:read')))) ? (
        <PolicyDesk key={[session?.user.id, session?.user.role.id, query.data.revision].join('/')} access={query.data} />
      ) : (
        <Setup
          key={[session?.user.id, session?.user.role.id, query.data.status, query.data.permissions.join(',')].join('/')}
          owner={owner}
          data={query.data}
          reload={async () => {
            await query.refetch();
            window.dispatchEvent(new Event('staff-access-changed'));
          }}
        />
      )}
    </section>
  );
}

function Setup({ owner, data, reload }: { owner: boolean; data: BrokerageSetup; reload: () => Promise<void> }) {
  const t = useText();
  const { locale, money } = useLocale();
  const { session } = useAuth();
  const { toast } = useToast();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(data.draft ?? newBrokerageDraft());
  const [grants, setGrants] = useState<BrokerageGrant[]>(data.grants ?? []);
  const [version, setVersion] = useState(data.revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const status = {
    off: t('Off', 'Désactivé'),
    setup: t('Setup', 'Configuration'),
    active: t('Active', 'Actif'),
    winding_down: t('Winding down', 'Clôture en cours'),
    archived: t('Archived', 'Archivé'),
  };
  const stages = [
    t('Firm', 'Cabinet'),
    t('Banks', 'Banques'),
    t('Terms', 'Conditions'),
    t('Documents', 'Documents'),
    ...(owner ? [t('Staff', 'Équipe')] : []),
    t('Review', 'Vérification'),
  ];
  const permissions: Record<BrokeragePermission, string> = {
    manage: t('Edit setup', 'Modifier la configuration'),
    preview: t('Preview documents', 'Aperçu des documents'),
    read: t('Read policies', 'Lire les polices'),
    place: t('Place policies', 'Placer les polices'),
    renew: t('Renew policies', 'Renouveler les polices'),
    documents: t('Prepare client documents', 'Préparer les documents client'),
    notify: t('Notify insurers', 'Notifier les assureurs'),
    verify: t('Verify receipts', 'Vérifier les encaissements'),
    reviewRules: t('Review commission rules', 'Vérifier les règles de commission'),
    recognise: t('Recognise commission', 'Comptabiliser les commissions'),
    request: t('Request transfers', 'Demander des virements'),
    approve: t('Review transfers', 'Approuver les virements'),
    settle: t('Record transfers', 'Enregistrer les virements'),
    reconcile: t('Reconcile banks', 'Rapprocher les comptes'),
    correct: t('Correct entries', 'Corriger les écritures'),
    audit: t('View history', 'Voir l’historique'),
    export: t('Export records', 'Exporter les données'),
  };
  const gaps: Record<string, string> = {
    firm: t('Enter the registered firm name.', 'Saisissez la raison sociale.'),
    licence: t('Enter a current licence and expiry date.', 'Indiquez un agrément valide et sa date d’expiration.'),
    currency: t('NGN books are required.', 'La comptabilité doit être en NGN.'),
    clientBank: t('Identify the Client Bank.', 'Identifiez la banque client.'),
    officeBank: t('Identify the Office Bank.', 'Identifiez la banque du cabinet.'),
    ledger: t('Select an existing NGN office account when available.', 'Sélectionnez un compte du cabinet en NGN dès que disponible.'),
    commission: t('Set the commission rate.', 'Indiquez le taux de commission.'),
    tax: t('Complete tax and levy assumptions.', 'Complétez les hypothèses fiscales.'),
    prefixes: t('Choose four distinct prefixes.', 'Choisissez quatre préfixes distincts.'),
    reviewers: t('Choose a requester and a different transfer reviewer.', 'Choisissez un demandeur et un approbateur distincts.'),
    books: t('Preview and set up separate books under Banks.', 'Configurez les deux comptabilités dans Banques.'),
    instructions: t('Add payment instructions for the verified Client Bank.', 'Ajoutez les coordonnées vérifiées de la banque client.'),
    verification: t('Verify both bank accounts separately.', 'Vérifiez les deux comptes séparément.'),
    stale: t('A staff role changed. Review access before saving.', 'Un rôle a changé. Vérifiez les accès.'),
  };
  const missing = brokerageMissing(draft, grants, data.missing?.includes('currency') ? '' : 'NGN', localDay(new Date(), session?.workspace.timezone)).filter(
    k => owner || k !== 'reviewers',
  );
  for (const k of ['stale', 'books', 'verification', 'instructions']) if (data.missing?.includes(k)) missing.push(k);
  const locked = !!data.draft && !data.missing?.includes('books');
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.draft) || JSON.stringify(grants) !== JSON.stringify(data.grants ?? []);
  if (draft.officeAccountId && !data.accounts?.some(a => a.id === draft.officeAccountId)) missing.push('ledger');
  // An in-progress numeric edit can be outside the supported range.
  const parsed = brokerageDraftSchema.safeParse(draft);
  const sample = data.draft ? (parsed.success ? brokerageSample(parsed.data) : undefined) : data.sample;
  const stale = version !== data.revision;
  const patch = (change: Partial<BrokerageDraft>) => setDraft({ ...draft, ...change });
  function toggle(m: BrokerageMember, permission: BrokeragePermission) {
    const prev = grants.find(g => g.userId === m.id)?.permissions ?? [];
    const next = prev.includes(permission) ? prev.filter(p => p !== permission) : [...prev, permission];
    const rest = grants.filter(g => g.userId !== m.id);
    setGrants(next.length ? [...rest, { userId: m.id, roleId: m.roleId, permissions: next }] : rest);
  }
  async function submit(action: BrokerageCommand['action'], details: object = {}) {
    if (busy) return;
    if (
      action === 'cancel' &&
      !window.confirm(
        t(
          'Cancel setup and clear the draft and staff grants? History will remain.',
          'Annuler la configuration et retirer les accès ? L’historique sera conservé.',
        ),
      )
    )
      return;
    if (action === 'save') {
      if (!parsed.success) {
        setError(t('Check dates, rates, bank digits and document prefixes.', 'Vérifiez les dates, taux, chiffres bancaires et préfixes.'));
        return;
      }
      if (
        draft.clientBank.name &&
        draft.clientBank.name.toLowerCase() === draft.officeBank.name.toLowerCase() &&
        draft.clientBank.last4.length === 4 &&
        draft.clientBank.last4 === draft.officeBank.last4
      ) {
        setError(t('Choose different client and office accounts.', 'Choisissez deux comptes distincts.'));
        return;
      }
    }
    const reason = action === 'reopen' ? window.prompt(t('Reason for reopening', 'Motif de réouverture')) : undefined;
    if (action === 'reopen' && !reason?.trim()) return;
    const payload = { ...details, action, revision: version, reason, ...(action === 'save' ? { draft, grants: owner ? grants : undefined } : {}) };
    const key = JSON.stringify(payload);
    if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch<{ revision: number }>('/api/v1/brokerage/setup', {
        method: 'POST',
        body: JSON.stringify({ ...payload, requestId: retry.current.requestId }),
      });
      retry.current = null;
      if (action === 'save' && parsed.success) setDraft(parsed.data);
      setVersion(result.revision);
      await reload();
      toast(action === 'save' ? t('Draft saved', 'Brouillon enregistré') : t('Setup updated', 'Configuration mise à jour'));
    } catch (e) {
      if (e instanceof ApiClientError && [401, 403, 409].includes(e.status)) await reload();
      setError(e instanceof Error ? e.message : t('Save failed. Retry.', 'Échec. Réessayez.'));
    } finally {
      setBusy(false);
    }
  }
  const review = step === stages.length - 1;
  return (
    <>
      <header className="br-head">
        <div className="br-mark">
          <ShieldCheck size={23} />
        </div>
        <div>
          <h1>{t('Insurance Brokerage', 'Courtage en assurance')}</h1>
          <span className="muted">
            {status[data.status]} · {t('Revision', 'Révision')} {data.revision}
          </span>
        </div>
      </header>
      {data.status !== 'off' && data.permissions.includes('manage') && (
        <a className="btn btn-secondary" href="/brokerage">
          {t('Policies and insurers', 'Polices et assureurs')}
          <ArrowRight size={14} />
        </a>
      )}
      {data.status === 'off' && owner && (
        <div className="sblock">
          <h2>{t('Set up your brokerage', 'Configurer le cabinet')}</h2>
          <p>
            {t(
              'Keep client premiums separate from office income. Prepare the firm, banks, terms and staff permissions in a private draft.',
              'Séparez les primes des revenus du cabinet. Préparez les banques, conditions et accès dans un brouillon privé.',
            )}
          </p>
          <p className="muted">
            {t(
              'Drafts leave accounts unchanged. Creating office controls requires a separate confirmation. Live posting is unavailable.',
              'Seule la confirmation crée des comptes. Les opérations réelles sont indisponibles.',
            )}
          </p>
          <button className="btn btn-primary" disabled={busy} onClick={() => void submit('start')}>
            {t('Start setup', 'Commencer')}
            <ArrowRight size={15} />
          </button>
        </div>
      )}
      {data.status === 'active' && owner && (
        <button className="btn btn-secondary" disabled={busy} onClick={() => void submit('suspend')}>
          {t('Stop new business', 'Suspendre les nouvelles affaires')}
        </button>
      )}
      {data.status === 'winding_down' && (
        <p>
          {t(
            'New business is suspended. Reconcile open obligations before archiving.',
            'Nouvelles affaires suspendues. Rapprochez les engagements avant archivage.',
          )}
        </p>
      )}
      {data.status === 'archived' && owner && (
        <button className="btn btn-secondary" disabled={busy} onClick={() => void submit('reopen')}>
          {t('Reopen setup', 'Rouvrir la configuration')}
        </button>
      )}
      {data.draft && (
        <div className="sblock">
          <nav className="br-steps" aria-label={t('Setup steps', 'Étapes de configuration')}>
            {stages.map((stage, i) => (
              <button key={stage} className="btn btn-sm" aria-current={step === i ? 'step' : undefined} onClick={() => setStep(i)}>
                {i + 1}. {stage}
              </button>
            ))}
          </nav>
          <fieldset disabled={busy} className="br-body">
            {step === 0 && (
              <>
                <legend>{t('Firm and licence', 'Cabinet et agrément')}</legend>
                <label className="field">
                  {t('Registered firm name', 'Raison sociale')}
                  <input className="input" value={draft.firm} maxLength={160} onChange={e => patch({ firm: e.target.value })} />
                </label>
                <div className="br-grid">
                  <label className="field">
                    {t('Licence number', 'Numéro d’agrément')}
                    <input className="input" value={draft.licence} maxLength={80} onChange={e => patch({ licence: e.target.value })} />
                  </label>
                  <label className="field">
                    {t('Expiry date', 'Date d’expiration')}
                    <input type="date" className="input" value={draft.expiresOn} onChange={e => patch({ expiresOn: e.target.value })} />
                  </label>
                </div>
              </>
            )}
            {step === 1 && (
              <>
                <legend>{t('Separate bank accounts', 'Comptes bancaires distincts')}</legend>
                <p className="muted">
                  {t(
                    'Use the bank name and last four digits only. Save before previewing the mappings.',
                    'Indiquez uniquement la banque et les quatre derniers chiffres. Enregistrez avant l’aperçu.',
                  )}
                </p>
                {(['clientBank', 'officeBank'] as const).map(k => (
                  <div key={k} className="br-grid">
                    <label className="field">
                      {k === 'clientBank' ? t('Client Bank', 'Banque client') : t('Office Bank', 'Banque du cabinet')}
                      <input
                        className="input"
                        disabled={locked}
                        maxLength={80}
                        value={draft[k].name}
                        onChange={e => patch({ [k]: { ...draft[k], name: e.target.value } })}
                      />
                    </label>
                    <label className="field">
                      {t('Last four digits', 'Quatre derniers chiffres')}
                      <input
                        className="input"
                        inputMode="numeric"
                        disabled={locked}
                        value={draft[k].last4}
                        maxLength={4}
                        onChange={e => patch({ [k]: { ...draft[k], last4: e.target.value.replace(/\D/g, '') } })}
                      />
                    </label>
                  </div>
                ))}
                <label className="field">
                  {t('Office ledger account', 'Compte comptable du cabinet')}
                  <select
                    className="input"
                    disabled={locked}
                    value={draft.officeAccountId ?? ''}
                    onChange={e => patch({ officeAccountId: e.target.value || null })}
                  >
                    <option value="">{t('Choose later', 'Choisir plus tard')}</option>
                    {data.accounts?.map(a => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                {owner && <Books data={data} dirty={dirty || stale} reload={reload} submit={decision => submit(decision.action, decision)} />}
              </>
            )}
            {step === 2 && (
              <>
                <legend>{t('Commission and tax defaults', 'Commission et fiscalité')}</legend>
                <p className="muted">
                  {t(
                    'For review only. Ordinary invoice taxes stay unchanged. Leave unconfirmed rates blank.',
                    'Pour vérification uniquement. Les taxes des factures restent inchangées. Laissez les taux non confirmés vides.',
                  )}
                </p>
                <label className="field">
                  {t('VAT treatment', 'Traitement de la TVA')}
                  <select className="input" value={draft.vat} onChange={e => patch({ vat: e.target.value as BrokerageDraft['vat'] })}>
                    {Object.entries({
                      unreviewed: t('Awaiting review', 'À vérifier'),
                      inclusive: t('Included in commission', 'Incluse'),
                      separate: t('Billed separately', 'Facturée séparément'),
                      retained: t('Additional deduction', 'Déduction supplémentaire'),
                      none: t('No VAT', 'Sans TVA'),
                    }).map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="br-grid">
                  {(
                    [
                      ['commissionBps', t('Commission', 'Commission')],
                      ['vatBps', t('VAT', 'TVA')],
                      ['withholdingBps', t('Withholding', 'Retenue')],
                      ['levyBps', t('Levy', 'Prélèvement')],
                    ] as const
                  ).map(([k, label]) => (
                    <label className="field" key={k}>
                      {label} (%)
                      <input
                        className="input"
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        value={draft[k] === null ? '' : draft[k] / 100}
                        onChange={e => patch({ [k]: e.target.value === '' ? null : Math.round(e.target.valueAsNumber * 100) })}
                      />
                    </label>
                  ))}
                </div>
              </>
            )}
            {step === 3 && (
              <>
                <legend>{t('Document prefixes', 'Préfixes des documents')}</legend>
                <p className="muted">
                  {t(
                    'Use distinct letters, digits or hyphens, up to 12 characters. These examples reserve no numbers.',
                    'Utilisez des préfixes distincts de 12 caractères maximum. Aucun numéro ne sera réservé.',
                  )}
                </p>
                <div className="br-grid">
                  {(
                    [
                      ['debit', t('Debit note', 'Note de débit')],
                      ['receipt', t('Premium receipt', 'Reçu de prime')],
                      ['credit', t('Insurer credit note', 'Note de crédit assureur')],
                      ['advice', t('Remittance advice', 'Avis de versement')],
                    ] as const
                  ).map(([k, label]) => (
                    <label key={k} className="field">
                      {label}
                      <input
                        className="input"
                        maxLength={12}
                        value={draft.prefixes[k]}
                        onChange={e => patch({ prefixes: { ...draft.prefixes, [k]: e.target.value.toUpperCase() } })}
                      />
                      <small className="muted">{draft.prefixes[k]}-0001</small>
                    </label>
                  ))}
                </div>
              </>
            )}
            {step === 4 && owner && (
              <>
                <legend>{t('Staff and reviewers', 'Équipe et approbateurs')}</legend>
                <p className="muted">
                  {t(
                    'Use separate requesters and reviewers. Only setup, preview and history grants apply during setup. Role changes require access review.',
                    'Séparez demandeurs et approbateurs. Seuls les droits de configuration, aperçu et historique sont actifs ici. Vérifiez les accès après un changement de rôle.',
                  )}
                </p>
                {data.members?.map(m => {
                  const assigned = grants.find(g => g.userId === m.id)?.permissions ?? [];
                  return (
                    <details key={m.id}>
                      <summary>
                        {m.name} · {m.role} ({assigned.length})
                      </summary>
                      <div className="br-grid">
                        {m.eligible.map(p => (
                          <label key={p}>
                            <input type="checkbox" checked={assigned.includes(p)} onChange={() => toggle(m, p)} /> {permissions[p]}
                          </label>
                        ))}
                      </div>
                    </details>
                  );
                })}
              </>
            )}
            {review && (
              <>
                <legend>{t('Before activation', 'Avant activation')}</legend>
                <ul>
                  {missing.map(k => (
                    <li key={k}>{gaps[k]}</li>
                  ))}
                </ul>
                <p>
                  {t(
                    'Live activation is blocked. Reconcile both opening balances and verify bank routing. Obtain dated approval of posting and timing rules from the broker, accountant and compliance lead.',
                    'Activation bloquée. Rapprochez les deux soldes d’ouverture et vérifiez les circuits bancaires. Obtenez l’accord daté du courtier, du comptable et du responsable conformité sur les règles comptables et les délais.',
                  )}
                </p>
                {owner && (
                  <button className="btn btn-secondary" disabled>
                    {t('Activate brokerage', 'Activer le courtage')}
                  </button>
                )}
              </>
            )}
          </fieldset>
          <div className="br-actions">
            {step > 0 && (
              <button className="btn btn-secondary" onClick={() => setStep(step - 1)}>
                {t('Back', 'Retour')}
              </button>
            )}
            {!review && (
              <button className="btn btn-primary" onClick={() => setStep(step + 1)}>
                {t('Next', 'Suivant')} <ArrowRight size={14} />
              </button>
            )}
            <button className={review ? 'btn btn-primary' : 'btn btn-secondary'} disabled={busy || stale} onClick={() => void submit('save')}>
              <Check size={14} />
              {t('Save draft', 'Enregistrer')}
            </button>
            {owner && (
              <button className="btn" disabled={busy || stale} onClick={() => void submit('cancel')}>
                {t('Cancel setup', 'Annuler la configuration')}
              </button>
            )}
          </div>
        </div>
      )}
      {(error || stale) && (
        <p role="alert">
          {stale ? t('A newer version is available. Reload before saving.', 'Une nouvelle version est disponible. Rechargez avant d’enregistrer.') : error}{' '}
          <button className="btn btn-secondary" onClick={() => window.location.reload()}>
            {t('Reload', 'Recharger')}
          </button>
        </p>
      )}
      {sample && (
        <section className="sblock">
          <h2>
            {t('Synthetic example', 'Exemple fictif')} · {(sample.rate / 100).toLocaleString(locale)}%
          </h2>
          <p className="muted">
            {t(
              'The full receipt belongs to the client book. The example assumes placement evidence and full collection. Unset commission uses 5%. Withholding and annual levy are excluded.',
              'La prime est détenue pour le client. Exemple avec placement confirmé et paiement intégral. Taux fictif de 5 % si vide. Hors retenue et prélèvement annuel.',
            )}
          </p>
          <dl className="br-grid">
            {[
              [t('Client money received', 'Prime reçue'), sample.premium],
              [t('Office income at receipt', 'Revenu à réception'), 0],
              [t('Earned income', 'Revenu acquis'), sample.income],
              [t('VAT', 'TVA'), sample.vat],
              [t('Retained amount', 'Montant retenu'), sample.retained],
              [t('Due to insurer', 'Dû à l’assureur'), sample.payable],
            ].map(([label, amount]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{money(Number(amount), 'NGN')}</dd>
              </div>
            ))}
          </dl>
          {data.permissions.includes('preview') && (
            <a className="btn btn-secondary" href={'/api/v1/brokerage/preview.pdf?revision=' + data.revision}>
              <Download size={14} />
              {t('Sample debit note', 'Exemple de note de débit')}
            </a>
          )}
        </section>
      )}
      {!!data.history?.length && (
        <details className="sblock">
          <summary>{t('Setup and access history', 'Historique et accès')}</summary>
          {data.history.map(h => (
            <div className="br-change" key={h.revision}>
              <strong>
                #{h.revision} · {status[h.status]}
              </strong>{' '}
              · {h.action} · {new Date(h.at).toLocaleString(locale)} · {data.members?.find(m => m.id === h.actorId)?.name ?? h.actorId}
              <div className="muted">
                {h.fields.join(', ')} {h.reason}
              </div>
              {h.grants?.map(g => (
                <div key={g.userId}>
                  {data.members?.find(m => m.id === g.userId)?.name ?? g.userId} — {g.permissions.map(p => permissions[p]).join(', ')}
                </div>
              ))}
            </div>
          ))}
        </details>
      )}
    </>
  );
}
