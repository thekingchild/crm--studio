import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Edit3, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_TYPES,
  type CustomFieldDefinitionDto,
  type CustomFieldEntity,
  type CustomFieldType,
} from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const ENTITY_LABELS: Record<CustomFieldEntity, string> = {
  customer: 'Customers',
  contact: 'Contacts',
  lead: 'Leads',
  project: 'Projects',
  task: 'Tasks',
  invoice: 'Invoices',
  estimate: 'Estimates',
  proposal: 'Proposals',
  contract: 'Contracts',
  expense: 'Expenses',
  ticket: 'Helpdesk Tickets',
};

const TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Single-Line Text',
  textarea: 'Multi-Line Text',
  number: 'Number',
  currency: 'Currency Amount',
  date: 'Date',
  datetime: 'Date & Time',
  select: 'Dropdown (Single)',
  multiselect: 'Multi-Select Tags',
  boolean: 'Checkbox (Yes/No)',
  url: 'Website URL',
  email: 'Email Address',
  phone: 'Phone Number',
};

interface FieldDraft {
  entityType: CustomFieldEntity;
  label: string;
  key: string;
  fieldType: CustomFieldType;
  optionsText: string;
  placeholder: string;
  helpText: string;
  defaultValue: string;
  isRequired: boolean;
  showInTable: boolean;
  showInPortal: boolean;
  showOnPdf: boolean;
  isActive: boolean;
  sortOrder: number;
}

const EMPTY_DRAFT: FieldDraft = {
  entityType: 'customer',
  label: '',
  key: '',
  fieldType: 'text',
  optionsText: '',
  placeholder: '',
  helpText: '',
  defaultValue: '',
  isRequired: false,
  showInTable: false,
  showInPortal: false,
  showOnPdf: false,
  isActive: true,
  sortOrder: 0,
};

function toSlugKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

