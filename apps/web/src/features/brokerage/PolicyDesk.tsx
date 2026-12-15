import { BrokerageDashboard } from './BrokerageDashboard.js';
import { Delivery, deliveryPath, uncertainDeliveries } from './Delivery.js';
import type { DeliveryDesk } from '@crm-studio/shared';
import { ReconciliationDesk } from './ReconciliationDesk.js';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, Plus, ShieldCheck } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import {
  effectiveAgreement,
  collectionCommandSchema,
  collectionTotals,
  policyCommandSchema,
  policyPreviewSchema,
  type BrokerageAccess,
  type InsurancePolicy,
  type PolicyRegister,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useLocale } from '../../components/Localization.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';

import { Field, fields, useText } from './PolicyFields.js';
import { CorrectionDesk } from './Corrections.js';
import { TransferDesk } from './Transfers.js';
import { CommissionDesk, PolicyEarnings } from './Commission.js';
import { Collections, collectionLabel } from './Collections.js';
const path = '/api/v1/brokerage/policies';
type Page =
  | 'dashboard'
  | 'delivery'
  | 'reconciliation'
  | 'corrections'
  | 'edit'
  | 'transfers'
  | 'commission'
  | 'collections'
  | 'register'
  | 'insurers'
  | 'new'
  | 'policy';
