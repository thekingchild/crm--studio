import type { FormEvent, ReactNode } from 'react';
import { useLocale } from '../../components/Localization.js';
export function useText() {
  const { locale } = useLocale();
  return (en: string, fr: string) => (locale === 'fr-FR' ? fr : en);
}
export function fields(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  return (key: string) => String(values.get(key) ?? '').trim();
}
export function Field({
  name,
  label,
  type = 'text',
  optional = false,
  defaultValue,
  children,
}: {
  name: string;
  label: string;
  type?: string;
  optional?: boolean;
  defaultValue?: string;
  children?: ReactNode;
}) {
  const props = { name, defaultValue, required: !optional, className: 'input' };
  return (
    <label className="field">
      {label}
      {children ? (
        <select {...props}>
          <option value="">—</option>
          {children}
        </select>
      ) : type === 'textarea' ? (
        <textarea {...props} rows={3} maxLength={2000} />
      ) : (
        <input
          {...props}
          step={type === 'datetime-local' ? 1 : undefined}
          autoComplete="off"
          type={type === 'decimal' ? 'text' : type}
          inputMode={type === 'decimal' ? 'decimal' : undefined}
        />
      )}
    </label>
  );
}
