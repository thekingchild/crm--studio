import { Bell, Building2, Check, KeyRound, Monitor, Moon, Palette, Save, Shield, Sun, User as UserIcon } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_CLIENT_PORTAL_PREFERENCES,
  evaluatePasswordStrength,
  normalizeClientPortalPreferences,
  PORTAL_PERMISSION_KEYS,
  USER_DATE_FORMATS,
  type ClientPortalPreferencesDto,
  type PortalProfileDto,
  type PortalSessionPayload,
  type UserAccentKey,
  type UserDateFormat,
  type UserDensity,
  type UserThemeMode,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { ACCENT_SWATCHES } from '../pm/Pages.js';

type ClientProfileTab = 'personal' | 'company' | 'preferences' | 'security';

const COMMON_TIMEZONES = [
  'UTC',
  'Africa/Lagos',
  'Africa/Accra',
  'Africa/Nairobi',
  'Africa/Johannesburg',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Asia/Dubai',
  'Asia/Singapore',
];

const PERM_LABELS: Record<string, string> = {
  projects: 'Projects & Milestones',
  proposals: 'Proposals',
  estimates: 'Estimates',
  invoices: 'Invoices & Payments',
  credit_notes: 'Credit Notes',
  contracts: 'Contracts',
  documents: 'Documents & files',
  approvals: 'Approvals & signing',
  tickets: 'Support Tickets',
};

