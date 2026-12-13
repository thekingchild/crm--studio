import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Copy, Globe, KeyRound, ShieldCheck, UserCheck, UserPlus, XCircle } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_PORTAL_PERMISSIONS } from '@crm-studio/shared';
import type { ClientRegistrationDto, RoleDto, SecuritySettingsDto, TurnstileFormsConfig } from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from './AuthContext.js';

const PORTAL_PERM_LABELS: Array<[string, string]> = [
  ['projects', 'Projects & Tasks'],
  ['proposals', 'Proposals'],
  ['estimates', 'Estimates'],
  ['invoices', 'Invoices & Payments'],
  ['credit_notes', 'Credit Notes'],
  ['contracts', 'Contracts'],
  ['tickets', 'Support Tickets'],
  ['documents', 'Documents & files'],
  ['approvals', 'Approvals & signing'],
];

const TURNSTILE_SURFACE_LABELS: Array<[keyof TurnstileFormsConfig, string, string]> = [
  ['staffLogin', 'Staff Login', 'Protects /api/v1/auth/login against credential stuffing'],
  ['staffForgotPassword', 'Forgot Password', 'Protects password reset requests from abuse'],
  ['portalLogin', 'Client Portal Login & Magic Link', 'Protects client portal sign-in and magic-link requests'],
  ['clientRegistration', 'Client Self-Registration', 'Prevents spam account creation on /portal/register'],
  ['webToLead', 'Public Web-to-Lead Forms', 'Blocks spam lead submissions on embedded forms'],
  ['publicComments', 'Public Document Comments', 'Optional check on public invoice/proposal/contract comments'],
];