export function CustomFieldsSettingsSection() {
  const { can } = useAuth();
  const canManage = can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [activeEntity, setActiveEntity] = useState<CustomFieldEntity | 'all'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [draft, setDraft] = useState<FieldDraft>(EMPTY_DRAFT);

  const fieldsQuery = useQuery({
    queryKey: ['custom-fields', 'all'],
    queryFn: () => apiFetch<{ fields: CustomFieldDefinitionDto[] }>('/api/v1/custom-fields'),
  });

  const allFields = fieldsQuery.data?.fields ?? [];
  const filteredFields = activeEntity === 'all' ? allFields : allFields.filter(f => f.entityType === activeEntity);

  const createMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch<{ field: CustomFieldDefinitionDto }>('/api/v1/custom-fields', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['custom-fields'] });
      toast('Custom field created');
      setShowForm(false);
      setEditingId(null);
      setDraft(EMPTY_DRAFT);
    },
    onError: (err: Error) => toast(err.message),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      apiFetch<{ field: CustomFieldDefinitionDto }>(`/api/v1/custom-fields/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['custom-fields'] });
      toast('Custom field updated');
      setShowForm(false);
      setEditingId(null);
      setDraft(EMPTY_DRAFT);
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/custom-fields/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['custom-fields'] });
      toast('Custom field deleted');
    },
    onError: (err: Error) => toast(err.message),
  });

  function openNew() {
    setEditingId(null);
    setDraft({
      ...EMPTY_DRAFT,
      entityType: activeEntity === 'all' ? 'customer' : activeEntity,
      sortOrder: filteredFields.length,
    });
    setShowForm(true);
  }

  function openEdit(f: CustomFieldDefinitionDto) {
    setEditingId(f.id);
    setDraft({
      entityType: f.entityType,
      label: f.label,
      key: f.key,
      fieldType: f.fieldType,
      optionsText: f.options.join(', '),
      placeholder: f.placeholder ?? '',
      helpText: f.helpText ?? '',
      defaultValue: f.defaultValue ?? '',
      isRequired: f.isRequired,
      showInTable: Boolean(f.showInTable),
      showInPortal: Boolean(f.showInPortal),
      showOnPdf: Boolean(f.showOnPdf),
      isActive: f.isActive !== false,
      sortOrder: f.sortOrder ?? 0,
    });
    setShowForm(true);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const options =
      draft.fieldType === 'select' || draft.fieldType === 'multiselect'
        ? draft.optionsText
            .split(/[,\n]/)
            .map(s => s.trim())
            .filter(Boolean)
        : [];
    const payload = {
      entityType: draft.entityType,
      label: draft.label.trim(),
      key: (draft.key.trim() || toSlugKey(draft.label)) || 'custom_field',
      fieldType: draft.fieldType,
      options,
      placeholder: draft.placeholder.trim(),
      helpText: draft.helpText.trim(),
      defaultValue: draft.defaultValue.trim(),
      isRequired: draft.isRequired,
      showInTable: draft.showInTable,
      showInPortal: draft.showInPortal,
      showOnPdf: draft.showOnPdf,
      isActive: draft.isActive,
      sortOrder: Number(draft.sortOrder) || 0,
    };
    if (editingId) {
      updateMut.mutate({ id: editingId, payload });
    } else {
      createMut.mutate(payload);
    }
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="col grow">
          <h1>Custom Fields</h1>
          <p className="lead" style={{ marginBottom: 4 }}>
            Extend CRM Studio with structured custom fields across Customers, Contacts, Leads, Projects, Tasks, Billing Documents, Expenses, and
            Helpdesk Tickets.
          </p>
        </div>
        {canManage && (
          <button type="button" className="btn btn-primary btn-sm" onClick={openNew}>
            <Plus size={14} /> Add Custom Field
          </button>
        )}
      </div>

      {/* Entity Area Filter Pills */}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`btn btn-sm ${activeEntity === 'all' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setActiveEntity('all')}
        >
          All Areas ({allFields.length})
        </button>
        {CUSTOM_FIELD_ENTITIES.map(ent => {
          const count = allFields.filter(f => f.entityType === ent).length;
          return (
            <button
              key={ent}
              type="button"
              className={`btn btn-sm ${activeEntity === ent ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setActiveEntity(ent)}
            >
              {ENTITY_LABELS[ent]} {count > 0 ? `(${count})` : ''}
            </button>
          );
        })}
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="panel" style={{ padding: 16 }}>
          <div className="row" style={{ marginBottom: 12 }}>
            <strong>{editingId ? 'Edit Custom Field' : 'Create Custom Field'}</strong>
            <span className="sp" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>
              <X size={14} /> Cancel
            </button>
          </div>
          <div className="grid3" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Application Area</label>
              <select
                className="input"
                value={draft.entityType}
                disabled={Boolean(editingId)}
                onChange={e => setDraft(p => ({ ...p, entityType: e.target.value as CustomFieldEntity }))}
              >
                {CUSTOM_FIELD_ENTITIES.map(ent => (
                  <option key={ent} value={ent}>
                    {ENTITY_LABELS[ent]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">Field Label *</label>
              <input
                className="input"
                required
                placeholder="e.g. Industry Sector, Cost Center, PO Reference"
                value={draft.label}
                onChange={e => setDraft(p => ({ ...p, label: e.target.value, key: editingId ? p.key : toSlugKey(e.target.value) }))}
              />
            </div>
            <div className="field">
              <label className="label">Field Type</label>
              <select
                className="input"
                value={draft.fieldType}
                onChange={e => setDraft(p => ({ ...p, fieldType: e.target.value as CustomFieldType }))}
              >
                {CUSTOM_FIELD_TYPES.map(t => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {(draft.fieldType === 'select' || draft.fieldType === 'multiselect') && (
            <div className="field" style={{ marginTop: 10 }}>
              <label className="label">Options (comma or newline separated)</label>
              <textarea
                className="input"
                rows={2}
                placeholder="Enterprise, Mid-Market, SMB, Government"
                value={draft.optionsText}
                onChange={e => setDraft(p => ({ ...p, optionsText: e.target.value }))}
              />
            </div>
          )}

          <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
            <div className="field">
              <label className="label">Placeholder</label>
              <input
                className="input"
                placeholder="Optional input hint…"
                value={draft.placeholder}
                onChange={e => setDraft(p => ({ ...p, placeholder: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">Default Value</label>
              <input
                className="input"
                placeholder="Optional default…"
                value={draft.defaultValue}
                onChange={e => setDraft(p => ({ ...p, defaultValue: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">Help Text</label>
              <input
                className="input"
                placeholder="Displayed below field input"
                value={draft.helpText}
                onChange={e => setDraft(p => ({ ...p, helpText: e.target.value }))}
              />
            </div>
          </div>

          <div className="row" style={{ gap: 16, flexWrap: 'wrap', marginTop: 12 }}>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={draft.isRequired} onChange={e => setDraft(p => ({ ...p, isRequired: e.target.checked }))} />
              Required
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={draft.showInTable} onChange={e => setDraft(p => ({ ...p, showInTable: e.target.checked }))} />
              Show in table columns
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={draft.showInPortal} onChange={e => setDraft(p => ({ ...p, showInPortal: e.target.checked }))} />
              Visible in Client Portal
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={draft.showOnPdf} onChange={e => setDraft(p => ({ ...p, showOnPdf: e.target.checked }))} />
              Include on PDF documents
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={draft.isActive} onChange={e => setDraft(p => ({ ...p, isActive: e.target.checked }))} />
              Active
            </label>
            <span className="sp" />
            <button type="submit" className="btn btn-primary btn-sm" disabled={createMut.isPending || updateMut.isPending}>
              <Check size={14} /> {editingId ? 'Save Changes' : 'Create Field'}
            </button>
          </div>
        </form>
      )}

      {filteredFields.length === 0 ? (
        <EmptyState
          icon={<SlidersHorizontal size={22} />}
          title="No custom fields configured yet"
          text="Create custom fields to capture industry-specific metadata across CRM records, billing documents, expenses, and support tickets."
        />
      ) : (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="perm-t" style={{ minWidth: 740 }}>
            <thead>
              <tr>
                <th>Area</th>
                <th>Label &amp; Key</th>
                <th>Type</th>
                <th>Visibility &amp; Rules</th>
                <th>Status</th>
                {canManage && <th style={{ textAlign: 'right' }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {filteredFields.map(f => (
                <tr key={f.id}>
                  <td>
                    <span className="badge blue">{ENTITY_LABELS[f.entityType]}</span>
                  </td>
                  <td>
                    <div className="col" style={{ gap: 2 }}>
                      <strong>{f.label}</strong>
                      <code className="faint" style={{ fontSize: 11 }}>{f.key}</code>
                    </div>
                  </td>
                  <td>
                    <div className="col" style={{ gap: 2 }}>
                      <span>{TYPE_LABELS[f.fieldType]}</span>
                      {f.options.length > 0 && (
                        <span className="faint" style={{ fontSize: 11 }}>
                          {f.options.slice(0, 4).join(', ')}
                          {f.options.length > 4 ? ` +${f.options.length - 4}` : ''}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                      {f.isRequired && <span className="badge red">Required</span>}
                      {f.showInTable && <span className="badge">Table</span>}
                      {f.showInPortal && <span className="badge green">Portal</span>}
                      {f.showOnPdf && <span className="badge">PDF</span>}
                      {!f.isRequired && !f.showInTable && !f.showInPortal && !f.showOnPdf && <span className="faint">Standard</span>}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${f.isActive !== false ? 'green' : ''}`}>{f.isActive !== false ? 'Active' : 'Disabled'}</span>
                  </td>
                  {canManage && (
                    <td style={{ textAlign: 'right' }}>
                      <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(f)} title="Edit field">
                          <Edit3 size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: 'var(--red)' }}
                          onClick={() => deleteMut.mutate(f.id)}
                          title="Delete field"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