export function ClientProfilePage({
  session,
  onSessionUpdated,
  onApplyPortalAppearance,
}: {
  session: PortalSessionPayload;
  onSessionUpdated: (next: PortalSessionPayload) => void;
  onApplyPortalAppearance?: (prefs: { theme?: UserThemeMode; accent?: UserAccentKey; density?: UserDensity }) => void;
}) {
  const { toast } = useToast();
  const [tab, setTab] = useState<ClientProfileTab>('personal');
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<PortalProfileDto | null>(null);

  // Personal fields
  const [firstName, setFirstName] = useState(session.contact.firstName);
  const [lastName, setLastName] = useState(session.contact.lastName);
  const [title, setTitle] = useState(session.contact.title);
  const [phone, setPhone] = useState(session.contact.phone ?? '');
  const [whatsappPhone, setWhatsappPhone] = useState(session.contact.whatsappPhone ?? '');
  const [emailOptIn, setEmailOptIn] = useState(session.contact.emailOptIn ?? true);
  const [whatsappOptIn, setWhatsappOptIn] = useState(session.contact.whatsappOptIn ?? true);

  // Company fields (editable by primary contact)
  const [companyName, setCompanyName] = useState(session.customer.companyName);
  const [companyEmail, setCompanyEmail] = useState(session.customer.email);
  const [companyPhone, setCompanyPhone] = useState('');
  const [companyWhatsapp, setCompanyWhatsapp] = useState('');
  const [website, setWebsite] = useState('');
  const [taxId, setTaxId] = useState('');
  const [billStreet, setBillStreet] = useState('');
  const [billCity, setBillCity] = useState('');
  const [billState, setBillState] = useState('');
  const [billPostal, setBillPostal] = useState('');
  const [billCountry, setBillCountry] = useState('');

  // Preferences
  const [prefs, setPrefs] = useState<ClientPortalPreferencesDto>(
    normalizeClientPortalPreferences(session.contact.preferences as unknown as Record<string, unknown>),
  );

  // Password
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [saving, setSaving] = useState(false);

  async function loadProfile() {
    setLoading(true);
    try {
      const res = await apiFetch<{ profile: PortalProfileDto }>('/api/v1/portal/profile');
      const p = res.profile;
      setProfile(p);
      setFirstName(p.contact.firstName);
      setLastName(p.contact.lastName);
      setTitle(p.contact.title);
      setPhone(p.contact.phone);
      setWhatsappPhone(p.contact.whatsappPhone);
      setEmailOptIn(p.contact.emailOptIn);
      setWhatsappOptIn(p.contact.whatsappOptIn);

      setCompanyName(p.customer.companyName);
      setCompanyEmail(p.customer.email);
      setCompanyPhone(p.customer.phone);
      setCompanyWhatsapp(p.customer.whatsappPhone);
      setWebsite(p.customer.website);
      setTaxId(p.customer.taxId);
      setBillStreet(p.customer.billingAddress?.street ?? '');
      setBillCity(p.customer.billingAddress?.city ?? '');
      setBillState(p.customer.billingAddress?.state ?? '');
      setBillPostal(p.customer.billingAddress?.postalCode ?? '');
      setBillCountry(p.customer.billingAddress?.country ?? '');
      setPrefs(normalizeClientPortalPreferences(p.preferences as unknown as Record<string, unknown>));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to load client profile');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProfile();
  }, [session.contact.id]);

  async function savePersonal(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ profile: PortalProfileDto; session: PortalSessionPayload }>('/api/v1/portal/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          title: title.trim(),
          phone: phone.trim(),
          whatsappPhone: whatsappPhone.trim(),
        }),
      });
      setProfile(res.profile);
      onSessionUpdated(res.session);
      toast('Contact profile saved');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save contact profile');
    } finally {
      setSaving(false);
    }
  }

  async function saveCompany(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ profile: PortalProfileDto; session: PortalSessionPayload }>('/api/v1/portal/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          company: {
            companyName: companyName.trim(),
            email: companyEmail.trim(),
            phone: companyPhone.trim(),
            whatsappPhone: companyWhatsapp.trim(),
            website: website.trim(),
            taxId: taxId.trim(),
            billingAddress: {
              street: billStreet.trim(),
              city: billCity.trim(),
              state: billState.trim(),
              postalCode: billPostal.trim(),
              country: billCountry.trim(),
            },
          },
        }),
      });
      setProfile(res.profile);
      onSessionUpdated(res.session);
      toast('Company & billing details updated');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save company details');
    } finally {
      setSaving(false);
    }
  }

  async function savePreferences(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ profile: PortalProfileDto; session: PortalSessionPayload }>('/api/v1/portal/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          emailOptIn,
          whatsappOptIn,
          preferences: prefs,
        }),
      });
      setProfile(res.profile);
      onSessionUpdated(res.session);
      onApplyPortalAppearance?.({ theme: prefs.theme, accent: prefs.accent, density: prefs.density });
      toast('Portal preferences saved');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save preferences');
    } finally {
      setSaving(false);
    }
  }

  async function handlePasswordSave(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast('New passwords do not match');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/v1/portal/profile/password', {
        method: 'POST',
        body: JSON.stringify({
          ...(profile?.contact.hasPassword ? { currentPassword } : {}),
          newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      await loadProfile();
      toast(profile?.contact.hasPassword ? 'Portal password updated' : 'Portal password set');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to update password');
    } finally {
      setSaving(false);
    }
  }

  const initials = `${firstName[0] ?? ''}${lastName[0] ?? ''}`.toUpperCase() || session.contact.email[0]?.toUpperCase() || 'C';
  const pwStrength = evaluatePasswordStrength(newPassword);
  const canEditCompany = Boolean(profile?.contact.isPrimary ?? session.contact.isPrimary);
  const showCompany = canEditCompany || session.contact.permissions.invoices || session.contact.permissions.credit_notes;

  return (
    <div className="set">
      <nav className="set-nav" aria-label="Client profile sections">
        <div className="gh">Client Account</div>
        <button type="button" className={`sitem ${tab === 'personal' ? 'on' : ''}`} onClick={() => setTab('personal')}>
          <UserIcon size={15} /> Personal Profile
        </button>
        {showCompany && (
          <button type="button" className={`sitem ${tab === 'company' ? 'on' : ''}`} onClick={() => setTab('company')}>
            <Building2 size={15} /> Company &amp; Billing
          </button>
        )}
        <button type="button" className={`sitem ${tab === 'preferences' ? 'on' : ''}`} onClick={() => setTab('preferences')}>
          <Bell size={15} /> Preferences &amp; Alerts
        </button>
        <button type="button" className={`sitem ${tab === 'security' ? 'on' : ''}`} onClick={() => setTab('security')}>
          <Shield size={15} /> Security &amp; Password
        </button>
      </nav>

      <div className="set-body">
        <div className="set-in">
          {loading && !profile ? (
            <div className="panel" style={{ padding: 20 }}>
              <span className="muted">Loading your profile…</span>
            </div>
          ) : (
            <>
              {tab === 'personal' && (
                <>
                  <h1>Personal Profile</h1>
                  <p className="lead">Keep your contact details up to date and review your portal permissions.</p>

                  <div className="panel" style={{ padding: 18, marginBottom: 18 }}>
                    <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
                      <span className="av lg" style={{ ['--c' as string]: session.workspace.brandColor || 'var(--accent)' }}>
                        {initials}
                      </span>
                      <div className="col" style={{ gap: 3 }}>
                        <div className="row" style={{ gap: 8 }}>
                          <strong style={{ fontSize: 16 }}>{`${firstName} ${lastName}`.trim() || session.contact.fullName}</strong>
                          {session.contact.isPrimary && (
                            <span className="badge" style={{ color: 'var(--accent)' }}>
                              Primary Contact
                            </span>
                          )}
                        </div>
                        <span className="muted" style={{ fontSize: 13 }}>
                          {title || 'Account Contact'} · {session.customer.companyName}
                        </span>
                        <span className="faint" style={{ fontSize: 12 }}>
                          {session.contact.email}
                        </span>
                      </div>
                    </div>
                  </div>

                  <form onSubmit={savePersonal} className="sblock col" style={{ gap: 14, maxWidth: 560, marginTop: 0 }}>
                    <div className="grid2" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">First name</label>
                        <input className="input" value={firstName} onChange={e => setFirstName(e.target.value)} required />
                      </div>
                      <div className="field">
                        <label className="label">Last name</label>
                        <input className="input" value={lastName} onChange={e => setLastName(e.target.value)} />
                      </div>
                    </div>

                    <div className="grid2" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">Job title</label>
                        <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Operations Director" />
                      </div>
                      <div className="field">
                        <label className="label">Portal email</label>
                        <input className="input" value={session.contact.email} disabled />
                      </div>
                    </div>

                    <div className="grid2" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">Phone number</label>
                        <input className="input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+234…" />
                      </div>
                      <div className="field">
                        <label className="label">WhatsApp number</label>
                        <input className="input" value={whatsappPhone} onChange={e => setWhatsappPhone(e.target.value)} placeholder="+234…" />
                      </div>
                    </div>

                    <div>
                      <button type="submit" className="btn btn-primary" disabled={saving}>
                        <Save size={14} /> {saving ? 'Saving…' : 'Save personal details'}
                      </button>
                    </div>
                  </form>

                  <div className="sblock">
                    <h2>Portal Module Access</h2>
                    <p className="muted" style={{ fontSize: 12.5, marginTop: 0, marginBottom: 12 }}>
                      Permissions assigned to your contact profile by {session.workspace.name}.
                    </p>
                    <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      {PORTAL_PERMISSION_KEYS.map(key => {
                        const enabled = Boolean(session.contact.permissions[key]);
                        return (
                          <span
                            key={key}
                            className="badge"
                            style={{
                              opacity: enabled ? 1 : 0.45,
                              borderColor: enabled ? 'var(--accent-line)' : undefined,
                            }}
                          >
                            {enabled ? '✓ ' : '× '}
                            {PERM_LABELS[key] ?? key}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {tab === 'company' && (
                <>
                  <h1>Company &amp; Billing Information</h1>
                  <p className="lead">
                    {canEditCompany
                      ? 'Update your organization profile and billing address used on invoices, receipts, and contracts.'
                      : 'View your organization details. Only the primary account contact can edit company billing records.'}
                  </p>

                  <form onSubmit={saveCompany} className="sblock col" style={{ gap: 14, maxWidth: 580, marginTop: 0 }}>
                    <div className="grid2" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">Company / Account name</label>
                        <input className="input" value={companyName} onChange={e => setCompanyName(e.target.value)} disabled={!canEditCompany} required />
                      </div>
                      <div className="field">
                        <label className="label">Billing currency</label>
                        <input className="input" value={profile?.customer.currency ?? session.customer.currency} disabled />
                      </div>
                    </div>

                    <div className="grid2" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">Company email</label>
                        <input className="input" type="email" value={companyEmail} onChange={e => setCompanyEmail(e.target.value)} disabled={!canEditCompany} />
                      </div>
                      <div className="field">
                        <label className="label">Website</label>
                        <input
                          className="input"
                          value={website}
                          onChange={e => setWebsite(e.target.value)}
                          placeholder="https://…"
                          disabled={!canEditCompany}
                        />
                      </div>
                    </div>

                    <div className="grid2" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">Company phone</label>
                        <input className="input" value={companyPhone} onChange={e => setCompanyPhone(e.target.value)} disabled={!canEditCompany} />
                      </div>
                      <div className="field">
                        <label className="label">Tax / VAT ID</label>
                        <input
                          className="input"
                          value={taxId}
                          onChange={e => setTaxId(e.target.value)}
                          placeholder="Optional tax registration"
                          disabled={!canEditCompany}
                        />
                      </div>
                    </div>

                    <div className="sblock" style={{ paddingTop: 14 }}>
                      <h2 style={{ marginBottom: 10 }}>Billing Address</h2>
                      <div className="col" style={{ gap: 10 }}>
                        <div className="field">
                          <label className="label">Street address</label>
                          <input className="input" value={billStreet} onChange={e => setBillStreet(e.target.value)} disabled={!canEditCompany} />
                        </div>
                        <div className="grid2" style={{ gap: 10 }}>
                          <div className="field">
                            <label className="label">City</label>
                            <input className="input" value={billCity} onChange={e => setBillCity(e.target.value)} disabled={!canEditCompany} />
                          </div>
                          <div className="field">
                            <label className="label">State / Province</label>
                            <input className="input" value={billState} onChange={e => setBillState(e.target.value)} disabled={!canEditCompany} />
                          </div>
                        </div>
                        <div className="grid2" style={{ gap: 10 }}>
                          <div className="field">
                            <label className="label">Postal / ZIP code</label>
                            <input className="input" value={billPostal} onChange={e => setBillPostal(e.target.value)} disabled={!canEditCompany} />
                          </div>
                          <div className="field">
                            <label className="label">Country</label>
                            <input className="input" value={billCountry} onChange={e => setBillCountry(e.target.value)} disabled={!canEditCompany} />
                          </div>
                        </div>
                      </div>
                    </div>

                    {canEditCompany && (
                      <div>
                        <button type="submit" className="btn btn-primary" disabled={saving}>
                          <Save size={14} /> {saving ? 'Saving…' : 'Save company details'}
                        </button>
                      </div>
                    )}
                  </form>
                </>
              )}

              {tab === 'preferences' && (
                <form onSubmit={savePreferences}>
                  <h1>Preferences &amp; Notification Settings</h1>
                  <p className="lead">Customize your Client Portal display theme, formatting, and communication channels.</p>

                  <div className="sblock" style={{ marginTop: 0 }}>
                    <div className="row" style={{ gap: 6, marginBottom: 8 }}>
                      <Palette size={15} />
                      <h2 style={{ margin: 0 }}>Display &amp; Theme</h2>
                    </div>
                    <div className="themecards" style={{ marginTop: 10 }}>
                      {(
                        [
                          ['light', 'Light', Sun],
                          ['dark', 'Dark', Moon],
                          ['system', 'System', Monitor],
                        ] as const
                      ).map(([k, label, Icon]) => (
                        <button
                          key={k}
                          type="button"
                          className={`tcard ${prefs.theme === k ? 'on' : ''}`}
                          onClick={() => {
                            setPrefs(p => ({ ...p, theme: k }));
                            onApplyPortalAppearance?.({ theme: k });
                          }}
                        >
                          <span className="row" style={{ fontWeight: 500, fontSize: 13, gap: 6 }}>
                            <Icon size={14} /> {label}
                          </span>
                        </button>
                      ))}
                    </div>

                    <div style={{ marginTop: 14 }}>
                      <div className="label" style={{ marginBottom: 8 }}>
                        Accent color
                      </div>
                      <div className="swatches">
                        {ACCENT_SWATCHES.map(a => (
                          <button
                            key={a.key}
                            type="button"
                            className={`sw ${prefs.accent === a.key ? 'on' : ''}`}
                            style={{ ['--c' as string]: a.l }}
                            onClick={() => {
                              setPrefs(p => ({ ...p, accent: a.key }));
                              onApplyPortalAppearance?.({ accent: a.key });
                            }}
                            title={a.label}
                          >
                            {prefs.accent === a.key && <Check size={12} />}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid2" style={{ gap: 12, maxWidth: 560, marginTop: 16 }}>
                      <div className="field">
                        <label className="label">Interface density</label>
                        <select
                          className="input"
                          value={prefs.density}
                          onChange={e => {
                            const density = e.target.value as UserDensity;
                            setPrefs(p => ({ ...p, density }));
                            onApplyPortalAppearance?.({ density });
                          }}
                        >
                          <option value="comfortable">Comfortable</option>
                          <option value="compact">Compact</option>
                        </select>
                      </div>
                      <div className="field">
                        <label className="label">Timezone</label>
                        <select
                          className="input"
                          value={COMMON_TIMEZONES.includes(prefs.timezone) ? prefs.timezone : 'UTC'}
                          onChange={e => setPrefs(p => ({ ...p, timezone: e.target.value }))}
                        >
                          {COMMON_TIMEZONES.map(tz => (
                            <option key={tz} value={tz}>
                              {tz}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label className="label">Date format</label>
                        <select
                          className="input"
                          value={prefs.dateFormat}
                          onChange={e => setPrefs(p => ({ ...p, dateFormat: e.target.value as UserDateFormat }))}
                        >
                          {USER_DATE_FORMATS.map(fmt => (
                            <option key={fmt} value={fmt}>
                              {fmt}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="sblock">
                    <h2>Communication Channels &amp; Event Alerts</h2>
                    <div className="col" style={{ gap: 10, maxWidth: 560, marginTop: 10 }}>
                      <label className="panel row" style={{ padding: '10px 14px', gap: 10, cursor: 'pointer' }}>
                        <input type="checkbox" checked={emailOptIn} onChange={e => setEmailOptIn(e.target.checked)} />
                        <span className="col">
                          <strong style={{ fontSize: 13 }}>Email notifications</strong>
                          <span className="muted" style={{ fontSize: 12 }}>
                            Receive invoices, receipts, proposals, and project updates by email.
                          </span>
                        </span>
                      </label>
                      <label className="panel row" style={{ padding: '10px 14px', gap: 10, cursor: 'pointer' }}>
                        <input type="checkbox" checked={whatsappOptIn} onChange={e => setWhatsappOptIn(e.target.checked)} />
                        <span className="col">
                          <strong style={{ fontSize: 13 }}>WhatsApp updates</strong>
                          <span className="muted" style={{ fontSize: 12 }}>
                            Receive quick invoice reminders and ticket replies on WhatsApp.
                          </span>
                        </span>
                      </label>

                      {(
                        [
                          ['notifyInvoiceIssued', 'New Invoices & Payment Receipts'],
                          ['notifyProposalSent', 'Proposals, Estimates & Contracts'],
                          ['notifyProjectUpdates', 'Project Milestones & Discussions'],
                          ['notifyTicketReplies', 'Support Ticket Responses'],
                        ] as const
                      ).map(([k, label]) => (
                        <label key={k} className="panel row" style={{ padding: '10px 14px', gap: 10, cursor: 'pointer' }}>
                          <input type="checkbox" checked={prefs[k]} onChange={e => setPrefs(p => ({ ...p, [k]: e.target.checked }))} />
                          <span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div style={{ marginTop: 18 }}>
                    <button type="submit" className="btn btn-primary" disabled={saving}>
                      <Save size={14} /> {saving ? 'Saving…' : 'Save preferences'}
                    </button>
                  </div>
                </form>
              )}

              {tab === 'security' && (
                <>
                  <h1>Portal Security</h1>
                  <p className="lead">
                    {profile?.contact.hasPassword
                      ? 'Update your Client Portal password to keep your billing and project records secure.'
                      : 'Set a password so you can sign in with email & password in addition to Magic Links.'}
                  </p>

                  {session.impersonation ? (
                    <div
                      className="panel"
                      style={{
                        padding: 16,
                        maxWidth: 480,
                        background: 'rgba(245, 158, 11, 0.1)',
                        borderColor: 'rgba(245, 158, 11, 0.4)',
                        fontSize: 13,
                      }}
                    >
                      <strong>Password changes are disabled during Admin Impersonation.</strong>
                      <div className="muted" style={{ marginTop: 4 }}>
                        Exit impersonation and use Customer 360 → Contacts → Portal Access if you need to reset this contact&apos;s portal password.
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handlePasswordSave} className="sblock col" style={{ gap: 12, maxWidth: 440, marginTop: 0 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <KeyRound size={15} />
                        <h2 style={{ margin: 0 }}>{profile?.contact.hasPassword ? 'Change Portal Password' : 'Set Portal Password'}</h2>
                      </div>

                      {profile?.contact.hasPassword && (
                        <div className="field">
                          <label className="label">Current password</label>
                          <input
                            type="password"
                            className="input"
                            value={currentPassword}
                            onChange={e => setCurrentPassword(e.target.value)}
                            autoComplete="current-password"
                            required
                          />
                        </div>
                      )}

                      <div className="field">
                        <label className="label">New password</label>
                        <input
                          type="password"
                          className="input"
                          value={newPassword}
                          onChange={e => setNewPassword(e.target.value)}
                          autoComplete="new-password"
                          required
                        />
                        {newPassword && (
                          <span className="hint" style={{ color: pwStrength.color }}>
                            Password strength: {pwStrength.label}
                          </span>
                        )}
                      </div>

                      <div className="field">
                        <label className="label">Confirm new password</label>
                        <input
                          type="password"
                          className="input"
                          value={confirmPassword}
                          onChange={e => setConfirmPassword(e.target.value)}
                          autoComplete="new-password"
                          required
                        />
                      </div>

                      <div>
                        <button type="submit" className="btn btn-primary" disabled={saving}>
                          {saving ? 'Updating…' : profile?.contact.hasPassword ? 'Update password' : 'Set password'}
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export { DEFAULT_CLIENT_PORTAL_PREFERENCES };
