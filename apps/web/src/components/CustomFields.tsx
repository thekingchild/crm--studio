import { useQuery } from '@tanstack/react-query';
import { type CustomFieldDefinitionDto, type CustomFieldEntity } from '@crm-studio/shared';
import { apiFetch } from '../lib/api.js';

export function useCustomFieldDefinitions(entityType: CustomFieldEntity, enabled = true) {
  return useQuery({
    queryKey: ['custom-fields', entityType],
    queryFn: () => apiFetch<{ fields: CustomFieldDefinitionDto[] }>(`/api/v1/custom-fields?entityType=${encodeURIComponent(entityType)}`),
    enabled,
    staleTime: 60_000,
  });
}

export function CustomFieldsInputs({
  entityType,
  values,
  onChange,
  disabled = false,
}: {
  entityType: CustomFieldEntity;
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  const q = useCustomFieldDefinitions(entityType);
  const fields = (q.data?.fields ?? []).filter(f => f.isActive !== false).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  if (fields.length === 0) return null;

  function setVal(fieldKey: string, val: unknown) {
    onChange({ ...values, [fieldKey]: val });
  }

  return (
    <div className="col" style={{ gap: 10, marginTop: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
      <div className="faint" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
        Custom Fields
      </div>
      <div className="grid2" style={{ gap: 10 }}>
        {fields.map(field => {
          const current = values[field.key] ?? field.defaultValue ?? '';
          if (field.fieldType === 'boolean') {
            return (
              <label key={field.id} className="row" style={{ gap: 8, fontSize: 13, alignItems: 'center', paddingTop: 18 }}>
                <input type="checkbox" checked={Boolean(current)} disabled={disabled} onChange={e => setVal(field.key, e.target.checked)} />
                <span>
                  {field.label}
                  {field.isRequired && <span style={{ color: 'var(--red)' }}> *</span>}
                </span>
              </label>
            );
          }

          if (field.fieldType === 'textarea') {
            return (
              <div key={field.id} className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="label">
                  {field.label}
                  {field.isRequired && <span style={{ color: 'var(--red)' }}> *</span>}
                </label>
                <textarea
                  className="input"
                  rows={2}
                  disabled={disabled}
                  required={field.isRequired}
                  placeholder={field.placeholder || ''}
                  value={String(current ?? '')}
                  onChange={e => setVal(field.key, e.target.value)}
                />
                {field.helpText && (
                  <span className="faint" style={{ fontSize: 11 }}>
                    {field.helpText}
                  </span>
                )}
              </div>
            );
          }

          if (field.fieldType === 'select') {
            return (
              <div key={field.id} className="field">
                <label className="label">
                  {field.label}
                  {field.isRequired && <span style={{ color: 'var(--red)' }}> *</span>}
                </label>
                <select
                  className="input"
                  disabled={disabled}
                  required={field.isRequired}
                  value={String(current ?? '')}
                  onChange={e => setVal(field.key, e.target.value)}
                >
                  <option value="">{field.placeholder || 'Select option…'}</option>
                  {field.options.map(opt => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
                {field.helpText && (
                  <span className="faint" style={{ fontSize: 11 }}>
                    {field.helpText}
                  </span>
                )}
              </div>
            );
          }

          if (field.fieldType === 'multiselect') {
            const selected = Array.isArray(current) ? current.map(String) : [];
            return (
              <div key={field.id} className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="label">
                  {field.label}
                  {field.isRequired && <span style={{ color: 'var(--red)' }}> *</span>}
                </label>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {field.options.map(opt => {
                    const active = selected.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        disabled={disabled}
                        className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                        onClick={() => {
                          const next = active ? selected.filter(x => x !== opt) : [...selected, opt];
                          setVal(field.key, next);
                        }}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
                {field.helpText && (
                  <span className="faint" style={{ fontSize: 11 }}>
                    {field.helpText}
                  </span>
                )}
              </div>
            );
          }

          const htmlType =
            field.fieldType === 'number' || field.fieldType === 'currency'
              ? 'number'
              : field.fieldType === 'date'
                ? 'date'
                : field.fieldType === 'datetime'
                  ? 'datetime-local'
                  : field.fieldType === 'email'
                    ? 'email'
                    : field.fieldType === 'url'
                      ? 'url'
                      : field.fieldType === 'phone'
                        ? 'tel'
                        : 'text';

          return (
            <div key={field.id} className="field">
              <label className="label">
                {field.label}
                {field.isRequired && <span style={{ color: 'var(--red)' }}> *</span>}
              </label>
              <input
                type={htmlType}
                step={field.fieldType === 'currency' ? '0.01' : field.fieldType === 'number' ? 'any' : undefined}
                className="input"
                disabled={disabled}
                required={field.isRequired}
                placeholder={field.placeholder || ''}
                value={String(current ?? '')}
                onChange={e =>
                  setVal(
                    field.key,
                    field.fieldType === 'number' || field.fieldType === 'currency' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value,
                  )
                }
              />
              {field.helpText && (
                <span className="faint" style={{ fontSize: 11 }}>
                  {field.helpText}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CustomFieldsDisplay({ entityType, values }: { entityType: CustomFieldEntity; values?: Record<string, unknown> }) {
  const q = useCustomFieldDefinitions(entityType);
  if (!values || Object.keys(values).length === 0) return null;
  const fields = (q.data?.fields ?? []).filter(f => {
    const v = values[f.key];
    return v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
  });
  if (fields.length === 0) return null;

  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
      {fields.map(f => {
        const raw = values[f.key];
        const formatted = Array.isArray(raw) ? raw.join(', ') : typeof raw === 'boolean' ? (raw ? 'Yes' : 'No') : String(raw);
        return (
          <span key={f.id} className="badge" title={f.helpText || f.label}>
            <strong>{f.label}:</strong>&nbsp;{formatted}
          </span>
        );
      })}
    </div>
  );
}
