import { Connections } from './Connections.js';
import { TaskPush } from './TaskPush.js';
import { translate } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { QRCodeSVG } from 'qrcode.react';
import { Bell, Check, KeyRound, LayoutGrid, Monitor, Moon, Palette, Save, Shield, ShieldCheck, Sliders, Sun, User as UserIcon } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_USER_PREFERENCES,
  evaluatePasswordStrength,
  normalizeUserPreferences,
  PERMISSION_CATALOG,
  USER_DATE_FORMATS,
  type AuthSessionPayload,
  type UserAccentKey,
  type UserDateFormat,
  type UserDensity,
  type UserLandingRoute,
  type UserPreferencesDto,
  type UserThemeMode,
} from '@crm-studio/shared';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { SafeHtml } from '../../components/SafeHtml.js';
import { Avatar, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { AccentPicker } from '../../components/AccentPicker.js';

export type ProfileSectionKey = 'identity' | 'preferences' | 'notifications' | 'security' | 'connections';

const VALID_SECTIONS = new Set<ProfileSectionKey>(['identity', 'preferences', 'notifications', 'security', 'connections']);

const AVATAR_PALETTE = ['#4b5bd6', '#2f6cd4', '#7348cc', '#1a7f7a', '#b93d68', '#25754b', '#c0612b', '#8f5e0e', '#34332f'];

const COMMON_TIMEZONES = [
  'UTC',
  'Africa/Lagos',
  'Africa/Accra',
  'Africa/Nairobi',
  'Africa/Johannesburg',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

const LANDING_OPTIONS: Array<{ value: UserLandingRoute; label: string }> = [
  { value: 'home', label: 'Interactive Dashboard (Home)' },
  { value: 'mytasks', label: 'My Tasks' },
  { value: 'projects', label: 'Projects Directory' },
  { value: 'customers', label: 'Customers' },
  { value: 'leads', label: 'Leads Pipeline' },
  { value: 'invoices', label: 'Invoices & Credits' },
  { value: 'reports', label: 'Reports & Analytics' },
];

interface ActiveSessionRow {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export function UserProfilePage({
  initialSection,
  onSectionChange,
  onApplyAppearance,
}: {
  initialSection?: string;
  onSectionChange?: (section: ProfileSectionKey) => void;
  onApplyAppearance?: (patch: { theme?: UserThemeMode; accent?: UserAccentKey; density?: UserDensity; sidebarDensity?: UserDensity }) => void;
}) {
  const { session, setSession, refresh } = useAuth();
  const { t } = useLocale();
  const { toast } = useToast();

  const resolvedInit: ProfileSectionKey =
    initialSection && VALID_SECTIONS.has(initialSection as ProfileSectionKey) ? (initialSection as ProfileSectionKey) : 'identity';
  const [sec, setSecState] = useState<ProfileSectionKey>(resolvedInit);

  useEffect(() => {
    if (initialSection && VALID_SECTIONS.has(initialSection as ProfileSectionKey)) {
      setSecState(initialSection as ProfileSectionKey);
    }
  }, [initialSection]);

  function setSec(next: ProfileSectionKey) {
    setSecState(next);
    onSectionChange?.(next);
  }

  const initialPrefs = normalizeUserPreferences(session?.user.prefs as unknown as Record<string, unknown>);

  // Identity state
  const [name, setName] = useState(session?.user.name ?? '');
  const [title, setTitle] = useState(session?.user.title ?? '');
  const [avatarColor, setAvatarColor] = useState(session?.user.avatarColor ?? '#4b5bd6');
  const [timezone, setTimezone] = useState(session?.user.timezone ?? 'UTC');
  const [bio, setBio] = useState(initialPrefs.bio);
  const [phone, setPhone] = useState(initialPrefs.phone);
  const [helpdeskSignatureHtml, setHelpdeskSignatureHtml] = useState(initialPrefs.helpdeskSignatureHtml);
  const [helpdeskSignatureAutoInsert, setHelpdeskSignatureAutoInsert] = useState(initialPrefs.helpdeskSignatureAutoInsert);
  const [savingIdentity, setSavingIdentity] = useState(false);

  // Preferences state
  const [prefs, setPrefs] = useState<UserPreferencesDto>(initialPrefs);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [savingNotifs, setSavingNotifs] = useState(false);

  // Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [revokeOthersOnPw, setRevokeOthersOnPw] = useState(true);
  const [pwBusy, setPwBusy] = useState(false);

  // 2FA & Sessions state
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [disablePw, setDisablePw] = useState('');
  const [sessions, setSessions] = useState<ActiveSessionRow[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  useEffect(() => {
    if (!session) return;
    const p = normalizeUserPreferences(session.user.prefs as unknown as Record<string, unknown>);
    setName(session.user.name);
    setTitle(session.user.title);
    setAvatarColor(session.user.avatarColor);
    setTimezone(session.user.timezone);
    setBio(p.bio);
    setPhone(p.phone);
    setHelpdeskSignatureHtml(p.helpdeskSignatureHtml);
    setHelpdeskSignatureAutoInsert(p.helpdeskSignatureAutoInsert);
    setPrefs(p);
  }, [session?.user.id]);

  async function loadSessions() {
    setSessionsLoading(true);
    try {
      const res = await apiFetch<{ sessions: ActiveSessionRow[] }>('/api/v1/auth/sessions');
      setSessions(res.sessions);
    } catch {
      /* ignore */
    } finally {
      setSessionsLoading(false);
    }
  }

  useEffect(() => {
    if (sec === 'security') {
      void loadSessions();
    }
  }, [sec]);

  if (!session) return null;

  async function saveIdentity(e: FormEvent) {
    e.preventDefault();
    setSavingIdentity(true);
    try {
      const updated = await apiFetch<AuthSessionPayload>('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: name.trim(),
          title: title.trim(),
          avatarColor,
          timezone: timezone.trim() || 'UTC',
          prefs: {
            bio: bio.trim(),
            phone: phone.trim(),
            helpdeskSignatureHtml,
            helpdeskSignatureAutoInsert,
          },
        }),
      });
      setSession(updated);
      toast('Profile updated');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to save profile');
    } finally {
      setSavingIdentity(false);
    }
  }

  async function savePreferences(e: FormEvent) {
    e.preventDefault();
    setSavingPrefs(true);
    try {
      const updated = await apiFetch<AuthSessionPayload>('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          prefs: {
            theme: prefs.theme,
            accent: prefs.accent,
            density: prefs.density,
            sidebarDensity: prefs.sidebarDensity,
            defaultLanding: prefs.defaultLanding,
            locale: prefs.locale,
            dateFormat: prefs.dateFormat,
            weekStartsOn: prefs.weekStartsOn,
            dashboardWidgets: prefs.dashboardWidgets,
          },
        }),
      });
      setSession(updated);
      onApplyAppearance?.({
        theme: prefs.theme,
        accent: prefs.accent,
        density: prefs.density,
        sidebarDensity: prefs.sidebarDensity,
      });
      toast(translate(prefs.locale, 'Preferences saved'));
    } catch (err) {
      toast(err instanceof Error ? err.message : t('Unable to save preferences'));
    } finally {
      setSavingPrefs(false);
    }
  }

  async function saveNotifications(e: FormEvent) {
    e.preventDefault();
    setSavingNotifs(true);
    try {
      const updated = await apiFetch<AuthSessionPayload>('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          prefs: {
            notifications: prefs.notifications,
          },
        }),
      });
      setSession(updated);
      toast(t('Notification preferences saved'));
    } catch (err) {
      toast(err instanceof Error ? err.message : t('Unable to save notification preferences'));
    } finally {
      setSavingNotifs(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast('New passwords do not match');
      return;
    }
    setPwBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; revokedCount: number }>('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          revokeOtherSessions: revokeOthersOnPw,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      await loadSessions();
      toast(res.revokedCount > 0 ? `Password updated and ${res.revokedCount} other session(s) signed out` : 'Password updated');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to change password');
    } finally {
      setPwBusy(false);
    }
  }

  async function startTotp() {
    try {
      const res = await apiFetch<{ secret: string; otpAuthUri: string }>('/api/v1/auth/2fa/setup', { method: 'POST' });
      setTotpSecret(res.secret);
      setTotpUri(res.otpAuthUri);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to start 2FA setup');
    }
  }

  async function confirmTotp(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/auth/2fa/confirm', { method: 'POST', body: JSON.stringify({ code: totpCode }) });
      setTotpSecret(null);
      setTotpUri(null);
      setTotpCode('');
      await refresh();
      toast('Two-factor authentication enabled');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Invalid 2FA code');
    }
  }

  async function disableTotp(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/auth/2fa/disable', { method: 'POST', body: JSON.stringify({ password: disablePw }) });
      setDisablePw('');
      await refresh();
      toast('Two-factor authentication disabled');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to disable 2FA');
    }
  }

  async function revokeSession(id: string) {
    try {
      await apiFetch(`/api/v1/auth/sessions/${id}`, { method: 'DELETE' });
      setSessions(prev => prev.filter(s => s.id !== id));
      toast('Session revoked');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to revoke session');
    }
  }

  async function revokeOtherSessions() {
    try {
      const res = await apiFetch<{ revokedCount: number }>('/api/v1/auth/sessions/revoke-others', { method: 'POST' });
      await loadSessions();
      toast(res.revokedCount > 0 ? `Signed out ${res.revokedCount} other session(s)` : 'No other active sessions');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to revoke sessions');
    }
  }

  const pwStrength = evaluatePasswordStrength(newPassword);
  const myPermissionsSet = new Set(session.user.role.permissions);
  const groupedPerms = PERMISSION_CATALOG.reduce<Record<string, typeof PERMISSION_CATALOG>>((acc, entry) => {
    if (!acc[entry.group]) acc[entry.group] = [];
    acc[entry.group]!.push(entry);
    return acc;
  }, {});

  return (
    <div className="set">
      <nav className="set-nav" aria-label="Profile sections">
        <div className="gh">{t('Account')}</div>
        <button type="button" className={`sitem ${sec === 'identity' ? 'on' : ''}`} onClick={() => setSec('identity')}>
          <UserIcon size={15} /> {t('Profile & Role')}
        </button>
        <button type="button" className={`sitem ${sec === 'preferences' ? 'on' : ''}`} onClick={() => setSec('preferences')}>
          <Sliders size={15} /> {t('Preferences & Layout')}
        </button>
        <button type="button" className={`sitem ${sec === 'notifications' ? 'on' : ''}`} onClick={() => setSec('notifications')}>
          <Bell size={15} /> {t('Notifications')}
        </button>
        <button type="button" className={`sitem ${sec === 'security' ? 'on' : ''}`} onClick={() => setSec('security')}>
          <Shield size={15} /> {t('Password, 2FA & Sessions')}
        </button>
        {!session.demoVisitor && (
          <button type="button" className={'sitem ' + (sec === 'connections' ? 'on' : '')} onClick={() => setSec('connections')}>
            <KeyRound size={15} /> API keys &amp; MCP
          </button>
        )}
      </nav>

      <div className="set-body">
        <div className="set-in">
          {sec === 'connections' && !session.demoVisitor && <Connections />}
          {sec === 'identity' && (
            <>
              <h1>{t('My Profile')}</h1>
              <p className="lead">Manage your personal identity, contact details, timezone, and inspect your active workspace permissions.</p>

              <div className="panel" style={{ padding: 18, marginBottom: 18 }}>
                <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
                  <Avatar member={{ name: name || session.user.name, avatarColor }} sizeClass="lg" />
                  <div className="col" style={{ gap: 3 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <strong style={{ fontSize: 16 }}>{name || session.user.name}</strong>
                      <span className="badge">{session.user.role.name}</span>
                      {session.user.totpEnabled && (
                        <span className="badge" style={{ color: 'var(--green)' }}>
                          2FA On
                        </span>
                      )}
                      {session.user.googleConnected && <span className="badge">Google Linked</span>}
                    </div>
                    <span className="muted" style={{ fontSize: 13 }}>
                      {title || 'Team Member'} · {session.user.email}
                    </span>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {session.workspace.name} · {timezone}
                    </span>
                  </div>
                </div>
              </div>

              <form onSubmit={saveIdentity} className="sblock col" style={{ gap: 14, maxWidth: 560, marginTop: 0 }}>
                <div className="grid2" style={{ gap: 12 }}>
                  <div className="field">
                    <label className="label">Full name</label>
                    <input className="input" value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={80} />
                  </div>
                  <div className="field">
                    <label className="label">Job title / Position</label>
                    <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Project Lead" maxLength={80} />
                  </div>
                </div>

                <div className="grid2" style={{ gap: 12 }}>
                  <div className="field">
                    <label className="label">Email address</label>
                    <input className="input" value={session.user.email} disabled />
                    <span className="hint">Contact a workspace administrator to change your login email.</span>
                  </div>
                  <div className="field">
                    <label className="label">Phone / WhatsApp</label>
                    <input className="input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+234 800 000 0000" maxLength={40} />
                  </div>
                </div>

                <div className="field">
                  <label className="label">Timezone</label>
                  <select className="input" value={COMMON_TIMEZONES.includes(timezone) ? timezone : 'UTC'} onChange={e => setTimezone(e.target.value)}>
                    {COMMON_TIMEZONES.map(tz => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="label">Bio / Role summary</label>
                  <textarea
                    className="input"
                    rows={3}
                    value={bio}
                    onChange={e => setBio(e.target.value)}
                    placeholder="Briefly describe your responsibilities or working hours…"
                    maxLength={400}
                  />
                </div>

                <div className="field">
                  <label className="label">Avatar accent color</label>
                  <div className="swatches" style={{ marginTop: 6 }}>
                    {AVATAR_PALETTE.map(c => (
                      <button
                        key={c}
                        type="button"
                        className={`sw ${avatarColor.toLowerCase() === c.toLowerCase() ? 'on' : ''}`}
                        style={{ ['--c' as string]: c }}
                        onClick={() => setAvatarColor(c)}
                        aria-label={`Avatar color ${c}`}
                      >
                        {avatarColor.toLowerCase() === c.toLowerCase() && <Check size={12} />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <label className="label">Helpdesk Agent Email Signature</label>
                  <span className="hint" style={{ marginBottom: 6 }}>
                    Appended automatically to public helpdesk replies and outbound client emails when enabled.
                  </span>
                  <RichTextEditor value={helpdeskSignatureHtml} onChange={setHelpdeskSignatureHtml} minHeight={110} />
                  <label className="row" style={{ gap: 8, fontSize: 12.5, marginTop: 8, cursor: 'pointer' }}>
                    <input type="checkbox" checked={helpdeskSignatureAutoInsert} onChange={e => setHelpdeskSignatureAutoInsert(e.target.checked)} />
                    Automatically include signature on public ticket replies
                  </label>
                  {helpdeskSignatureHtml && (
                    <div className="panel" style={{ padding: 10, background: 'var(--surface-2)', marginTop: 8 }}>
                      <div className="faint" style={{ fontSize: 11, marginBottom: 4 }}>
                        Signature preview
                      </div>
                      <SafeHtml html={helpdeskSignatureHtml} style={{ fontSize: 12.5 }} />
                    </div>
                  )}
                </div>

                <div>
                  <button type="submit" className="btn btn-primary" disabled={savingIdentity}>
                    <Save size={14} /> {savingIdentity ? 'Saving…' : 'Save profile'}
                  </button>
                </div>
              </form>

              <div className="sblock">
                <div className="row" style={{ marginBottom: 8 }}>
                  <h2 style={{ margin: 0 }}>Role &amp; Granted Permissions</h2>
                  <span className="sp" />
                  <span className="badge">
                    {session.user.role.name} · {session.user.role.permissions.length} permissions
                  </span>
                </div>
                <p className="muted" style={{ fontSize: 12.5, marginTop: 0, marginBottom: 14 }}>
                  Your dashboard modules, quick actions, and sidebar links automatically adapt to the permissions assigned to your role.
                </p>
                <div className="col" style={{ gap: 12 }}>
                  {Object.entries(groupedPerms).map(([group, entries]) => {
                    const granted = entries.filter(e => session.user.role.key === 'owner' || myPermissionsSet.has(e.key));
                    return (
                      <div key={group} className="panel" style={{ padding: 12 }}>
                        <div className="row" style={{ marginBottom: 8 }}>
                          <strong style={{ fontSize: 13 }}>{group}</strong>
                          <span className="sp" />
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            {granted.length} / {entries.length} enabled
                          </span>
                        </div>
                        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                          {entries.map(entry => {
                            const has = session.user.role.key === 'owner' || myPermissionsSet.has(entry.key);
                            return (
                              <span
                                key={entry.key}
                                className="badge"
                                title={entry.description}
                                style={{
                                  opacity: has ? 1 : 0.42,
                                  borderColor: has ? 'var(--accent-line)' : undefined,
                                  color: has ? 'var(--text)' : 'var(--text-3)',
                                }}
                              >
                                {has ? '✓ ' : ''}
                                {entry.label}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {sec === 'preferences' && (
            <form onSubmit={savePreferences}>
              <h1>{t('Preferences & Workspace Layout')}</h1>
              <p className="lead">{t('Personalize appearance, interface density, regional formatting, and your landing dashboard widgets.')}</p>
              <label className="field" style={{ maxWidth: 320, marginBottom: 18 }}>
                <span className="label">{t('Language')}</span>
                <select
                  className="input"
                  value={prefs.locale}
                  onChange={e => setPrefs(p => ({ ...p, locale: e.target.value === 'fr-FR' ? 'fr-FR' : 'en-US' }))}
                >
                  <option value="en-US" lang="en-US">
                    English (United States)
                  </option>
                  <option value="fr-FR" lang="fr-FR">
                    Français (France)
                  </option>
                </select>
              </label>

              <div className="sblock" style={{ marginTop: 0 }}>
                <div className="row" style={{ gap: 6, marginBottom: 8 }}>
                  <Palette size={15} />
                  <h2 style={{ margin: 0 }}>{t('Theme & Accent')}</h2>
                </div>
                <div className="themecards" style={{ marginTop: 10 }}>
                  {(
                    [
                      ['light', 'Light', Sun],
                      ['dark', 'Dark', Moon],
                      ['system', 'Device', Monitor],
                    ] as const
                  ).map(([k, label, Icon]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={prefs.theme === k}
                      className={`tcard ${prefs.theme === k ? 'on' : ''}`}
                      onClick={() => {
                        setPrefs(p => ({ ...p, theme: k }));
                        onApplyAppearance?.({ theme: k });
                      }}
                    >
                      <span className="row" style={{ fontWeight: 500, fontSize: 13, gap: 6 }}>
                        <Icon size={14} /> {t(label)}
                      </span>
                    </button>
                  ))}
                </div>

                <div style={{ marginTop: 14 }}>
                  <div className="label" style={{ marginBottom: 8 }}>
                    {t('Accent color')}
                  </div>
                  <AccentPicker
                    value={prefs.accent}
                    onSelect={accent => {
                      setPrefs(p => ({ ...p, accent }));
                      onApplyAppearance?.({ accent });
                    }}
                    onInherit={() => {
                      setPrefs(p => ({ ...p, accent: 'workspace' }));
                      onApplyAppearance?.({ accent: 'workspace' });
                    }}
                  />
                </div>
              </div>

              <div className="sblock">
                <h2>{t('Density & Navigation')}</h2>
                <div className="grid2" style={{ gap: 14, maxWidth: 560, marginTop: 10 }}>
                  <div className="field">
                    <label className="label">{t('Table & list density')}</label>
                    <select
                      className="input"
                      value={prefs.density}
                      onChange={e => {
                        const density = e.target.value as UserDensity;
                        setPrefs(p => ({ ...p, density }));
                        onApplyAppearance?.({ density });
                      }}
                    >
                      <option value="comfortable">{t('Comfortable (Default)')}</option>
                      <option value="compact">{t('Compact (Higher information density)')}</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{t('Sidebar row density')}</label>
                    <select
                      className="input"
                      value={prefs.sidebarDensity}
                      onChange={e => {
                        const sidebarDensity = e.target.value as UserDensity;
                        setPrefs(p => ({ ...p, sidebarDensity }));
                        onApplyAppearance?.({ sidebarDensity });
                      }}
                    >
                      <option value="comfortable">{t('Comfortable')}</option>
                      <option value="compact">{t('Compact')}</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{t('Default landing page')}</label>
                    <select
                      className="input"
                      value={prefs.defaultLanding}
                      onChange={e => setPrefs(p => ({ ...p, defaultLanding: e.target.value as UserLandingRoute }))}
                    >
                      {LANDING_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>
                          {t(o.label)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{t('Date format')}</label>
                    <select className="input" value={prefs.dateFormat} onChange={e => setPrefs(p => ({ ...p, dateFormat: e.target.value as UserDateFormat }))}>
                      {USER_DATE_FORMATS.map(fmt => (
                        <option key={fmt} value={fmt}>
                          {fmt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{t('Calendar week starts on')}</label>
                    <select
                      className="input"
                      value={prefs.weekStartsOn}
                      onChange={e => setPrefs(p => ({ ...p, weekStartsOn: e.target.value as 'monday' | 'sunday' }))}
                    >
                      <option value="monday">{t('Monday')}</option>
                      <option value="sunday">{t('Sunday')}</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="sblock">
                <div className="row" style={{ gap: 6, marginBottom: 6 }}>
                  <LayoutGrid size={15} />
                  <h2 style={{ margin: 0 }}>{t('Dashboard Widgets')}</h2>
                </div>
                <p className="muted" style={{ fontSize: 12.5, marginTop: 0, marginBottom: 12 }}>
                  {t('Choose which panels to show in your role default. Customize named layouts separately on the dashboard.')}
                </p>
                <div className="grid2" style={{ gap: 10, maxWidth: 580 }}>
                  {(
                    [
                      ['showRevenue', 'Revenue & Cashflow Charts', 'Monthly invoiced vs collected and invoice status breakdown'],
                      ['showPipeline', 'CRM & Sales Pipeline', 'Funnel conversion stages and upcoming follow-ups'],
                      ['showProjects', 'Project Health & Progress', 'Active project completion and delivery indicators'],
                      ['showTasks', 'Tasks & Velocity Analytics', 'My upcoming deadlines and task status donut'],
                      ['showHelpdesk', 'Helpdesk & SLA Queue', 'Open tickets, SLA alerts, and recent client inquiries'],
                      ['showActivity', 'Workspace Activity Feed', 'Real-time team and CRM timeline updates'],
                    ] as const
                  ).map(([key, label, desc]) => (
                    <label key={key} className="panel row" style={{ padding: '10px 12px', gap: 10, cursor: 'pointer', alignItems: 'flex-start' }}>
                      <input
                        type="checkbox"
                        checked={prefs.dashboardWidgets[key]}
                        onChange={e =>
                          setPrefs(p => ({
                            ...p,
                            dashboardWidgets: { ...p.dashboardWidgets, [key]: e.target.checked },
                          }))
                        }
                        style={{ marginTop: 2 }}
                      />
                      <span className="col" style={{ gap: 2 }}>
                        <strong style={{ fontSize: 13 }}>{t(label)}</strong>
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          {t(desc)}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div style={{ marginTop: 18 }}>
                <button type="submit" className="btn btn-primary" disabled={savingPrefs}>
                  <Save size={14} /> {t(savingPrefs ? 'Saving…' : 'Save preferences')}
                </button>
              </div>
            </form>
          )}

          {sec === 'notifications' && (
            <form onSubmit={saveNotifications}>
              <h1>{t('Personal Notification Preferences')}</h1>
              <p className="lead">{t('Control which workspace events trigger email updates and in-app alerts for your account.')}</p>
              <TaskPush />

              <div className="col" style={{ gap: 10, maxWidth: 580 }}>
                {(
                  [
                    ['emailMentions', 'Mentions & Comments', 'Receive email notifications when teammates mention you on tasks or discussions.'],
                    ['emailTaskAssigned', 'Task Assignments & Due Dates', 'Get alerted when tasks are assigned to you or approach their deadline.'],
                    ['emailInvoicePaid', 'Payments & Billing Events', 'Notify when clients pay invoices or upload offline payment proofs.'],
                    ['emailReminders', 'Scheduled reminders', 'Receive email when a reminder includes email alerts.'],
                    ['emailTickets', 'Support Tickets & Escalations', 'Alert on new client support tickets, replies, or SLA warnings.'],
                    ['dailyDigest', 'Daily Morning Digest', 'One concise morning summary of open tasks, overdue invoices, and follow-ups.'],
                    [
                      'securityAlerts',
                      'Workspace security alerts',
                      'Receive in-app alerts for policy changes, privileged access, failed sign-ins and failed credential rotations.',
                    ],
                    ['inAppSounds', 'Subtle In-App Sound Cues', 'Play a quiet notification tone for incoming real-time updates.'],
                  ] as const
                )
                  .filter(([key]) => key !== 'securityAlerts' || session.user.role.key === 'owner')
                  .map(([key, label, desc]) => (
                    <label key={key} className="panel row" style={{ padding: '12px 14px', gap: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={prefs.notifications[key]}
                        onChange={e =>
                          setPrefs(p => ({
                            ...p,
                            notifications: { ...p.notifications, [key]: e.target.checked },
                          }))
                        }
                      />
                      <span className="col grow" style={{ gap: 2 }}>
                        <strong style={{ fontSize: 13.5 }}>{t(label)}</strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {t(desc)}
                        </span>
                      </span>
                    </label>
                  ))}
              </div>

              <div style={{ marginTop: 18 }}>
                <button type="submit" className="btn btn-primary" disabled={savingNotifs}>
                  <Save size={14} /> {t(savingNotifs ? 'Saving…' : 'Save notification preferences')}
                </button>
              </div>
            </form>
          )}

          {sec === 'security' && (
            <>
              <h1>Security &amp; Active Sessions</h1>
              <p className="lead">Update your password, configure two-factor authentication, and manage signed-in devices.</p>

              <div className="sblock" style={{ marginTop: 0 }}>
                <div className="row" style={{ gap: 6, marginBottom: 10 }}>
                  <KeyRound size={15} />
                  <h2 style={{ margin: 0 }}>Change Password</h2>
                </div>
                <form onSubmit={handleChangePassword} className="col" style={{ gap: 12, maxWidth: 440 }}>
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
                        Strength: {pwStrength.label} (min 8 chars with letter &amp; number/symbol)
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
                  <label className="row" style={{ gap: 8, fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" checked={revokeOthersOnPw} onChange={e => setRevokeOthersOnPw(e.target.checked)} />
                    <span>Sign out all other active devices after changing password</span>
                  </label>
                  <div>
                    <button type="submit" className="btn btn-primary" disabled={pwBusy}>
                      {pwBusy ? 'Updating…' : 'Update password'}
                    </button>
                  </div>
                </form>
              </div>

              <div className="sblock">
                <h2>Two-Factor Authentication (TOTP)</h2>
                {session.signIn && session.user.totpEnabled ? (
                  <p>Two-factor authentication is required by your role. Contact your workspace owner for recovery.</p>
                ) : session.user.totpEnabled ? (
                  <form onSubmit={disableTotp} className="col" style={{ gap: 12, maxWidth: 420, marginTop: 10 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <ShieldCheck size={18} style={{ color: 'var(--green)' }} />
                      <strong>2FA is currently active on your account.</strong>
                    </div>
                    <div className="field">
                      <label className="label">Confirm current password to disable 2FA</label>
                      <input type="password" className="input" value={disablePw} onChange={e => setDisablePw(e.target.value)} required />
                    </div>
                    <div>
                      <button type="submit" className="btn btn-secondary">
                        Disable 2FA
                      </button>
                    </div>
                  </form>
                ) : totpSecret ? (
                  <form onSubmit={confirmTotp} className="col" style={{ gap: 12, maxWidth: 460, marginTop: 10 }}>
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)' }}>
                      Scan this QR code in Google Authenticator, 1Password, or Authy, then enter the 6-digit verification code:
                    </p>
                    {totpUri && (
                      <div style={{ background: '#ffffff', padding: 12, borderRadius: 8, width: 'fit-content', border: '1px solid var(--border)' }}>
                        <QRCodeSVG value={totpUri} size={160} level="M" />
                      </div>
                    )}
                    <div className="panel" style={{ padding: 10, fontFamily: 'var(--mono)', fontSize: 12, wordBreak: 'break-all' }}>
                      {totpSecret}
                    </div>
                    <div className="field">
                      <label className="label">6-digit authenticator code</label>
                      <input
                        className="input"
                        value={totpCode}
                        onChange={e => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="123456"
                        required
                      />
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <button type="submit" className="btn btn-primary">
                        Verify &amp; Enable 2FA
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => setTotpSecret(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="col" style={{ gap: 10, marginTop: 10 }}>
                    <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                      Protect your CRM Studio account with an RFC 6238 authenticator app.
                    </p>
                    <div>
                      <button type="button" className="btn btn-primary" onClick={startTotp}>
                        <Shield size={14} /> Set up 2FA
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="sblock">
                <div className="row" style={{ marginBottom: 10 }}>
                  <h2 style={{ margin: 0 }}>Active Sessions</h2>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={revokeOtherSessions}>
                    Sign out other devices
                  </button>
                </div>
                {sessionsLoading ? (
                  <span className="muted">Loading sessions…</span>
                ) : sessions.length === 0 ? (
                  <span className="muted">No active sessions found.</span>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {sessions.map(s => (
                      <div key={s.id} className="panel row" style={{ padding: '10px 14px', gap: 12 }}>
                        <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
                          <div className="row" style={{ gap: 8 }}>
                            <strong style={{ fontSize: 13 }} className="trunc">
                              {s.userAgent || 'Browser session'}
                            </strong>
                            {s.isCurrent && (
                              <span className="badge" style={{ color: 'var(--green)' }}>
                                This device
                              </span>
                            )}
                          </div>
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            IP: {s.ipAddress || 'Unknown'} · Signed in {new Date(s.createdAt).toLocaleString()}
                          </span>
                        </div>
                        {!s.isCurrent && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void revokeSession(s.id)}>
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export { DEFAULT_USER_PREFERENCES };
