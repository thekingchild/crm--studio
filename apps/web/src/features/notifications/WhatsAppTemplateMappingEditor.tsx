import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  NOTIFICATION_MERGE_VARIABLES,
  WHATSAPP_EVENT_FIELDS,
  type NotificationDeliveryLogDto,
  type NotificationTemplateDto,
  type WhatsappCatalogTemplate,
  type WhatsappMergeField,
  type WhatsappTemplateMapping,
  type WhatsappTemplatePreview,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';

type CatalogPage = { templates: WhatsappCatalogTemplate[]; next: string | null };
type TemplateEditorProps = { template: NotificationTemplateDto; canManage: boolean; onViewLogs: () => void };

const starterMappings: Record<string, readonly WhatsappMergeField[]> = {
  crm_proposal_sent: ['contact_name', 'document_number', 'workspace_name'],
  crm_contract_sent: ['contact_name', 'document_number', 'workspace_name'],
  crm_estimate_sent: ['contact_name', 'document_number', 'workspace_name'],
  crm_studio_invoice_issued: ['contact_name', 'document_number', 'amount_formatted', 'due_date'],
  crm_studio_invoice_overdue: ['contact_name', 'document_number', 'balance_due_formatted'],
  crm_studio_payment_received: ['contact_name', 'amount_formatted', 'document_number', 'receipt_number'],
  crm_studio_ticket_received: ['contact_name', 'ticket_number'],
  perfex_invoice: ['contact_name', 'amount_formatted', 'due_date', 'document_number', 'issue_date', 'amount_formatted', 'public_url'],
};

const defaultTemplates: Partial<Record<NotificationTemplateDto['eventType'], string>> = {
  'invoice.sent': 'crm_studio_invoice_issued',
  'invoice.overdue': 'crm_studio_invoice_overdue',
  'payment.receipt': 'crm_studio_payment_received',
  'ticket.created': 'crm_studio_ticket_received',
  'proposal.sent': 'crm_proposal_sent',
  'contract.sent': 'crm_contract_sent',
  'estimate.sent': 'crm_estimate_sent',
};