export function SecurityAccessSettingsSection() {
  const { can, session } = useAuth();
  const canManageGoogle = session?.user.role.key === 'owner';
  const canManageSecurity = can('security:manage') || can('workspace:manage');
  const canReviewClients = can('client_registrations:manage') || can('customers:write') || can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'google' | 'turnstile' | 'registration' | 'approvals'>(
    canManageGoogle ? 'google' : canManageSecurity ? 'turnstile' : 'approvals',
  );

  // Google Auth form state
  const [gEnabled, setGEnabled] = useState(false);
  const [gClientId, setGClientId] = useState('');
  const [gClientSecret, setGClientSecret] = useState('');
  const [gAllowStaffLogin, setGAllowStaffLogin] = useState(true);
  const [gAllowStaffSignup, setGAllowStaffSignup] = useState(false);
  const [gDefaultRoleId, setGDefaultRoleId] = useState('');
  const [gAllowedDomains, setGAllowedDomains] = useState('');
  const [gAllowPortal, setGAllowPortal] = useState(true);

  // Turnstile form state
  const [tEnabled, setTEnabled] = useState(false);
  const [tSiteKey, setTSiteKey] = useState('');
  const [tSecretKey, setTSecretKey] = useState('');
  const [tAppearance, setTAppearance] = useState<'always' | 'interaction-only' | 'execute'>('always');
  const [tHostnames, setTHostnames] = useState('');
  const [tForms, setTForms] = useState<TurnstileFormsConfig>({
    staffLogin: true,
    staffForgotPassword: true,
    portalLogin: true,
    clientRegistration: true,
    webToLead: true,
    publicComments: false,
  });

  // Client Registration config state
  const [rEnabled, setREnabled] = useState(false);
  const [rApprovalMode, setRApprovalMode] = useState<'auto' | 'manual'>('manual');
  const [rAllowGoogle, setRAllowGoogle] = useState(true);
  const [rDefaultType, setRDefaultType] = useState<'company' | 'individual'>('company');
  const [rPortalPerms, setRPortalPerms] = useState<Record<string, boolean>>(DEFAULT_PORTAL_PERMISSIONS);
  const [rWelcomeMsg, setRWelcomeMsg] = useState('');
  const [rNotifyAdmin, setRNotifyAdmin] = useState(true);

  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const settingsQuery = useQuery<{ settings: SecuritySettingsDto }>({
    queryKey: ['security', 'settings'],
    queryFn: () => apiFetch('/api/v1/security/settings'),
    enabled: canManageSecurity,
  });

  const rolesQuery = useQuery<{ roles: RoleDto[] }>({
    queryKey: ['workspace-roles'],
    queryFn: () => apiFetch('/api/v1/roles'),
    enabled: canManageSecurity,
  });

  const registrationsQuery = useQuery<{ registrations: ClientRegistrationDto[] }>({
    queryKey: ['client-registrations'],
    queryFn: () => apiFetch('/api/v1/client-registrations'),
    enabled: canReviewClients,
  });

  useEffect(() => {
    const s = settingsQuery.data?.settings;
    if (!s) return;
    setGEnabled(s.googleAuth.enabled);
    setGClientId(s.googleAuth.clientId);
    setGAllowStaffLogin(s.googleAuth.allowStaffLogin);
    setGAllowStaffSignup(s.googleAuth.allowStaffSignup);
    setGDefaultRoleId(s.googleAuth.defaultStaffRoleId ?? '');
    setGAllowedDomains(s.googleAuth.allowedStaffDomains.join(', '));
    setGAllowPortal(s.googleAuth.allowClientPortalAuth);

    setTEnabled(s.turnstile.enabled);
    setTSiteKey(s.turnstile.siteKey);
    setTAppearance(s.turnstile.appearance);
    setTHostnames(s.turnstile.allowedHostnames.join(', '));
    setTForms(s.turnstile.forms);

    setREnabled(s.clientRegistration.enabled);
    setRApprovalMode(s.clientRegistration.approvalMode);
    setRAllowGoogle(s.clientRegistration.allowGoogleSignup);
    setRDefaultType(s.clientRegistration.defaultCustomerType);
    setRPortalPerms(s.clientRegistration.defaultPortalPermissions);
    setRWelcomeMsg(s.clientRegistration.welcomeMessage);
    setRNotifyAdmin(s.clientRegistration.notifyAdminOnRegistration);
  }, [settingsQuery.data?.settings]);

  const saveMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch<{ settings: SecuritySettingsDto }>('/api/v1/security/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      setGClientSecret('');
      setTSecretKey('');
      void qc.invalidateQueries({ queryKey: ['security', 'settings'] });
      toast('Authentication & security settings saved');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to save settings'),
  });

  const reviewMut = useMutation({
    mutationFn: ({ id, action, reason }: { id: string; action: 'approve' | 'reject'; reason?: string }) =>
      apiFetch<{ registration: ClientRegistrationDto }>(`/api/v1/client-registrations/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ action, rejectionReason: reason || '' }),
      }),
    onSuccess: (_, vars) => {
      setRejectingId(null);
      setRejectReason('');
      void qc.invalidateQueries({ queryKey: ['client-registrations'] });
      toast(vars.action === 'approve' ? 'Client profile approved & portal account created' : 'Registration rejected');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to process registration'),
  });

  function copyValue(val: string, label: string) {
    void navigator.clipboard?.writeText(val);
    toast(`${label} copied`);
  }

  function saveGoogle(e: FormEvent) {
    e.preventDefault();
    saveMut.mutate({
      googleAuth: {
        enabled: gEnabled,
        clientId: gClientId.trim(),
        ...(gClientSecret.trim() ? { clientSecret: gClientSecret.trim() } : {}),
        allowStaffLogin: gAllowStaffLogin,
        allowStaffSignup: gAllowStaffSignup,
        defaultStaffRoleId: gDefaultRoleId || null,
        allowedStaffDomains: gAllowedDomains
          .split(',')
          .map(d => d.trim().toLowerCase())
          .filter(Boolean),
        allowClientPortalAuth: gAllowPortal,
      },
    });
  }

  function saveTurnstile(e: FormEvent) {
    e.preventDefault();
    saveMut.mutate({
      turnstile: {
        enabled: tEnabled,
        siteKey: tSiteKey.trim(),
        ...(tSecretKey.trim() ? { secretKey: tSecretKey.trim() } : {}),
        appearance: tAppearance,
        allowedHostnames: tHostnames
          .split(',')
          .map(h => h.trim().toLowerCase())
          .filter(Boolean),
        forms: tForms,
      },
    });
  }

  function saveRegistration(e: FormEvent) {
    e.preventDefault();
    saveMut.mutate({
      clientRegistration: {
        enabled: rEnabled,
        approvalMode: rApprovalMode,
        allowGoogleSignup: rAllowGoogle,
        defaultCustomerType: rDefaultType,
        defaultPortalPermissions: rPortalPerms,
        welcomeMessage: rWelcomeMsg,
        notifyAdminOnRegistration: rNotifyAdmin,
      },
    });
  }

  const settings = settingsQuery.data?.settings;
  const registrations = registrationsQuery.data?.registrations ?? [];
  const pendingCount = registrations.filter(r => r.status === 'pending').length;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const redirectUri = settings?.googleAuth.redirectUri || `${origin}/api/v1/auth/google/callback`;
  const registrationUrl = settings?.clientRegistration.registrationUrl || `${origin}/portal/register`;

  if (!canManageSecurity && !canReviewClients) {
    return (
      <>
        <h1>Google Auth, Turnstile &amp; Client Access</h1>
        <p className="lead">You need `security:manage` or `client_registrations:manage` permission to view this section.</p>
      </>
    );
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <div>
        <h1>Google Auth, Cloudflare Turnstile &amp; Client Access</h1>
        <p className="lead">
          Configure Google OAuth signup/login, fast-loading Cloudflare Turnstile bot protection, and client self-registration approval workflows.
        </p>
      </div>

      <div className="tabs">
        {canManageSecurity && (
          <>
            {canManageGoogle && (
              <button type="button" className={`tab ${tab === 'google' ? 'on' : ''}`} onClick={() => setTab('google')}>
                <Globe size={14} /> Google OAuth
              </button>
            )}
            <button type="button" className={`tab ${tab === 'turnstile' ? 'on' : ''}`} onClick={() => setTab('turnstile')}>
              <ShieldCheck size={14} /> Cloudflare Turnstile
            </button>
            <button type="button" className={`tab ${tab === 'registration' ? 'on' : ''}`} onClick={() => setTab('registration')}>
              <UserPlus size={14} /> Client Registration
            </button>
          </>
        )}
        {canReviewClients && (
          <button type="button" className={`tab ${tab === 'approvals' ? 'on' : ''}`} onClick={() => setTab('approvals')}>
            <UserCheck size={14} /> Approvals{' '}
            {pendingCount > 0 && (
              <span className="badge amber" style={{ marginLeft: 4 }}>
                {pendingCount}
              </span>
            )}
          </button>
        )}
      </div>

      {tab === 'google' && canManageGoogle && (
        <form onSubmit={saveGoogle} className="panel" style={{ padding: 18 }}>
          <div className="col" style={{ gap: 14, maxWidth: 620 }}>
            <label className="row" style={{ gap: 10, fontSize: 14, fontWeight: 600 }}>
              <input type="checkbox" checked={gEnabled} onChange={e => setGEnabled(e.target.checked)} />
              Enable Google Signup &amp; Login (OAuth 2.0 + PKCE)
            </label>

            <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
              <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700, marginBottom: 4 }}>
                Authorized Redirect URI (add to Google Cloud Console)
              </div>
              <div className="row" style={{ gap: 8 }}>
                <code style={{ flex: 1, fontSize: 12, wordBreak: 'break-all' }}>{redirectUri}</code>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyValue(redirectUri, 'Redirect URI')}>
                  <Copy size={12} /> Copy
                </button>
              </div>
            </div>

            <div className="grid2" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Google OAuth Client ID</label>
                <input
                  className="input"
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  value={gClientId}
                  onChange={e => setGClientId(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="label">
                  Google Client Secret {settings?.googleAuth.hasClientSecret ? `(Saved: ${settings.googleAuth.clientSecretMasked})` : ''}
                </label>
                <input
                  type="password"
                  className="input"
                  placeholder={settings?.googleAuth.hasClientSecret ? 'Leave blank to keep existing secret' : 'GOCSPX-…'}
                  value={gClientSecret}
                  onChange={e => setGClientSecret(e.target.value)}
                />
              </div>
            </div>

            <div className="col" style={{ gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={gAllowStaffLogin} onChange={e => setGAllowStaffLogin(e.target.checked)} />
                Allow existing Staff members to sign in with Google
              </label>
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={gAllowStaffSignup} onChange={e => setGAllowStaffSignup(e.target.checked)} />
                Allow new Staff users to self-signup via Google
              </label>
              {gAllowStaffSignup && (
                <div className="grid2" style={{ gap: 10, paddingLeft: 22 }}>
                  <div className="field">
                    <label className="label">Default Role for New Google Staff</label>
                    <select className="input" value={gDefaultRoleId} onChange={e => setGDefaultRoleId(e.target.value)}>
                      <option value="">Member (Default)</option>
                      {(rolesQuery.data?.roles ?? [])
                        .filter(r => r.key !== 'owner')
                        .map(r => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">Restrict to Email Domains (optional, comma-separated)</label>
                    <input
                      className="input"
                      placeholder="yourcompany.com, agency.io"
                      value={gAllowedDomains}
                      onChange={e => setGAllowedDomains(e.target.value)}
                    />
                  </div>
                </div>
              )}
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={gAllowPortal} onChange={e => setGAllowPortal(e.target.checked)} />
                Allow Client Portal Login &amp; Self-Registration with Google
              </label>
            </div>

            <div>
              <button type="submit" className="btn btn-primary" disabled={saveMut.isPending}>
                <KeyRound size={14} /> Save Google OAuth Settings
              </button>
            </div>
          </div>
        </form>
      )}

      {tab === 'turnstile' && canManageSecurity && (
        <form onSubmit={saveTurnstile} className="panel" style={{ padding: 18 }}>
          <div className="col" style={{ gap: 14, maxWidth: 640 }}>
            <label className="row" style={{ gap: 10, fontSize: 14, fontWeight: 600 }}>
              <input type="checkbox" checked={tEnabled} onChange={e => setTEnabled(e.target.checked)} />
              Enable Cloudflare Turnstile Bot Protection
            </label>
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              Preconnects to <code>challenges.cloudflare.com</code> and loads the Turnstile script lazily &amp; asynchronously only on enabled forms, with
              canonical server-side Siteverify validation.
            </p>

            <div className="grid2" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Turnstile Site Key</label>
                <input className="input" placeholder="0x4AAAAAAA…" value={tSiteKey} onChange={e => setTSiteKey(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Turnstile Secret Key {settings?.turnstile.hasSecretKey ? `(Saved: ${settings.turnstile.secretKeyMasked})` : ''}</label>
                <input
                  type="password"
                  className="input"
                  placeholder={settings?.turnstile.hasSecretKey ? 'Leave blank to keep existing secret' : '0x4AAAAAAA…'}
                  value={tSecretKey}
                  onChange={e => setTSecretKey(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="label">Widget Appearance</label>
                <select className="input" value={tAppearance} onChange={e => setTAppearance(e.target.value as typeof tAppearance)}>
                  <option value="always">Always visible (recommended)</option>
                  <option value="interaction-only">Interaction-only (invisible unless challenged — fastest UX)</option>
                  <option value="execute">On execute</option>
                </select>
              </div>
              <div className="field">
                <label className="label">Allowed Hostnames (optional, comma-separated)</label>
                <input className="input" placeholder="crm.yourdomain.com, localhost" value={tHostnames} onChange={e => setTHostnames(e.target.value)} />
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <strong style={{ display: 'block', marginBottom: 8, fontSize: 13.5 }}>Protected Forms &amp; Login Surfaces</strong>
              <div className="col" style={{ gap: 8 }}>
                {TURNSTILE_SURFACE_LABELS.map(([key, title, desc]) => (
                  <label
                    key={key}
                    className="row"
                    style={{
                      gap: 10,
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: 'var(--surface-2)',
                      border: '1px solid var(--border)',
                      alignItems: 'flex-start',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={tForms[key]}
                      onChange={e => setTForms(prev => ({ ...prev, [key]: e.target.checked }))}
                      style={{ marginTop: 2 }}
                    />
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{title}</div>
                      <div className="faint" style={{ fontSize: 11.5 }}>
                        {desc}
                      </div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <button type="submit" className="btn btn-primary" disabled={saveMut.isPending}>
                <ShieldCheck size={14} /> Save Turnstile Settings
              </button>
            </div>
          </div>
        </form>
      )}

      {tab === 'registration' && canManageSecurity && (
        <form onSubmit={saveRegistration} className="panel" style={{ padding: 18 }}>
          <div className="col" style={{ gap: 14, maxWidth: 640 }}>
            <label className="row" style={{ gap: 10, fontSize: 14, fontWeight: 600 }}>
              <input type="checkbox" checked={rEnabled} onChange={e => setREnabled(e.target.checked)} />
              Allow Clients to Self-Register Their Profile
            </label>

            <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
              <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700, marginBottom: 4 }}>
                Public Client Self-Registration URL
              </div>
              <div className="row" style={{ gap: 8 }}>
                <code style={{ flex: 1, fontSize: 12, wordBreak: 'break-all' }}>{registrationUrl}</code>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyValue(registrationUrl, 'Registration URL')}>
                  <Copy size={12} /> Copy
                </button>
              </div>
            </div>

            <div className="grid2" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Approval Workflow</label>
                <select className="input" value={rApprovalMode} onChange={e => setRApprovalMode(e.target.value as 'auto' | 'manual')}>
                  <option value="manual">Admin Manual Approval (review &amp; approve before portal access)</option>
                  <option value="auto">Auto-Approve Immediately (instant Customer + Portal login)</option>
                </select>
              </div>
              <div className="field">
                <label className="label">Default Account Type</label>
                <select className="input" value={rDefaultType} onChange={e => setRDefaultType(e.target.value as 'company' | 'individual')}>
                  <option value="company">Company / Organization</option>
                  <option value="individual">Individual Client</option>
                </select>
              </div>
            </div>

            <div className="col" style={{ gap: 8 }}>
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={rAllowGoogle} onChange={e => setRAllowGoogle(e.target.checked)} />
                Allow clients to register using Google Sign-Up (when Google OAuth is enabled)
              </label>
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={rNotifyAdmin} onChange={e => setRNotifyAdmin(e.target.checked)} />
                Notify workspace admins by email when a new registration awaits approval
              </label>
            </div>

            <div>
              <label className="label">Default Client Portal Permissions for Approved Clients</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                {PORTAL_PERM_LABELS.map(([key, label]) => {
                  const active = Boolean(rPortalPerms[key]);
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`badge ${active ? 'green' : ''}`}
                      style={{ cursor: 'pointer', border: '1px solid var(--border)' }}
                      onClick={() => setRPortalPerms(prev => ({ ...prev, [key]: !prev[key] }))}
                    >
                      {active && <Check size={11} />} {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="field">
              <label className="label">Welcome Message (optional, shown on registration page)</label>
              <textarea
                className="input"
                rows={2}
                placeholder="Create your client account to view invoices, proposals, projects, and support tickets."
                value={rWelcomeMsg}
                onChange={e => setRWelcomeMsg(e.target.value)}
              />
            </div>

            <div>
              <button type="submit" className="btn btn-primary" disabled={saveMut.isPending}>
                Save Client Registration Settings
              </button>
            </div>
          </div>
        </form>
      )}

      {tab === 'approvals' && canReviewClients && (
        <section className="panel" style={{ overflowX: 'auto' }}>
          <div className="panel-h">
            <h2>Client Self-Registration Queue ({registrations.length})</h2>
          </div>
          {registrations.length === 0 ? (
            <EmptyState
              icon={<UserCheck size={20} />}
              title="No client registrations yet"
              text="Self-registered client profiles submitted via /portal/register appear here for review."
            />
          ) : (
            <table className="perm-t" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  <th style={{ paddingLeft: 14, textAlign: 'left' }}>Client / Company</th>
                  <th style={{ textAlign: 'left' }}>Contact</th>
                  <th>Source</th>
                  <th>Status</th>
                  <th>Submitted</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {registrations.map(reg => (
                  <tr key={reg.id}>
                    <td style={{ paddingLeft: 14, textAlign: 'left' }}>
                      <div className="col">
                        <strong>{reg.companyName}</strong>
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          {reg.accountType}
                          {reg.website ? ` · ${reg.website}` : ''}
                        </span>
                      </div>
                    </td>
                    <td style={{ textAlign: 'left' }}>
                      <div className="col">
                        <span>
                          {reg.firstName} {reg.lastName}
                        </span>
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          {reg.email}
                          {reg.phone ? ` · ${reg.phone}` : ''}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="badge">{reg.viaGoogle ? 'Google' : 'Email'}</span>
                    </td>
                    <td>
                      <span className={`badge ${reg.status === 'approved' ? 'green' : reg.status === 'rejected' ? 'red' : 'amber'}`}>{reg.status}</span>
                    </td>
                    <td className="faint" style={{ fontSize: 12 }}>
                      {new Date(reg.createdAt).toLocaleDateString()}
                    </td>
                    <td>
                      {reg.status === 'pending' ? (
                        rejectingId === reg.id ? (
                          <div className="row" style={{ gap: 4 }}>
                            <input
                              className="input"
                              style={{ height: 28, fontSize: 12, width: 150 }}
                              placeholder="Reason…"
                              value={rejectReason}
                              onChange={e => setRejectReason(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => reviewMut.mutate({ id: reg.id, action: 'reject', reason: rejectReason })}
                            >
                              Confirm
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRejectingId(null)}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={reviewMut.isPending}
                              onClick={() => reviewMut.mutate({ id: reg.id, action: 'approve' })}
                            >
                              <CheckCircle2 size={12} /> Approve
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRejectingId(reg.id)}>
                              <XCircle size={12} /> Reject
                            </button>
                          </div>
                        )
                      ) : (
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          {reg.rejectionReason || (reg.reviewedAt ? new Date(reg.reviewedAt).toLocaleDateString() : '—')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
