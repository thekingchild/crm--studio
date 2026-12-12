import { useMemo, useState } from 'react';

export interface CountryDialCode {
  iso: string;
  name: string;
  dial: string;
}

export const COUNTRY_DIAL_CODES: readonly CountryDialCode[] = [
  { iso: 'NG', name: 'Nigeria', dial: '+234' },
  { iso: 'US', name: 'United States', dial: '+1' },
  { iso: 'GB', name: 'United Kingdom', dial: '+44' },
  { iso: 'GH', name: 'Ghana', dial: '+233' },
  { iso: 'KE', name: 'Kenya', dial: '+254' },
  { iso: 'ZA', name: 'South Africa', dial: '+27' },
  { iso: 'AE', name: 'UAE', dial: '+971' },
  { iso: 'CA', name: 'Canada', dial: '+1' },
  { iso: 'DE', name: 'Germany', dial: '+49' },
  { iso: 'FR', name: 'France', dial: '+33' },
  { iso: 'NL', name: 'Netherlands', dial: '+31' },
  { iso: 'IE', name: 'Ireland', dial: '+353' },
  { iso: 'IN', name: 'India', dial: '+91' },
  { iso: 'AU', name: 'Australia', dial: '+61' },
  { iso: 'SG', name: 'Singapore', dial: '+65' },
  { iso: 'EG', name: 'Egypt', dial: '+20' },
  { iso: 'RW', name: 'Rwanda', dial: '+250' },
  { iso: 'UG', name: 'Uganda', dial: '+256' },
  { iso: 'TZ', name: 'Tanzania', dial: '+255' },
  { iso: 'BR', name: 'Brazil', dial: '+55' },
  { iso: 'ES', name: 'Spain', dial: '+34' },
  { iso: 'IT', name: 'Italy', dial: '+39' },
  { iso: 'SA', name: 'Saudi Arabia', dial: '+966' },
  { iso: 'PK', name: 'Pakistan', dial: '+92' },
];

// Longest dial codes first so "+234" matches before "+2"
const SORTED_BY_DIAL_LEN = [...COUNTRY_DIAL_CODES].sort((a, b) => b.dial.length - a.dial.length);

export function splitE164(raw: string, fallbackDial = '+234'): { dial: string; national: string } {
  const cleaned = (raw || '').trim().replace(/[\s()-]+/g, '');
  if (!cleaned) return { dial: fallbackDial, national: '' };
  if (cleaned.startsWith('+')) {
    const match = SORTED_BY_DIAL_LEN.find(c => cleaned.startsWith(c.dial));
    if (match) {
      return { dial: match.dial, national: cleaned.slice(match.dial.length).replace(/\D/g, '') };
    }
    const generic = cleaned.match(/^(\+\d{1,4})(\d*)$/);
    if (generic?.[1]) {
      return { dial: generic[1], national: generic[2] ?? '' };
    }
  }
  return { dial: fallbackDial, national: cleaned.replace(/\D/g, '') };
}

export function combineE164(dial: string, nationalRaw: string): string {
  const digits = nationalRaw.replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) return '';
  const cleanDial = dial.startsWith('+') ? dial : `+${dial.replace(/\D/g, '')}`;
  return `${cleanDial}${digits}`;
}

export function isValidE164(value: string): boolean {
  if (!value) return true;
  return /^\+[1-9]\d{6,14}$/.test(value);
}

/**
 * International E.164 phone & WhatsApp input with country dial-code selector and live validation.
 */
export function InternationalPhoneInput({
  value,
  onChange,
  defaultDial = '+234',
  placeholder = '801 234 5678',
  whatsappHint = false,
  required = false,
  id,
}: {
  value: string;
  onChange: (e164: string) => void;
  defaultDial?: string;
  placeholder?: string;
  whatsappHint?: boolean;
  required?: boolean;
  id?: string;
}) {
  const [selectedDial, setSelectedDial] = useState(defaultDial);
  const parsed = useMemo(() => splitE164(value, selectedDial), [value, selectedDial]);
  const valid = isValidE164(value);

  return (
    <div className="col" style={{ gap: 3 }}>
      <div className="row" style={{ gap: 6 }}>
        <select
          className="input"
          aria-label="Country dial code"
          style={{ width: 112, flexShrink: 0, paddingLeft: 6, paddingRight: 4, fontSize: 12.5 }}
          value={parsed.dial}
          onChange={e => {
            const nextDial = e.target.value;
            setSelectedDial(nextDial);
            onChange(parsed.national ? combineE164(nextDial, parsed.national) : '');
          }}
        >
          {!COUNTRY_DIAL_CODES.some(c => c.dial === parsed.dial) && <option value={parsed.dial}>{parsed.dial}</option>}
          {COUNTRY_DIAL_CODES.map(c => (
            <option key={`${c.iso}-${c.dial}`} value={c.dial}>
              {c.iso} {c.dial}
            </option>
          ))}
        </select>
        <input
          id={id}
          type="tel"
          autoComplete="tel-national"
          aria-invalid={!valid}
          className="input grow"
          placeholder={placeholder}
          value={parsed.national}
          required={required}
          onChange={e => {
            const raw = e.target.value;
            // If user pastes a full "+..." international number, parse its dial code automatically
            if (raw.trim().startsWith('+')) {
              const pasted = splitE164(raw, parsed.dial);
              setSelectedDial(pasted.dial);
              onChange(combineE164(pasted.dial, pasted.national));
            } else {
              onChange(combineE164(parsed.dial, raw));
            }
          }}
        />
      </div>
      {value && (
        <span style={{ fontSize: 11, color: valid ? 'var(--green)' : 'var(--amber)' }}>
          {valid
            ? `${whatsappHint ? 'WhatsApp E.164' : 'International'}: ${value}`
            : `Enter a valid international number (7–15 digits, e.g. ${parsed.dial}8012345678)`}
        </span>
      )}
    </div>
  );
}
