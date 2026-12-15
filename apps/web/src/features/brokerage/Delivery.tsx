import { useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { insuranceDeliveryCommand, type DeliveryDesk, type DeliveryTarget, type InsuranceDeliveryPreview, type PolicyRegister } from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';
import { Field, fields, useText } from './PolicyFields.js';

export const deliveryPath = '/api/v1/brokerage/delivery';
type Submit = (input: object) => Promise<void>;
type History = DeliveryDesk['history'][number];
function currentDeliveries(history: History[]) {
  const latest = new Map<string, History>();
  for (const row of history) {
    const key = [row.documentId, row.contactId, row.channel].join(':');
    if ((latest.get(key)?.revision ?? 0) < row.revision) latest.set(key, row);
  }
  return new Set(latest.values());
}
export function uncertainDeliveries(history: History[]) {
  return [...currentDeliveries(history)].filter(h => h.state === 'uncertain');
}
function Evidence({ target, revision, submit }: { target: DeliveryTarget; revision: number; submit: Submit }) {
  const t = useText();
  const manual = target.channel === 'manual';
  return (
    <form
      className="br-evidence"
      onSubmit={e => {
        const v = fields(e);
        void submit({
          action: 'evidence',
          revision,
          target,
          outcome: manual ? 'sent' : v('outcome'),
          deliveredAt: new Date(v('at')).toISOString(),
          evidence: v('evidence'),
        });
      }}
    >
      {!manual && (
        <Field label={t('Provider outcome', 'Résultat du prestataire')} name="outcome">
          <option value="sent">{t('Sent', 'Envoyé')}</option>
          <option value="failed">{t('Confirmed unsent', 'Envoi non effectué')}</option>
        </Field>
      )}
      <Field name="at" label={t('Actual time (local)', 'Heure réelle (locale)')} type="datetime-local" />
      <Field name="evidence" label={t('Evidence reference', 'Référence du justificatif')} />
      <button className="btn btn-secondary">{t('Record evidence', 'Enregistrer le justificatif')}</button>
    </form>
  );
}
function statusLabel(t: ReturnType<typeof useText>, state: History['state']) {
  return {
    queued: t('Queued', 'En attente'),
    sending: t('Sending', 'Envoi en cours'),
    sent: t('Sent', 'Envoyé'),
    blocked: t('Blocked', 'Bloqué'),
    failed: t('Failed', 'Échec'),
    uncertain: t('Check provider before retry', 'Vérifiez le résultat avant de réessayer'),
  }[state];
}
function Recipient({
  doc,
  contacts,
  canNotify,
  history,
  submit,
}: {
  doc: DeliveryDesk['documents'][number];
  contacts: PolicyRegister['customers'][number]['contacts'];
  canNotify: boolean;
  history: History[];
  submit: Submit;
}) {
  const t = useText();
  const [id, select] = useState('');
  const [channel, choose] = useState<DeliveryTarget['channel']>('email');
  const [review, setReview] = useState<InsuranceDeliveryPreview>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const access = doc.access.find(a => a.contactId === id);
  const target = { documentId: doc.id, contactId: id, channel };
  const last = history.find(h => h.documentId === doc.id && h.contactId === id && h.channel === channel);
  const retryable = !last || last.state === 'failed' || last.state === 'blocked';
  const selected = contacts.find(c => c.id === id);
  async function preview() {
    setLoading(true);
    setError('');
    try {
      setReview(await apiFetch<InsuranceDeliveryPreview>(deliveryPath + '/preview', { method: 'POST', body: JSON.stringify(target) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Preview unavailable', 'Aperçu indisponible'));
    } finally {
      setLoading(false);
    }
  }
  return (
    <fieldset className="br-body" disabled={loading}>
      <div className="br-evidence">
        <label className="field">
          {t('Client contact', 'Contact client')}
          <select
            className="input"
            value={id}
            onChange={e => {
              select(e.target.value);
              setReview(undefined);
              setError('');
            }}
          >
            <option value="">—</option>
            {contacts.map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
                {doc.access.some(a => a.contactId === c.id && a.released) ? ' · ' + t('Released', 'Partagé') : ''}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <button
            className="btn btn-secondary"
            disabled={!access?.released && !selected.portalEnabled}
            onClick={() => {
              setReview(undefined);
              void submit({ action: 'access', revision: access?.revision ?? 0, documentId: doc.id, contactId: id, released: !access?.released });
            }}
          >
            {access?.released ? t('Revoke access', 'Révoquer l’accès') : t('Release in portal', 'Partager sur le portail')}
          </button>
        )}
      </div>
      {(!contacts.length || (selected && !selected.portalEnabled)) && (
        <p>{t('Enable portal sign-in for this contact first.', 'Activez d’abord l’accès de ce contact au portail.')}</p>
      )}
      {selected?.portalEnabled && access?.released && canNotify && (
        <>
          <div className="br-evidence">
            <label className="field">
              {t('Delivery method', 'Mode de remise')}
              <select
                className="input"
                value={channel}
                onChange={e => {
                  choose(e.target.value as DeliveryTarget['channel']);
                  setReview(undefined);
                  setError('');
                }}
              >
                <option value="email">{t('Email', 'Courriel')}</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="manual">{t('Manual delivery', 'Remise manuelle')}</option>
              </select>
            </label>
            {last && <strong>{statusLabel(t, last.state)}</strong>}
            {retryable && channel !== 'manual' && (
              <button className="btn btn-secondary" onClick={() => void preview()}>
                {t('Preview message', 'Aperçu du message')}
              </button>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
          {retryable && channel === 'manual' && <Evidence target={target} revision={0} submit={submit} />}
          {retryable && review && (
            <div className="br-terms">
              <strong>
                {selected.name} · {review.recipient}
              </strong>
              <p>{review.message}</p>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setReview(undefined);
                  void submit({ action: 'send', target, revision: last?.revision ?? 0, preview: review.token });
                }}
              >
                {t('Authorise send', 'Autoriser l’envoi')}
              </button>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

export function Delivery({
  desk,
  data,
  selected,
  canRenew,
  onPolicy,
  renew,
  reload,
}: {
  desk: DeliveryDesk;
  data: PolicyRegister;
  selected: string;
  canRenew: boolean;
  onPolicy: (id: string) => void;
  renew: (id: string) => void;
  reload: () => Promise<unknown>;
}) {
  const t = useText(),
    { date, locale } = useLocale(),
    { toast } = useToast();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [chosen, choose] = useState(selected);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const policy = data.policies.find(p => p.id === chosen);
  const contacts = data.customers.find(c => c.id === policy?.customerId)?.contacts ?? [];
  const docs = desk.documents.filter(d => d.policyId === chosen);
  const history = desk.history.filter(h => h.policyId === chosen);
  const current = currentDeliveries(history),
    uncertain = uncertainDeliveries(desk.history);
  const labels = {
    debit: t('Debit note', 'Note de débit'),
    receipt: t('Premium receipt', 'Reçu de prime'),
    policy: t('Policy', 'Police'),
    coverNote: t('Cover note', 'Note de couverture'),
  };
  const version = desk.files.find(f => f.policyId === chosen)?.revision ?? 0;
  async function submit(input: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const key = JSON.stringify(input);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      const parsed = insuranceDeliveryCommand.safeParse({ ...input, setupRevision: data.setupRevision, requestId: retry.current.requestId });
      if (!parsed.success) throw new Error(t('Check the values and try again.', 'Vérifiez les valeurs.'));
      await apiFetch(deliveryPath, { method: 'POST', body: JSON.stringify(parsed.data) });
      retry.current = null;
      toast(t('Saved', 'Enregistré'));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Unable to save', 'Enregistrement impossible'));
    } finally {
      await reload();
      setBusy(false);
    }
  }
  function upload(file: File) {
    if (!policy) return;
    if (file.size > 5 * 1024 * 1024) {
      setError(t('Choose a PDF up to 5 MB.', 'Choisissez un PDF de 5 Mo maximum.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () =>
      void submit({ action: 'file', revision: version, policyId: policy.id, policyRevision: policy.revision, pdf: String(reader.result).split(',')[1] });
    reader.onerror = () => setError(t('Unable to read file', 'Fichier illisible'));
    reader.readAsDataURL(file);
  }
  const locked = !!policy && (data.cancelled.includes(chosen) || data.pendingCorrections.includes(chosen));
  return (
    <fieldset className="br-body" disabled={busy}>
      {error && (
        <p role="alert" className="br-error">
          {error}
        </p>
      )}
      {(canRenew || data.canManage) && (
        <section className="sblock">
          <h2>{t('Renewal reminders', 'Rappels de renouvellement')}</h2>
          {data.canManage && (
            <form
              className="br-evidence"
              key={desk.schedule.revision}
              onSubmit={e => {
                const days = fields(e)('days');
                void submit({ action: 'schedule', revision: desk.schedule.revision, days: days ? days.split(',').map(Number) : [] });
              }}
            >
              <Field
                label={t('Days before expiry (comma separated, blank to pause)', 'Jours avant échéance (séparés par une virgule, vide pour suspendre)')}
                name="days"
                defaultValue={desk.schedule.days.join(', ')}
                optional
              />
              <button className="btn btn-secondary">{t('Save reminders', 'Enregistrer les rappels')}</button>
            </form>
          )}
          {canRenew && !desk.reminders.length && <p className="muted">{t('No reminders due.', 'Aucun rappel à traiter.')}</p>}
          {desk.reminders.map(r => {
            const p = data.policies.find(p => p.id === r.policyId);
            return (
              p && (
                <div className="br-actions br-change" key={p.id}>
                  <button className="btn" onClick={() => onPolicy(p.id)}>
                    {p.customer} · {p.policyNumber ?? p.reference}
                  </button>
                  <span>
                    {date(p.expiry)} · {r.remaining} {t('days remaining', 'jours restants')}
                  </span>
                  <button className="btn btn-secondary" onClick={() => renew(p.id)}>
                    {t('Start renewal draft', 'Préparer le renouvellement')}
                  </button>
                </div>
              )
            );
          })}
        </section>
      )}
      {data.canDocument && (
        <section className="sblock">
          <h2>{t('Client documents', 'Documents clients')}</h2>
          {!!uncertain.length && (
            <div className="br-terms">
              <strong className="br-urgent">{t('Check these sends with the provider', 'Vérifiez ces envois auprès du prestataire')}</strong>
              {uncertain.map(h => (
                <div className="br-actions" key={h.documentId + h.contactId + h.channel}>
                  <button className="btn btn-secondary" onClick={() => choose(h.policyId)}>
                    {data.policies.find(p => p.id === h.policyId)?.customer} · {h.number} · {h.channel}
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="muted">
            {t(
              'Release each document to a named portal contact. Messages direct them to sign in.',
              'Partagez chaque document avec un contact du portail. Les messages invitent à se connecter.',
            )}
          </p>
          <label className="field">
            {t('Policy', 'Police')}
            <select
              className="input"
              value={chosen}
              onChange={e => {
                choose(e.target.value);
                setError('');
              }}
            >
              <option value="">—</option>
              {data.policies.map(p => (
                <option key={p.id} value={p.id}>
                  {p.customer} · {p.policyNumber ?? p.reference}
                </option>
              ))}
            </select>
          </label>
          {policy && (
            <button className="btn btn-secondary" onClick={() => onPolicy(chosen)}>
              {t('View policy', 'Voir la police')}
            </button>
          )}
          {policy?.cover && !locked && (
            <details className="br-books" key={chosen + version}>
              <summary>{version ? t('Replace original PDF', 'Remplacer le PDF original') : t('Upload original PDF', 'Ajouter le PDF original')}</summary>
              <p>
                {policy.cover.original} · {new Date(policy.cover.issuedAt).toLocaleDateString(locale)}
              </p>
              {version > 0 && (
                <p>{t('Replacing the original ends access to the previous version.', 'Le remplacement retire l’accès à la version précédente.')}</p>
              )}
              <form
                className="br-evidence"
                onSubmit={e => {
                  e.preventDefault();
                  const file = new FormData(e.currentTarget).get('pdf');
                  if (file instanceof File) upload(file);
                }}
              >
                <label className="field">
                  {t('Insurer PDF, up to 5 MB', 'PDF de l’assureur, 5 Mo maximum')}
                  <input type="file" name="pdf" accept="application/pdf" required />
                </label>
                <button className="btn btn-secondary">{t('Save original', 'Enregistrer l’original')}</button>
              </form>
            </details>
          )}
          {policy && !docs.length && <p>{t('No documents available for release.', 'Aucun document à partager.')}</p>}
          {docs.map(doc => (
            <details key={doc.id} className="br-receipt">
              <summary>
                {labels[doc.kind]} · {doc.number} · {new Date(doc.issuedAt).toLocaleDateString(locale)}
              </summary>
              <a className="btn btn-secondary" href={deliveryPath + '/' + doc.id}>
                <Download size={15} />
                {t('Review PDF', 'Vérifier le PDF')}
              </a>
              <Recipient doc={doc} contacts={contacts} canNotify={data.canNotify} submit={submit} history={history} />
            </details>
          ))}
          {!!history.length && (
            <div className="br-books">
              <h3>{t('Delivery history', 'Historique des envois')}</h3>
              {history.map((h, i) => {
                const { documentId, channel, contactId } = h;
                const latest = current.has(h);
                return (
                  <div key={i} className="br-change">
                    <strong>
                      {h.number} · {contacts.find(c => c.id === contactId)?.name} · {channel} · {statusLabel(t, h.state)}
                    </strong>
                    <p>
                      {new Date(h.deliveredAt ?? h.at).toLocaleString(locale)} {h.reason} {h.evidence}
                    </p>
                    {latest && h.state === 'uncertain' && <Evidence target={{ documentId, channel, contactId }} revision={h.revision} submit={submit} />}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </fieldset>
  );
}