type Submit = (input: object, after?: Page) => void;
export function PolicyDesk({ access }: { access: BrokerageAccess }) {
  const t = useText();
  const { session } = useAuth();
  const { money, date } = useLocale();
  const { toast } = useToast();
  const [page, setPage] = useState<Page>(
    access.status === 'setup'
      ? 'new'
      : access.permissions.includes('reconcile') && new URLSearchParams(location.search).get('tab') === 'reconciliation'
        ? 'reconciliation'
        : 'register',
  );
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const query = useQuery({
    queryKey: ['brokerage-policies', session?.workspace.id, session?.user.id, session?.user.role.id, access.revision],
    queryFn: ({ signal }) => apiFetch<PolicyRegister>(path, { signal }),
    gcTime: 0,
    refetchInterval: access.status === 'active' || access.status === 'winding_down' ? 60000 : false,
    retry: false,
  });
  const data = query.data;
  const canRenew = access.status === 'active' && access.permissions.includes('renew');
  const deliveryEnabled =
    !!data && access.permissions.includes('read') && (data.canDocument || data.canManage || canRenew) && ['active', 'winding_down'].includes(access.status);
  const delivery = useQuery({
    queryKey: ['brokerage-delivery', session?.workspace.id, session?.user.id, session?.user.role.id, access.revision],
    queryFn: ({ signal }) => apiFetch<DeliveryDesk>(deliveryPath, { signal }),
    enabled: deliveryEnabled,
    refetchInterval: 60000,
    gcTime: 0,
    retry: false,
  });
  if (query.isError)
    return (
      <p role="alert">
        {t('Policies unavailable. Check your access.', 'Polices indisponibles. Vérifiez vos droits.')}{' '}
        <button className="btn btn-secondary" onClick={() => window.location.reload()}>
          {t('Reload', 'Recharger')}
        </button>
      </p>
    );
  if (!data) return <p role="status">{t('Loading policies…', 'Chargement des polices…')}</p>;
  const { canManage, canPlace, canPreview, setupRevision } = data;
  const open = (next: Page, id = '') => {
    setError('');
    select(id);
    setPage(next);
  };
  const current = data.policies.find(p => p.id === selected);
  const view = page === 'new' && !canPlace && !canPreview ? 'insurers' : page;
  const invalid = t('Check dates, amounts, recipients and required fields.', 'Vérifiez les dates, montants, destinataires et champs requis.');
  const collect = (input: object) => submit(input, undefined, true);
  async function submit(input: object, after?: Page, collection = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const key = JSON.stringify([input, setupRevision]);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      const parsed = (collection ? collectionCommandSchema : policyCommandSchema).safeParse({ ...input, setupRevision, requestId: retry.current.requestId });
      if (!parsed.success) throw new Error(invalid);
      const result = await apiFetch<{ id: string; number?: string | null; receipt?: string | null }>(collection ? '/api/v1/brokerage/collections' : path, {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      retry.current = null;
      await query.refetch();
      if (deliveryEnabled) await delivery.refetch();
      if (after) open(after, result.id);
      toast(result.number ?? result.receipt ?? t('Saved', 'Enregistré'));
    } catch (e) {
      setError(e instanceof Error ? e.message : invalid);
      await query.refetch();
    } finally {
      setBusy(false);
    }
  }
  async function preview(placement: object) {
    setBusy(true);
    setError('');
    try {
      const parsed = policyPreviewSchema.safeParse({ placement, setupRevision });
      if (!parsed.success) throw new Error(invalid);
      const response = await fetch(path + '/preview.pdf', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = 'debit-preview.pdf';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      setError(e instanceof Error ? e.message : invalid);
    } finally {
      setBusy(false);
    }
  }
  const escalated = data.collections.filter(c => c.escalated).length;
  const renew = (id: string) => {
    const p = data.policies.find(p => p.id === id);
    if (p) submit({ action: 'renew', policyId: id, revision: p.revision }, 'policy');
  };
  const successor = data.policies.find(p => p.renewedFrom === current?.id && p.renewedFrom);
  const setup = access.status === 'setup';
  return (
    <>
      <header className="br-head">
        <div className="br-mark">
          <ShieldCheck size={24} />
        </div>
        <div>
          <h1>{t('Insurance Brokerage', 'Courtage en assurance')}</h1>
          <span className="muted">
            {setup
              ? t('Setup · Preview only', 'Configuration · Aperçu uniquement')
              : access.status === 'active'
                ? t('Policies and documents', 'Polices et documents')
                : t('New business suspended', 'Nouvelles affaires suspendues')}
          </span>
        </div>
        {access.permissions.includes('manage') && (
          <a className="btn btn-secondary" href="/settings/modules">
            {t('Module settings', 'Paramètres du module')}
          </a>
        )}
      </header>
      <fieldset className="br-body" disabled={busy}>
        <nav className="br-steps" aria-label={t('Insurance', 'Assurance')}>
          {!setup && access.permissions.includes('read') && (
            <button className="btn" aria-current={view === 'dashboard' ? 'page' : undefined} onClick={() => open('dashboard')}>
              {t('Dashboard', 'Tableau de bord')}
            </button>
          )}
          {!setup && (
            <button className="btn" aria-current={view === 'register' || view === 'policy' ? 'page' : undefined} onClick={() => open('register')}>
              {t('Premium register', 'Registre des primes')}
            </button>
          )}
          {!setup && access.permissions.includes('read') && (
            <button className="btn" aria-current={view === 'collections' ? 'page' : undefined} onClick={() => open('collections')}>
              {t('Receipts and notices', 'Encaissements et avis')}
              {escalated > 0 && <span className="br-urgent">{escalated}</span>}
            </button>
          )}
          {deliveryEnabled && (
            <button
              className="btn"
              aria-current={view === 'delivery' ? 'page' : undefined}
              onClick={() => {
                open('delivery');
                void delivery.refetch();
              }}
            >
              {t('Delivery and renewals', 'Envois et renouvellements')}
              {!!uncertainDeliveries(delivery.data?.history ?? []).length && (
                <span className="br-urgent" aria-label={t('Uncertain delivery', 'Envoi à vérifier')}>
                  !
                </span>
              )}
              {!!delivery.data?.reminders.length && <span className="br-urgent">{delivery.data.reminders.length}</span>}
            </button>
          )}
          {data.commission && (
            <button className="btn" aria-current={view === 'commission' ? 'page' : undefined} onClick={() => open('commission')}>
              {t('Commission review', 'Contrôle des commissions')}
              {(!data.commission.current ||
                data.commission.expiring ||
                data.commission.rules.at(-1)?.status === 'pending' ||
                data.commission.policies.some(p => p.held)) && (
                <span className="br-urgent" aria-hidden>
                  !
                </span>
              )}
            </button>
          )}
          {data.corrections && (
            <button className="btn" aria-current={view === 'corrections' ? 'page' : undefined} onClick={() => open('corrections')}>
              {t('Returns and corrections', 'Retours et corrections')}
              {!!data.pendingCorrections.length && <span className="br-urgent">{data.pendingCorrections.length}</span>}
            </button>
          )}
          {!setup && access.permissions.includes('reconcile') && access.permissions.includes('read') && (
            <button className="btn" aria-current={view === 'reconciliation' ? 'page' : undefined} onClick={() => open('reconciliation')}>
              {t('Reconciliation', 'Rapprochement')}
            </button>
          )}
          {data.transfers && (
            <button className="btn" aria-current={view === 'transfers' ? 'page' : undefined} onClick={() => open('transfers')}>
              {t('Transfers', 'Virements')}
              {data.transfers.requests.some(r => r.canDecide || r.status === 'uncertain') && (
                <span className="br-urgent" aria-hidden>
                  !
                </span>
              )}
            </button>
          )}
          <button className="btn" aria-current={view === 'insurers' ? 'page' : undefined} onClick={() => open('insurers')}>
            {t('Insurers', 'Assureurs')}
          </button>
          {(canPlace || canPreview) && (
            <button className="btn" aria-current={view === 'new' ? 'page' : undefined} onClick={() => open('new')}>
              <Plus size={15} />
              {t('New policy', 'Nouvelle police')}
            </button>
          )}
        </nav>
        {error && (
          <p role="alert" className="br-error">
            {error}
          </p>
        )}
        {view === 'dashboard' && !setup && access.permissions.includes('read') && (
          <BrokerageDashboard data={data} onPolicy={id => open('policy', id)} onReview={() => open('reconciliation')} />
        )}
        {view === 'delivery' &&
          deliveryEnabled &&
          (delivery.isError ? (
            <p role="alert">{t('Delivery unavailable', 'Envois indisponibles')}</p>
          ) : delivery.data ? (
            <Delivery
              desk={delivery.data}
              data={data}
              selected={selected}
              canRenew={canRenew}
              onPolicy={id => open('policy', id)}
              renew={renew}
              reload={delivery.refetch}
            />
          ) : (
            <p role="status">{t('Loading…', 'Chargement…')}</p>
          ))}
        {view === 'reconciliation' && access.permissions.includes('reconcile') && <ReconciliationDesk data={data} onPolicy={id => open('policy', id)} />}
        {view === 'corrections' && data.corrections && <CorrectionDesk data={data} reg={data.corrections} selected={selected} reload={query.refetch} />}
        {view === 'edit' && current && canPlace && <NewPolicy key={current.id} draft={current} data={data} submit={submit} preview={preview} />}
        {view === 'transfers' && data.transfers && <TransferDesk data={data} reg={data.transfers} reload={query.refetch} selected={selected} />}
        {view === 'commission' && data.commission && (
          <CommissionDesk reg={data.commission} data={data} reload={query.refetch} openPolicy={id => open('policy', id)} />
        )}
        {view === 'collections' && <Collections data={data} collect={collect} openPolicy={id => open('policy', id)} />}
        {view === 'insurers' && <Insurers data={data} submit={submit} selected={selected} select={select} />}
        {view === 'new' &&
          (!data.insurers.some(i => i.agreements.length) ? (
            <section className="sblock">
              <h2>{t('Start with an insurer', 'Commencez par un assureur')}</h2>
              <p>
                {t('An effective class agreement supplies the policy terms and commission.', 'Un accord en vigueur fournit les conditions et la commission.')}
              </p>
              <button className="btn btn-primary" onClick={() => open('insurers')}>
                {canManage ? t('Set up insurers', 'Configurer les assureurs') : t('View insurers', 'Voir les assureurs')}
              </button>
            </section>
          ) : !data.customers.length ? (
            <p>{t('An active, assigned NGN customer is required.', 'Un client actif en NGN doit vous être attribué.')}</p>
          ) : (
            <NewPolicy data={data} submit={submit} preview={preview} />
          ))}
        {view === 'register' && (
          <section className="sblock">
            <h2>{t('Premium register', 'Registre des primes')}</h2>
            <p className="muted">
              {t('One row per placement. Replacements keep the same premium.', 'Une ligne par placement. Les remplacements conservent la même prime.')}
            </p>
            {!data.policies.length && <p>{t('No placements yet.', 'Aucun placement.')}</p>}
            {data.policies.map(p => (
              <button className="br-policy-row" key={p.id} onClick={() => open('policy', p.id)}>
                <span>
                  <strong>{p.customer}</strong>
                  <small>{p.policyNumber ?? p.reference}</small>
                </span>
                <span>
                  {p.insurer}
                  <small>{p.agreement.insuranceClass}</small>
                </span>
                <span>
                  {p.notes.at(-1)?.number ?? t('Unissued', 'Non émise')}
                  <small>
                    {t('Due', 'Échéance')} {date(p.due)}
                  </small>
                </span>
                <span>
                  <strong>{money(p.premiumMinor, 'NGN')}</strong>
                  <small>{collectionLabel(data, p, t)}</small>
                </span>
              </button>
            ))}
          </section>
        )}
        {view === 'policy' && current && (
          <>
            <button className="btn" onClick={() => open('register')}>
              <ArrowLeft size={14} />
              {t('All placements', 'Tous les placements')}
            </button>
            {data.transfers?.canRequest && data.transfers.balances.some(b => b.policyId === current.id) && (
              <button className="btn btn-secondary" onClick={() => open('transfers', current.id)}>
                {t('View transfers', 'Voir les virements')}
              </button>
            )}
            {deliveryEnabled && data.canDocument && (
              <button
                className="btn btn-secondary"
                onClick={() => {
                  open('delivery', current.id);
                  void delivery.refetch();
                }}
              >
                {t('Client documents', 'Documents clients')}
              </button>
            )}
            {current.renewedFrom && (
              <button className="btn btn-secondary" onClick={() => open('policy', current.renewedFrom)}>
                {t('Previous policy', 'Police précédente')}
              </button>
            )}
            {successor ? (
              <button className="btn btn-secondary" onClick={() => open('policy', successor.id)}>
                {t('View renewal', 'Voir le renouvellement')}
              </button>
            ) : (
              canRenew &&
              !!current.notes.length &&
              !data.pendingCorrections.includes(current.id) &&
              !data.cancelled.includes(current.id) && (
                <button className="btn btn-secondary" onClick={() => renew(current.id)}>
                  {t('Start renewal draft', 'Préparer le renouvellement')}
                </button>
              )
            )}
            {canPlace && !current.notes.length && !current.riskDelivery && !current.cover && !current.policyNumber && (
              <button className="btn btn-secondary" onClick={() => open('edit', current.id)}>
                {t('Edit draft', 'Modifier le brouillon')}
              </button>
            )}
            {data.corrections && !!current.notes.length && (
              <button className="btn btn-secondary" onClick={() => open('corrections', current.id)}>
                {t('Returns and corrections', 'Retours et corrections')}
              </button>
            )}
            <PolicyDetails
              collect={collect}
              reload={query.refetch}
              data={data}
              policy={current}
              submit={submit}
              downloadable={data.canDocument || access.permissions.includes('export')}
            />
          </>
        )}
      </fieldset>
    </>
  );
}

function Insurers({ data, submit, selected, select }: { data: PolicyRegister; submit: Submit; selected: string; select: (id: string) => void }) {
  const t = useText();
  const { decimal, parseMoney, date } = useLocale();
  const insurer = data.insurers.find(i => i.id === selected) ?? data.insurers[0];
  return (
    <>
      {data.canManage && (
        <details className="sblock" open={data.insurers.length === 0} key={data.insurers.length}>
          <summary>{t('Add insurer', 'Ajouter un assureur')}</summary>
          <form
            onSubmit={e => {
              const v = fields(e);
              const beneficiary =
                v('bank') || v('accountName') || v('accountNumber')
                  ? { bank: v('bank'), accountName: v('accountName'), accountNumber: v('accountNumber') }
                  : undefined;
              submit({ action: 'insurer', revision: 0, name: v('name'), recipient: { name: v('recipient'), email: v('email') }, beneficiary }, 'insurers');
            }}
          >
            <div className="br-grid">
              <Field name="name" label={t('Insurer name', 'Nom de l’assureur')} />
              <Field name="recipient" label={t('Authorised recipient', 'Destinataire autorisé')} />
              <Field name="email" label={t('Recipient email', 'Courriel du destinataire')} type="email" />
            </div>
            <details>
              <summary>{t('Private bank details (optional)', 'Coordonnées bancaires privées (facultatif)')}</summary>
              <div className="br-grid">
                <Field name="bank" optional label={t('Bank', 'Banque')} />
                <Field name="accountName" optional label={t('Beneficiary', 'Bénéficiaire')} />
                <Field name="accountNumber" optional label={t('Account number · 10 digits', 'Numéro de compte · 10 chiffres')} />
              </div>
            </details>
            <button className="btn btn-primary">{t('Save insurer', 'Enregistrer l’assureur')}</button>
          </form>
        </details>
      )}
      {insurer ? (
        <section className="sblock">
          <label className="field">
            {t('Insurer', 'Assureur')}
            <select className="input" value={insurer.id} onChange={e => select(e.target.value)}>
              {data.insurers.map(i => (
                <option value={i.id} key={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </label>
          {data.canManage && (
            <details key={'beneficiary' + insurer.id + insurer.revision}>
              <summary>{t('Set or change bank beneficiary', 'Définir ou modifier le bénéficiaire bancaire')}</summary>
              <p className="muted">
                {t(
                  'Verify the account independently. A change invalidates existing remittance approvals.',
                  'Vérifiez le compte indépendamment. Toute modification invalide les autorisations de règlement en cours.',
                )}
              </p>
              <form
                onSubmit={e => {
                  const v = fields(e);
                  submit(
                    {
                      action: 'beneficiary',
                      revision: insurer.revision,
                      insurerId: insurer.id,
                      beneficiary: { bank: v('bank'), accountName: v('accountName'), accountNumber: v('accountNumber') },
                      reason: v('reason'),
                    },
                    'insurers',
                  );
                }}
              >
                <div className="br-grid">
                  <Field name="bank" label={t('Bank', 'Banque')} />
                  <Field name="accountName" label={t('Beneficiary', 'Bénéficiaire')} />
                  <Field name="accountNumber" label={t('Account number · 10 digits', 'Numéro de compte · 10 chiffres')} />
                  <Field name="reason" label={t('Reason and verification', 'Motif et vérification')} />
                </div>
                <button className="btn btn-primary">{t('Save beneficiary', 'Enregistrer le bénéficiaire')}</button>
              </form>
            </details>
          )}
          {!!insurer.recipients.length && <h3>{t('Authorised recipients', 'Destinataires autorisés')}</h3>}
          {insurer.recipients.map(r => (
            <div className="br-actions" key={r.id}>
              {r.name} · {r.email}
              {data.canManage && insurer.recipients.length > 1 && (
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    submit({
                      action: 'recipients',
                      insurerId: insurer.id,
                      revision: insurer.revision,
                      recipients: insurer.recipients.filter(a => a.id !== r.id).map(({ name, email }) => ({ name, email })),
                    })
                  }
                >
                  {t('Remove', 'Retirer')}
                </button>
              )}
            </div>
          ))}
          {data.canManage && (
            <details key={'recipient' + insurer.id + insurer.revision}>
              <summary>{t('Add recipient', 'Ajouter un destinataire')}</summary>
              <form
                className="br-evidence"
                onSubmit={e => {
                  const v = fields(e);
                  submit({
                    action: 'recipients',
                    insurerId: insurer.id,
                    revision: insurer.revision,
                    recipients: [...insurer.recipients.map(({ name, email }) => ({ name, email })), { name: v('recipient'), email: v('email') }],
                  });
                }}
              >
                <Field name="recipient" label={t('Recipient', 'Destinataire')} />
                <Field type="email" name="email" label={t('Email', 'Courriel')} />
                <button className="btn btn-secondary">{t('Add', 'Ajouter')}</button>
              </form>
            </details>
          )}
          <h3>{t('Class agreements', 'Accords par branche')}</h3>
          {insurer.agreements.map(a => (
            <div key={a.version} className="br-change">
              <strong>
                {a.insuranceClass} · v{a.version}
              </strong>{' '}
              · {a.partialCommission ? t('Pro rata', 'Au prorata') : t('Full payment', 'Paiement intégral')} · {date(a.effectiveFrom)} ·{' '}
              {decimal(a.commissionBps, 'NGN')}% · {t('Limit', 'Plafond')} {decimal(a.limitBps, 'NGN')}%<p>{a.terms}</p>
            </div>
          ))}
          {data.canManage && (
            <details key={insurer.id + insurer.revision} open={!insurer.agreements.length}>
              <summary>{t('Add agreement version', 'Ajouter une version de l’accord')}</summary>
              <form
                onSubmit={e => {
                  const v = fields(e);
                  submit({
                    action: 'agreement',
                    insurerId: insurer.id,
                    revision: insurer.revision,
                    agreement: {
                      insuranceClass: v('insuranceClass'),
                      effectiveFrom: v('effectiveFrom'),
                      commissionBps: parseMoney(v('commission'), 'NGN'),
                      limitBps: parseMoney(v('limit'), 'NGN'),
                      terms: v('terms'),
                      partialCommission: v('partialCommission') === 'on',
                    },
                  });
                }}
              >
                <div className="br-grid">
                  <Field name="insuranceClass" label={t('Insurance class', 'Branche')} />
                  <Field name="effectiveFrom" label={t('Effective from', 'En vigueur le')} type="date" />
                  <Field name="commission" type="decimal" label={t('Commission (%)', 'Commission (%)')} />
                  <Field name="limit" type="decimal" label={t('Class limit (%)', 'Plafond de la branche (%)')} />
                </div>
                <label className="br-actions">
                  <input type="checkbox" name="partialCommission" />
                  {t('Agreement permits pro rata commission on partial receipts', 'L’accord autorise les commissions au prorata des encaissements')}
                </label>
                <Field name="terms" label={t('Agreed terms and authority', 'Conditions convenues et autorité')} type="textarea" />
                <button className="btn btn-primary">{t('Save agreement', 'Enregistrer l’accord')}</button>
              </form>
            </details>
          )}
        </section>
      ) : (
        !data.canManage && <p>{t('No insurers yet.', 'Aucun assureur enregistré.')}</p>
      )}
    </>
  );
}

function NewPolicy({ data, submit, preview, draft }: { draft?: InsurancePolicy; data: PolicyRegister; submit: Submit; preview: (input: object) => void }) {
  const t = useText();
  const { decimal, parseMoney, date, day } = useLocale();
  const [insurerId, setInsurer] = useState(draft?.insurerId ?? '');
  const [insuranceClass, setClass] = useState(draft?.agreement.insuranceClass ?? '');
  const [inception, setInception] = useState(draft?.inception ?? day());
  const [rate, setRate] = useState<string | undefined>(draft ? decimal(draft.commissionBps, 'NGN') : undefined);
  const insurer = data.insurers.find(i => i.id === insurerId);
  const classes = [...new Set(insurer?.agreements.map(a => a.insuranceClass))];
  const agreement = insurer && effectiveAgreement(insurer, insuranceClass, inception);
  const commission = rate ?? (agreement ? decimal(agreement.commissionBps, 'NGN') : '');
  const commissionBps = parseMoney(commission, 'NGN');
  const restricted = agreement && (commissionBps === null || commissionBps < 0 || commissionBps > agreement.limitBps);
  const changed = agreement && commissionBps !== agreement.commissionBps;
  return (
    <form
      className="sblock"
      onSubmit={e => {
        const v = fields(e);
        if (!agreement || restricted) return;
        const placement = {
          customerId: v('customer'),
          insurerId,
          agreementVersion: agreement.version,
          commissionBps,
          risk: v('risk'),
          premiumMinor: parseMoney(v('premium'), 'NGN'),
          inception,
          due: v('due'),
          expiry: v('expiry'),
          override: changed ? { reason: v('reason'), authority: v('authority') } : undefined,
        };
        if (!data.canPlace || (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview') preview(placement);
        else
          submit(draft ? { action: 'edit', revision: draft.revision, policyId: draft.id, placement } : { action: 'place', revision: 0, placement }, 'policy');
      }}
    >
      <h2>{draft ? t('Edit draft', 'Modifier le brouillon') : t('New policy', 'Nouvelle police')}</h2>
      {!data.canPlace && (
        <p className="muted">
          {t(
            'Use example data. Previews are unnumbered and leave the register unchanged.',
            'Utilisez des données fictives. Les aperçus sans numéro ne modifient pas le registre.',
          )}
        </p>
      )}
      <div className="br-grid">
        <Field name="customer" defaultValue={draft?.customerId} label={t('Customer', 'Client')}>
          {data.customers
            .filter(c => !draft || draft.customerId === c.id)
            .map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </Field>
        <label className="field">
          {t('Insurer', 'Assureur')}
          <select
            className="input"
            required
            value={insurerId}
            onChange={e => {
              setInsurer(e.target.value);
              setClass('');
              setRate(undefined);
            }}
          >
            <option value="">—</option>
            {data.insurers
              .filter(i => i.agreements.length)
              .map(i => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
          </select>
        </label>
        <label className="field">
          {t('Insurance class', 'Branche')}
          <select
            className="input"
            disabled={!insurer}
            required
            value={insuranceClass}
            onChange={e => {
              setClass(e.target.value);
              setRate(undefined);
            }}
          >
            <option value="">—</option>
            {classes.map(name => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      </div>
      <Field name="risk" defaultValue={draft?.risk} label={t('Insured risk', 'Risque assuré')} type="textarea" />
      <div className="br-grid">
        <label className="field">
          {t('Inception', 'Prise d’effet')}
          <input
            required
            className="input"
            type="date"
            value={inception}
            onChange={e => {
              setInception(e.target.value);
              setRate(undefined);
            }}
          />
        </label>
        <Field name="expiry" defaultValue={draft?.expiry} type="date" label={t('Expiry', 'Expiration')} />
        <Field name="due" defaultValue={draft?.due} type="date" label={t('Premium due', 'Prime exigible le')} />
      </div>
      <div className="br-grid">
        <Field
          name="premium"
          defaultValue={draft ? decimal(draft.premiumMinor, 'NGN') : undefined}
          label={t('Gross premium (NGN)', 'Prime brute (NGN)')}
          type="decimal"
        />
        <label className="field">
          {t('Commission (%)', 'Commission (%)')}
          <input className="input" inputMode="decimal" required disabled={!agreement} value={commission} onChange={e => setRate(e.target.value)} />
        </label>
      </div>
      {insuranceClass && !agreement && <p role="alert">{t('No agreement for this inception date.', 'Aucun accord à cette date.')}</p>}
      {agreement && (
        <div className="br-terms" aria-live="polite">
          <strong>
            {t('Agreement', 'Accord')} v{agreement.version} · {date(agreement.effectiveFrom)}
          </strong>
          <p>{agreement.terms}</p>
          {t('Agreed commission', 'Commission convenue')} {decimal(agreement.commissionBps, 'NGN')}% · {t('Class limit', 'Plafond de la branche')}{' '}
          {decimal(agreement.limitBps, 'NGN')}%
          {restricted && <p role="alert">{t('Enter a rate within the class limit.', 'Respectez le plafond de la branche.')}</p>}
          {changed && (
            <div className="br-grid">
              <Field name="reason" defaultValue={draft?.override?.reason} label={t('Reason for rate change', 'Motif du changement de taux')} />
              <Field name="authority" defaultValue={draft?.override?.authority} label={t('Approval authority', 'Autorité approbatrice')} />
            </div>
          )}
        </div>
      )}
      <div className="br-actions">
        <button value="preview" className="btn btn-secondary" disabled={!agreement || restricted}>
          <Download size={15} />
          {t('Preview debit note', 'Aperçu de la note de débit')}
        </button>
        {data.canPlace && (
          <button className="btn btn-primary" disabled={!agreement || restricted}>
            {t('Save placement', 'Enregistrer le placement')}
          </button>
        )}
      </div>
    </form>
  );
}

function PolicyDetails({
  data,
  policy: p,
  submit,
  downloadable,
  collect,
  reload,
}: {
  reload: () => Promise<unknown>;
  collect: (input: object) => void;
  data: PolicyRegister;
  policy: InsurancePolicy;
  submit: Submit;
  downloadable: boolean;
}) {
  const { money, date, decimal, locale } = useLocale();
  const t = useText();
  const customer = data.customers.find(c => c.id === p.customerId);
  const insurer = data.insurers.find(i => i.id === p.insurerId);
  const latest = p.notes.at(-1);
  const locked = data.cancelled.includes(p.id) || data.pendingCorrections.includes(p.id);
  const base = { revision: p.revision, policyId: p.id };
  const when = (iso: string) => new Date(iso).toLocaleString(locale);
  const balance = data.transfers?.balances.find(b => b.policyId === p.id);
  const pending = t('Pending', 'En attente');
  const settlement = data.collections.some(r => r.policyId === p.id && r.insurerSettled)
    ? t('Allocated premium settled', 'Prime affectée réglée')
    : balance?.reservedInsurerMinor
      ? t('Reserved', 'Réservé')
      : t('Pending', 'En attente');
  const totals = collectionTotals(data.collections, p.id);
  const commission = data.commission?.policies.find(s => s.policyId === p.id);
  const states = [
    [t('Collection', 'Encaissement'), collectionLabel(data, p, t)],
    [
      t('Placement', 'Placement'),
      commission?.entries.length
        ? t('Evidence recorded', 'Justificatif enregistré')
        : p.riskDelivery
          ? t('Awaiting confirmation', 'Confirmation attendue')
          : t('Risk delivery pending', 'Risque à transmettre'),
    ],
    [
      t('Cover', 'Couverture'),
      p.cover?.delivery
        ? t('Document delivered', 'Document remis')
        : p.cover
          ? t('Document filed', 'Document classé')
          : t('Awaiting original', 'Original attendu'),
    ],
    [
      t('Notification', 'Notification'),
      totals.outstanding ? totals.outstanding + ' ' + t('pending', 'en attente') : totals.notices ? t('Delivered', 'Remise') : t('Not sent', 'Non envoyée'),
    ],
    [t('Settlement', 'Règlement'), settlement],
    [
      t('Renewal', 'Renouvellement'),
      (data.policies.some(r => r.renewedFrom === p.id)
        ? t('Started', 'Commencé')
        : data.cancelled.includes(p.id)
          ? t('Cancelled', 'Annulée')
          : t('Not started', 'À préparer')) +
        ' · ' +
        date(p.expiry),
    ],
  ];
  function log(e: FormEvent<HTMLFormElement>, risk: boolean) {
    const v = fields(e);
    submit({
      ...base,
      ...(risk ? { action: 'riskDelivery', recipientId: v('recipient') } : { action: 'coverDelivery', contactId: v('recipient') }),
      deliveredAt: new Date(v('deliveredAt')).toISOString(),
      evidence: v('evidence'),
    });
  }
  function delivery(risk: boolean) {
    const recipients = risk ? insurer?.recipients : customer?.contacts;
    const recorded = risk ? p.riskDelivery : p.cover?.delivery;
    if (recorded)
      return (
        <p>
          {recorded.recipient} · {when(recorded.deliveredAt)} · {recorded.evidence}
        </p>
      );
    if (!data.canDocument || locked) return <p>{pending}</p>;
    if (!recipients?.length) return <p>{t('Add an authorised recipient first.', 'Ajoutez un destinataire autorisé.')}</p>;
    return (
      <form onSubmit={e => log(e, risk)}>
        <div className="br-grid">
          <Field name="recipient" label={risk ? t('Insurer recipient', 'Destinataire assureur') : t('Authorised client contact', 'Contact client autorisé')}>
            {recipients.map(r => (
              <option value={r.id} key={r.id}>
                {r.name}
                {'email' in r ? ' · ' + r.email : ''}
              </option>
            ))}
          </Field>
          <Field name="deliveredAt" label={t('Delivered at (local time)', 'Remis le (heure locale)')} type="datetime-local" />
          <Field name="evidence" label={t('Evidence reference', 'Référence du justificatif')} />
        </div>
        <button className="btn btn-secondary">
          {risk ? t('Record risk delivery', 'Enregistrer la transmission du risque') : t('Record client delivery', 'Enregistrer la remise au client')}
        </button>
      </form>
    );
  }
  return (
    <>
      <section className="sblock">
        <h2>
          {p.customer} · {p.policyNumber ?? p.reference}
        </h2>
        <p className="muted">
          {p.insurer} · {p.agreement.insuranceClass} · {date(p.inception)} – {date(p.expiry)}
        </p>
        {p.policyNumber ? (
          <p>{p.reference}</p>
        ) : (
          data.canPlace &&
          !locked && (
            <form className="br-evidence" onSubmit={e => submit({ ...base, action: 'number', policyNumber: fields(e)('number') })}>
              <Field name="number" label={t('Insurer policy number', 'Numéro de police de l’assureur')} />
              <button className="btn btn-secondary">{t('Link number', 'Associer le numéro')}</button>
            </form>
          )
        )}
        <dl className="br-grid">
          {states.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p>
          {t('Insured risk', 'Risque assuré')} · {p.risk}
        </p>
        <details>
          <summary>
            {t('Original agreement', 'Accord initial')} v{p.agreement.version} · {decimal(p.commissionBps, 'NGN')}%
          </summary>
          <p>
            {date(p.agreement.effectiveFrom)} · {p.agreement.terms}
          </p>
          <p>
            {t('Agreed', 'Convenu')} {decimal(p.agreement.commissionBps, 'NGN')}% · {t('Limit', 'Plafond')} {decimal(p.agreement.limitBps, 'NGN')}%
          </p>
          {p.override && (
            <p>
              {p.override.reason} · {p.override.authority}
            </p>
          )}
        </details>
      </section>
      <section className="sblock">
        <h2>{t('Debit notes', 'Notes de débit')}</h2>
        <p>
          <strong>{money(p.premiumMinor, 'NGN')}</strong> · {t('Due', 'Échéance')} {date(p.due)}
        </p>
        {p.notes.map(n => (
          <div className="br-actions br-change" key={n.number}>
            {downloadable ? (
              <a className="btn btn-secondary" href={'/api/v1/brokerage/debit-notes/' + encodeURIComponent(n.number)}>
                <Download size={14} />
                {n.number}
              </a>
            ) : (
              n.number
            )}
            v{n.version} · {when(n.issuedAt)}{' '}
            {n.replaces && (
              <span>
                {t('Replaces', 'Remplace')} {n.replaces} · {n.reason}
              </span>
            )}
          </div>
        ))}
        {!latest &&
          (data.canIssue && customer ? (
            <button className="btn btn-primary" onClick={() => submit({ ...base, action: 'issue' })}>
              {t('Issue debit note', 'Émettre la note de débit')}
            </button>
          ) : (
            <p>{t('Issue unavailable. Check access, setup and customer.', 'Émission indisponible. Vérifiez les accès, la configuration et le client.')}</p>
          ))}
        {latest && !locked && data.corrections?.canCorrect && (
          <p className="muted">
            {t(
              'Use Returns and corrections to request a replacement or cancellation.',
              'Ouvrez Retours et corrections pour demander un remplacement ou une annulation.',
            )}
          </p>
        )}
      </section>
      {latest && <Collections data={data} policy={p} collect={collect} />}
      <section className="sblock">
        <h2>{t('Risk information to insurer', 'Risque transmis à l’assureur')}</h2>
        {delivery(true)}
      </section>
      {commission && data.commission && (
        <PolicyEarnings
          key={[p.id, p.revision, commission.revision, data.commission.current, totals.received].join('/')}
          p={p}
          data={data}
          state={commission}
          reg={data.commission}
          reload={reload}
        />
      )}
      <section className="sblock">
        <h2>{t('Insurer document', 'Document de l’assureur')}</h2>
        <p className="muted">
          {t(
            'Record evidence only. This does not confirm cover or send a message.',
            'Enregistrement des justificatifs sans confirmation de couverture ni envoi.',
          )}
        </p>
        {p.cover ? (
          <>
            <p>
              {p.cover.kind === 'policy' ? t('Policy', 'Police') : t('Cover note', 'Note de couverture')} · {p.cover.original} · {when(p.cover.issuedAt)}
            </p>
            {delivery(false)}
          </>
        ) : data.canDocument && !locked ? (
          <form
            onSubmit={e => {
              const v = fields(e);
              submit({ ...base, action: 'fileCover', kind: v('kind'), original: v('original'), issuedAt: new Date(v('issuedAt')).toISOString() });
            }}
          >
            <div className="br-grid">
              <Field name="kind" label={t('Document type', 'Type de document')}>
                <option value="policy">{t('Policy', 'Police')}</option>
                <option value="coverNote">{t('Cover note', 'Note de couverture')}</option>
              </Field>
              <Field name="original" label={t('Original file reference', 'Référence du fichier original')} />
              <Field name="issuedAt" label={t('Issued at (local time)', 'Émis le (heure locale)')} type="datetime-local" />
            </div>
            <button className="btn btn-secondary">{t('Record original', 'Enregistrer l’original')}</button>
          </form>
        ) : (
          <p>{pending}</p>
        )}
      </section>
    </>
  );
}