export function WhatsAppTemplateMappingEditor({ template, canManage, onViewLogs }: TemplateEditorProps) {
  const qc = useQueryClient();
  const [mapping, setMapping] = useState<WhatsappTemplateMapping | null>(template.whatsappMapping ?? null);
  const [isActive, setActive] = useState(template.isActive);
  const [attachPdf, setAttachPdf] = useState(template.attachPdf);
  const [verificationRecipient, setVerificationRecipient] = useState('');
  const [legacy, setLegacy] = useState({
    whatsappTemplateName: template.whatsappTemplateName,
    whatsappLanguage: template.whatsappLanguage,
    bodyText: template.bodyText,
  });
  const catalog = useInfiniteQuery({
    queryKey: ['notifications', 'whatsapp-catalog'],
    queryFn: ({ pageParam, signal }) =>
      apiFetch<CatalogPage>(`/api/v1/notifications/whatsapp-templates${pageParam ? `?after=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
    initialPageParam: '',
    getNextPageParam: page => page.next ?? undefined,
    enabled: canManage,
  });
  const options = catalog.data?.pages.flatMap(page => page.templates) ?? [];
  const selected = options.find(row => row.id === mapping?.templateId);
  const suggestedName = defaultTemplates[template.eventType];
  const mergeFields = WHATSAPP_EVENT_FIELDS[template.eventType] ?? NOTIFICATION_MERGE_VARIABLES;
  const complete = Boolean(selected && !selected.unsupported && selected.parameters.every(parameter => mapping?.fields[parameter.key]));
  const approved = selected?.status === 'APPROVED';

  const previewRequest = useMutation({
    mutationFn: (draft: WhatsappTemplateMapping) =>
      apiFetch<{ preview: WhatsappTemplatePreview }>('/api/v1/notifications/whatsapp-templates/preview', {
        method: 'POST',
        body: JSON.stringify({ eventType: template.eventType, mapping: draft }),
      }),
  });
  const preview = previewRequest.variables === mapping ? previewRequest.data?.preview : undefined;
  const test = useMutation({
    mutationFn: (draft: WhatsappTemplateMapping) =>
      apiFetch<{ log: NotificationDeliveryLogDto }>('/api/v1/notifications/whatsapp-templates/test', {
        method: 'POST',
        body: JSON.stringify({ eventType: template.eventType, mapping: draft, recipient: verificationRecipient.trim() }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'logs'] });
      void qc.invalidateQueries({ queryKey: ['notifications', 'usage'] });
    },
  });
  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ template: NotificationTemplateDto }>('/api/v1/notifications/templates', {
        method: 'PUT',
        body: JSON.stringify({ ...template, ...legacy, isActive, attachPdf, whatsappMapping: mapping }),
      }),
    onSuccess: result => {
      qc.setQueryData<{ templates: NotificationTemplateDto[] }>(['notifications', 'templates'], previous =>
        previous ? { templates: previous.templates.map(row => (row.id === result.template.id ? result.template : row)) } : previous,
      );
      void qc.invalidateQueries({ queryKey: ['notifications', 'templates'] });
    },
  });

  function selectTemplate(row: WhatsappCatalogTemplate | undefined) {
    previewRequest.reset();
    test.reset();
    save.reset();
    if (!row) {
      setMapping(null);
      if (template.whatsappMapping) setActive(false);
      return;
    }
    if (row.status !== 'APPROVED') setActive(false);
    const starter = starterMappings[row.name];
    const fields = Object.fromEntries(
      row.parameters.flatMap((parameter, index) => {
        const field = starter?.length === row.parameters.length ? starter[index] : undefined;
        return field ? [[parameter.key, field]] : [];
      }),
    );
    const buttons = Object.fromEntries(
      row.buttons.flatMap(button =>
        button.url?.endsWith('{{1}}') ? [[String(button.index), { source: 'public_url' as const, urlPrefix: button.url.slice(0, -5) }]] : [],
      ),
    );
    setMapping({ templateId: row.id, name: row.name, language: row.language, fields, buttons });
  }

  return (
    <section className="panel col" style={{ padding: 16, gap: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <strong>{template.name}</strong>
        <span className="sp" />
        {canManage && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={catalog.isFetching}
            onClick={() => {
              void catalog.refetch();
            }}
          >
            Refresh Meta templates
          </button>
        )}
      </div>
      {!canManage && <p className="faint">Only workspace admins can edit WhatsApp template mappings.</p>}
      {canManage && (
        <>
          <div className="field">
            <label className="label" htmlFor="whatsapp-template-mapping">
              Meta template and language
            </label>
            <select
              className="input"
              id="whatsapp-template-mapping"
              value={mapping?.templateId ?? ''}
              disabled={catalog.isPending || save.isPending}
              onChange={event => selectTemplate(options.find(row => row.id === event.target.value))}
            >
              <option value="">Choose a Meta template</option>
              {mapping && !selected && (
                <option value={mapping.templateId}>
                  {mapping.name} ({mapping.language})
                </option>
              )}
              {options.map(row => (
                <option key={row.id} value={row.id}>
                  {row.name} ({row.language}) · {row.status}
                  {row.name === suggestedName ? ' · CRM default' : ''}
                </option>
              ))}
            </select>
            {catalog.error && <span role="alert">{catalog.error.message}</span>}
            {catalog.hasNextPage && (
              <button type="button" className="btn btn-ghost btn-sm" disabled={catalog.isFetchingNextPage} onClick={() => void catalog.fetchNextPage()}>
                Load more templates
              </button>
            )}
          </div>

          {selected && (
            <>
              <p className="faint">
                Meta status {selected.status} · {selected.category}
              </p>
              {selected.unsupported && <p role="alert">{selected.unsupported}</p>}
              {selected.parameters.map(parameter => (
                <div className="field" key={parameter.key}>
                  <label className="label" htmlFor={`wa-map-${selected.id}-${parameter.key}`}>
                    {parameter.section === 'header' ? 'Header' : 'Message'} {`{{${parameter.token}}}`}
                  </label>
                  <select
                    className="input"
                    id={`wa-map-${selected.id}-${parameter.key}`}
                    value={mapping?.fields[parameter.key] ?? ''}
                    onChange={event => {
                      if (!mapping) return;
                      const field = event.target.value as WhatsappMergeField | '';
                      const fields = { ...mapping.fields };
                      if (field) fields[parameter.key] = field;
                      else delete fields[parameter.key];
                      setMapping({ ...mapping, fields });
                      previewRequest.reset();
                      test.reset();
                      save.reset();
                    }}
                  >
                    <option value="">Choose a CRM field</option>
                    {mergeFields.map(field => (
                      <option key={field} value={field}>
                        {field.replaceAll('_', ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {selected.buttons.length > 0 && (
                <div>
                  <strong>Template buttons</strong>
                  <ul>
                    {selected.buttons.map(button => {
                      const prefix = button.url?.endsWith('{{1}}') ? button.url.slice(0, -5) : null;
                      return (
                        <li key={button.index}>
                          {prefix ? (
                            <label className="field">
                              <span>
                                {button.index + 1}. {button.label}
                              </span>
                              <code>
                                {prefix}
                                {'{{1}}'}
                              </code>
                              <select
                                className="input"
                                value={mapping?.buttons?.[button.index]?.source ?? 'public_url'}
                                onChange={event => {
                                  if (!mapping) return;
                                  const source = event.target.value === 'pdf_url' ? 'pdf_url' : 'public_url';
                                  const buttons =
                                    mapping.buttons ??
                                    Object.fromEntries(
                                      selected.buttons.flatMap(row =>
                                        row.url?.endsWith('{{1}}')
                                          ? [[String(row.index), { source: 'public_url' as const, urlPrefix: row.url.slice(0, -5) }]]
                                          : [],
                                      ),
                                    );
                                  setMapping({ ...mapping, buttons: { ...buttons, [button.index]: { source, urlPrefix: prefix } } });
                                  previewRequest.reset();
                                  test.reset();
                                  save.reset();
                                }}
                              >
                                <option value="public_url">Public document link</option>
                                {mergeFields.includes('pdf_url') && <option value="pdf_url">Public PDF link</option>}
                              </select>
                            </label>
                          ) : (
                            <>
                              {button.index + 1}. {button.label}
                              {button.url && (
                                <>
                                  {' '}
                                  · Fixed Meta destination · <code>{button.url}</code>
                                </>
                              )}
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}

          {!mapping && (
            <details>
              <summary>Existing template settings</summary>
              <div className="col" style={{ gap: 8, marginTop: 8 }}>
                <label className="field">
                  Existing Meta template name
                  <input
                    className="input"
                    value={legacy.whatsappTemplateName}
                    onChange={event => setLegacy(prev => ({ ...prev, whatsappTemplateName: event.target.value }))}
                  />
                </label>
                <label className="field">
                  Existing template language
                  <input
                    className="input"
                    value={legacy.whatsappLanguage}
                    onChange={event => setLegacy(prev => ({ ...prev, whatsappLanguage: event.target.value }))}
                  />
                </label>
                <label className="field">
                  Plain-text fallback
                  <textarea
                    className="input"
                    rows={3}
                    value={legacy.bodyText}
                    onChange={event => setLegacy(prev => ({ ...prev, bodyText: event.target.value }))}
                  />
                </label>
              </div>
            </details>
          )}
          <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 6 }}>
              <input type="checkbox" checked={isActive} disabled={Boolean(mapping && !approved)} onChange={event => setActive(event.target.checked)} /> CRM
              notification active
            </label>
            <label className="row" style={{ gap: 6 }}>
              <input type="checkbox" checked={attachPdf} onChange={event => setAttachPdf(event.target.checked)} /> Include PDF when enabled
            </label>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!complete || previewRequest.isPending}
              onClick={() => {
                if (mapping) previewRequest.mutate(mapping);
              }}
            >
              Preview WhatsApp message
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={save.isPending || Boolean(mapping && (!complete || (isActive && !approved)))}
              onClick={() => save.mutate()}
            >
              Save template mapping
            </button>
          </div>
          {save.isSuccess && <span role="status">Template mapping saved.</span>}
          {save.error && <p role="alert">{save.error.message}</p>}
          {previewRequest.error && <p role="alert">{previewRequest.error.message}</p>}
          {preview && (
            <div className="panel col" style={{ padding: 14, gap: 8, whiteSpace: 'pre-wrap' }}>
              <strong>WhatsApp preview · sample data</strong>
              {preview.header && <strong>{preview.header}</strong>}
              <div>{preview.body}</div>
              {preview.footer && <span className="faint">{preview.footer}</span>}
              {preview.buttons.map((button, index) => (
                <div key={index}>
                  {button.label}
                  {button.url && ` · ${button.url}`}
                </div>
              ))}
            </div>
          )}
          {mapping && (
            <form
              className="col"
              style={{ gap: 8 }}
              onSubmit={event => {
                event.preventDefault();
                if (complete && approved) test.mutate(mapping);
              }}
            >
              <div className="field">
                <label className="label" htmlFor="whatsapp-mapping-test-recipient">
                  Test recipient you control
                </label>
                <input
                  className="input"
                  type="tel"
                  id="whatsapp-mapping-test-recipient"
                  value={verificationRecipient}
                  required
                  placeholder="+2348012345678"
                  onChange={event => setVerificationRecipient(event.target.value)}
                />
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="submit" className="btn btn-secondary btn-sm" disabled={!complete || !approved || test.isPending}>
                  Send mapping test
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onViewLogs}>
                  View delivery logs
                </button>
              </div>
            </form>
          )}
          {test.error && <p role="alert">{test.error.message}</p>}
          {test.data && (
            <p role="status">
              {test.data.log.status === 'sent' ? 'Accepted by Meta' : test.data.log.status}
              {test.data.log.errorMessage && ` · ${test.data.log.errorMessage}`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
