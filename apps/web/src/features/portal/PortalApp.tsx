import { HelpCenter } from '../help/HelpCenter.js';
import { useQuery } from '@tanstack/react-query';
import type { ClientPolicyDocument } from '@crm-studio/shared';
import { htmlToPlainText as plainText } from '../../components/ticket-text.js';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileSignature,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  House,
  KeyRound,
  LifeBuoy,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Moon,
  Paperclip,
  Plus,
  Receipt,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  User as UserIcon,
  UserPlus,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  APP_NAME,
  evaluatePasswordStrength,
  formatMoney,
  type ContractDto,
  type EstimateDto,
  type PortalDashboardPayload,
  type PortalProjectDetailDto,
  type PortalPublicDepartmentDto,
  type PortalSessionPayload,
  type PortalTicketDto,
  type PortalTicketPriority,
  type ProposalDto,
  type PublicAuthConfigDto,
  type UserAccentKey,
  type UserDensity,
  type UserThemeMode,
} from '@crm-studio/shared';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { SafeHtml } from '../../components/SafeHtml.js';
import { TurnstileWidget } from '../../components/TurnstileWidget.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { useWorkspaceCustomCode } from '../../lib/customCode.js';
import { toSameOriginApiUrl } from '../../lib/publicUrl.js';
import { contractStatusBadge } from '../engagement/ContractsPage.js';
import { proposalStatusBadge } from '../engagement/ProposalsPage.js';
import { CustomerStatementPanel } from '../billing/CustomerStatementPanel.js';
import { ClientDashboard, type ClientDashboardRoute } from './ClientDashboard.js';
import { ProjectReviews } from '../pm/ProjectReviews.js';
import { PortalBilling } from './PortalBilling.js';
import { ClientProfilePage } from './ClientProfilePage.js';

type PortalRoute = ClientDashboardRoute | 'statement' | 'insurance';

export function PortalApp({
  theme,
  onToggleTheme,
  onApplyAppearance,
}: {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onApplyAppearance?: (patch: { theme?: UserThemeMode; accent?: UserAccentKey; density?: UserDensity }) => void;
}) {
  const { toast } = useToast();
  useWorkspaceCustomCode('portal', true);
  const [session, setSession] = useState<PortalSessionPayload | null>(null);
  const insurance = useQuery({
    queryKey: ['portal-insurance', session?.workspace.id, session?.customer.id, session?.contact.id],
    queryFn: ({ signal }) => apiFetch<{ documents: ClientPolicyDocument[] }>('/api/v1/portal/insurance', { signal }),
    enabled: !!session && !session.impersonation,
    retry: false,
    refetchInterval: 30000,
    gcTime: 0,
  });
  const released = insurance.isError ? [] : (insurance.data?.documents ?? []);
  const [loadingAuth, setLoadingAuth] = useState(true);

  // Login & self-registration state
  const isRegisterPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/portal/register');
  const [authTab, setAuthTab] = useState<'password' | 'magic' | 'register'>(isRegisterPath ? 'register' : 'password');
  const [authCfg, setAuthCfg] = useState<PublicAuthConfigDto | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [magicMsg, setMagicMsg] = useState<{ text: string; devMagicUrl?: string } | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  // Client self-registration fields
  const [regType, setRegType] = useState<'company' | 'individual'>('company');
  const [regCompany, setRegCompany] = useState('');
  const [regFirst, setRegFirst] = useState('');
  const [regLast, setRegLast] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regWebsite, setRegWebsite] = useState('');
  const [regNotes, setRegNotes] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regPendingMsg, setRegPendingMsg] = useState<string | null>(null);

  // Navigation & data state
  const [mobileNav, setMobileNav] = useState(false);
  const [route, setRoute] = useState<PortalRoute>('dashboard');
  const [dashboard, setDashboard] = useState<PortalDashboardPayload | null>(null);
  const [projects, setProjects] = useState<PortalProjectDetailDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [discussionBody, setDiscussionBody] = useState('');
  const [proposals, setProposals] = useState<ProposalDto[]>([]);
  const [estimates, setEstimates] = useState<EstimateDto[]>([]);
  const [statementPeriod, setStatementPeriod] = useState<{ currency: string; date?: string }>();
  function openStatement(currency: string, date?: string) {
    setStatementPeriod({ currency, date });
    setRoute('statement');
  }
  const [contracts, setContracts] = useState<ContractDto[]>([]);
  const [tickets, setTickets] = useState<PortalTicketDto[]>([]);
  const [departments, setDepartments] = useState<PortalPublicDepartmentDto[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [showNewTicket, setShowNewTicket] = useState(false);
  const [tSubject, setTSubject] = useState('');
  const [tDeptId, setTDeptId] = useState('');
  const [tDept, setTDept] = useState('General Support');
  const [tPriority, setTPriority] = useState<PortalTicketPriority>('medium');
  const [tDesc, setTDesc] = useState('');
  async function refreshSession() {
    setLoadingAuth(true);
    try {
      const params = new URLSearchParams(window.location.search);
      const magicToken = params.get('magic_token');
      if (magicToken) {
        const res = await apiFetch<{ session: PortalSessionPayload }>('/api/v1/portal/auth/magic-link/verify', {
          method: 'POST',
          body: JSON.stringify({ token: magicToken }),
        });
        setSession(res.session);
        window.history.replaceState({}, '', '/portal');
        return;
      }
      const res = await apiFetch<{ session: PortalSessionPayload }>('/api/v1/portal/auth/me');
      setSession(res.session);
    } catch {
      setSession(null);
    } finally {
      setLoadingAuth(false);
    }
  }

  useEffect(() => {
    void refreshSession();
    void apiFetch<PublicAuthConfigDto>('/api/v1/auth/public-config')
      .then(cfg => {
        setAuthCfg(cfg);
        setRegType(cfg.clientRegistration.defaultCustomerType);
      })
      .catch(() => null);
    const params = new URLSearchParams(window.location.search);
    const oauthErr = params.get('auth_error');
    if (oauthErr) {
      setAuthErr(oauthErr);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (params.get('registered') === 'pending') {
      setRegPendingMsg('Your client profile was submitted via Google and is pending administrator approval.');
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // A staff access change can happen while a portal tab is open. Clear cached
  // sections before rendering a different identity or permission set.
  useEffect(() => {
    if (!session) return;
    let disposed = false;
    const check = async () => {
      if (document.hidden || disposed) return;
      try {
        const { session: current } = await apiFetch<{ session: PortalSessionPayload }>('/api/v1/portal/auth/me');
        if (
          !disposed &&
          (current.contact.id !== session.contact.id ||
            current.customer.id !== session.customer.id ||
            current.contact.isPrimary !== session.contact.isPrimary ||
            JSON.stringify(current.contact.permissions) !== JSON.stringify(session.contact.permissions))
        )
          window.location.reload();
      } catch (err) {
        if (!disposed && err instanceof ApiClientError && err.status === 401) window.location.reload();
      }
    };
    window.addEventListener('focus', check);
    const timer = window.setInterval(check, 30000);
    return () => {
      disposed = true;
      window.removeEventListener('focus', check);
      window.clearInterval(timer);
    };
  }, [session]);

  async function loadRouteData(target: PortalRoute, activeSession: PortalSessionPayload) {
    try {
      if (target === 'dashboard') {
        setDashboard(await apiFetch<PortalDashboardPayload>('/api/v1/portal/dashboard'));
      } else if (target === 'projects' && activeSession.contact.permissions.projects) {
        const res = await apiFetch<{ projects: PortalProjectDetailDto[] }>('/api/v1/portal/projects');
        setProjects(res.projects);
      } else if (target === 'proposals' && activeSession.contact.permissions.proposals) {
        const res = await apiFetch<{ proposals: ProposalDto[] }>('/api/v1/portal/proposals');
        setProposals(res.proposals);
      } else if (target === 'estimates' && activeSession.contact.permissions.estimates) {
        const res = await apiFetch<{ estimates: EstimateDto[] }>('/api/v1/portal/estimates');
        setEstimates(res.estimates);
      } else if (target === 'contracts' && activeSession.contact.permissions.contracts) {
        const res = await apiFetch<{ contracts: ContractDto[] }>('/api/v1/portal/contracts');
        setContracts(res.contracts);
      } else if (target === 'tickets' && activeSession.contact.permissions.tickets) {
        const [res, deptRes] = await Promise.all([
          apiFetch<{ tickets: PortalTicketDto[] }>('/api/v1/portal/tickets'),
          apiFetch<{ departments: PortalPublicDepartmentDto[] }>('/api/v1/portal/departments').catch(() => ({ departments: [] })),
        ]);
        setTickets(res.tickets);
        setDepartments(deptRes.departments);
        if (deptRes.departments.length > 0) {
          const def = deptRes.departments.find(d => d.isDefault) ?? deptRes.departments[0]!;
          setTDeptId(prev => prev || def.id);
          setTDept(prev => (prev === 'General Support' ? def.name : prev));
        }
      }
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        window.location.reload();
        return;
      }
      toast(err instanceof Error ? err.message : 'Unable to load portal data');
    }
  }

  useEffect(() => {
    if (!session) {
      onApplyAppearance?.({ theme: 'system', accent: 'workspace', density: 'comfortable' });
      return;
    }
    if (session.contact.preferences) {
      onApplyAppearance?.({
        theme: session.contact.preferences.theme,
        accent: session.contact.preferences.accent,
        density: session.contact.preferences.density,
      });
    }
    void loadRouteData(route, session);
  }, [session?.contact.id, route]);

  const portalLoginTurnstileOn = Boolean(authCfg?.turnstile.enabled && authCfg.turnstile.siteKey && authCfg.turnstile.forms.portalLogin);
  const clientRegTurnstileOn = Boolean(authCfg?.turnstile.enabled && authCfg.turnstile.siteKey && authCfg.turnstile.forms.clientRegistration);

  async function handlePasswordLogin(e: FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthErr(null);
    try {
      const res = await apiFetch<{ session: PortalSessionPayload }>('/api/v1/portal/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          password,
          ...(portalLoginTurnstileOn && turnstileToken ? { turnstileToken } : {}),
        }),
      });
      setSession(res.session);
    } catch (err) {
      if (portalLoginTurnstileOn) setTurnstileResetKey(k => k + 1);
      setAuthErr(err instanceof Error ? err.message : 'Invalid credentials');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleMagicLinkRequest(e: FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthErr(null);
    setMagicMsg(null);
    try {
      const res = await apiFetch<{ message: string; devMagicUrl?: string }>('/api/v1/portal/auth/magic-link', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          ...(portalLoginTurnstileOn && turnstileToken ? { turnstileToken } : {}),
        }),
      });
      setMagicMsg({ text: res.message, devMagicUrl: res.devMagicUrl });
    } catch (err) {
      if (portalLoginTurnstileOn) setTurnstileResetKey(k => k + 1);
      setAuthErr(err instanceof Error ? err.message : 'Unable to send magic link');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleClientRegister(e: FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthErr(null);
    setRegPendingMsg(null);
    try {
      const res = await apiFetch<{ status: 'approved' | 'pending'; message: string; session?: PortalSessionPayload }>('/api/v1/auth/client-register', {
        method: 'POST',
        body: JSON.stringify({
          accountType: regType,
          companyName: regType === 'company' ? regCompany.trim() : `${regFirst.trim()} ${regLast.trim()}`.trim(),
          firstName: regFirst.trim(),
          lastName: regLast.trim(),
          email: regEmail.trim(),
          phone: regPhone.trim(),
          website: regWebsite.trim(),
          notes: regNotes.trim(),
          password: regPassword,
          ...(clientRegTurnstileOn && turnstileToken ? { turnstileToken } : {}),
        }),
      });
      if (res.status === 'approved' && res.session) {
        setSession(res.session);
        window.history.replaceState({}, '', '/portal');
        toast(res.message);
      } else {
        setRegPendingMsg(res.message);
        setRegPassword('');
      }
    } catch (err) {
      if (clientRegTurnstileOn) setTurnstileResetKey(k => k + 1);
      setAuthErr(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    const res = await apiFetch<{ wasImpersonating?: boolean; returnUrl?: string }>('/api/v1/portal/auth/logout', { method: 'POST' }).catch(() => null);
    if (!res) {
      toast('Sign-out was not confirmed. Check your connection and try again.');
      return;
    }
    setSession(null);
    setDashboard(null);
    setRoute('dashboard');
    setProjects([]);
    setProposals([]);
    setEstimates([]);
    setContracts([]);
    setTickets([]);
    setDepartments([]);
    if (res?.wasImpersonating && res.returnUrl) {
      window.location.assign(res.returnUrl);
    }
  }

  async function handleExitImpersonation() {
    const res = await apiFetch<{ returnUrl?: string }>('/api/v1/portal/impersonation/exit', { method: 'POST' }).catch(() => null);
    window.location.assign(res?.returnUrl || (session?.customer.id ? `/customers/${session.customer.id}` : '/customers'));
  }

  async function handlePostDiscussion(e: FormEvent) {
    e.preventDefault();
    if (!session || !selectedProjectId || !discussionBody.trim()) return;
    try {
      await apiFetch(`/api/v1/portal/projects/${selectedProjectId}/discussions`, {
        method: 'POST',
        body: JSON.stringify({ body: discussionBody.trim() }),
      });
      setDiscussionBody('');
      toast('Comment posted');
      await loadRouteData('projects', session);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to post comment');
    }
  }

  async function handleCreateTicket(e: FormEvent) {
    e.preventDefault();
    if (!session || !tSubject.trim()) return;
    if (!plainText(tDesc)) return toast('Describe the issue before sending.');
    try {
      const chosenDept = departments.find(d => d.id === tDeptId);
      await apiFetch('/api/v1/portal/tickets', {
        method: 'POST',
        body: JSON.stringify({
          subject: tSubject.trim(),
          departmentId: chosenDept?.id ?? null,
          department: chosenDept?.name ?? tDept,
          priority: tPriority,
          description: plainText(tDesc),
          descriptionHtml: tDesc,
        }),
      });
      setShowNewTicket(false);
      setTSubject('');
      setTDesc('');
      toast('Support ticket submitted');
      await loadRouteData('tickets', session);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to create ticket');
    }
  }

  async function handleReplyTicket(e: FormEvent) {
    e.preventDefault();
    if (!session || !selectedTicketId) return;
    if (!plainText(replyBody)) return toast('Write a reply before sending.');
    try {
      await apiFetch(`/api/v1/portal/tickets/${selectedTicketId}/replies`, {
        method: 'POST',
        body: JSON.stringify({ body: plainText(replyBody), bodyHtml: replyBody }),
      });
      setReplyBody('');
      toast('Reply sent');
      await loadRouteData('tickets', session);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to send reply');
    }
  }

  if (loadingAuth) {
    return (
      <div className="auth" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <span className="muted">Loading Client Portal…</span>
      </div>
    );
  }

  // ---- Portal Login / Magic Link / Self-Registration Screen ----
  if (!session) {
    const portalLogo = toSameOriginApiUrl(authCfg?.workspace?.logoUrl);
    const pwStrength = evaluatePasswordStrength(regPassword);
    const canSelfRegister = Boolean(authCfg?.clientRegistration.enabled);
    const showGooglePortal = Boolean(authCfg?.googleAuth.portalEnabled);

    return (
      <div className="auth" style={{ alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div className="panel col" style={{ width: '100%', maxWidth: authTab === 'register' ? 500 : 420, padding: 28, gap: 16 }}>
          <div className="row">
            {portalLogo ? (
              <img src={portalLogo} alt={authCfg?.workspace?.name || APP_NAME} style={{ maxHeight: 34, maxWidth: 130, objectFit: 'contain' }} />
            ) : (
              <img src="/favicon.svg" alt="" width={26} height={26} style={{ borderRadius: 6 }} />
            )}
            <div style={{ marginLeft: 6 }}>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{authCfg?.workspace?.name || APP_NAME} Client Portal</div>
              <div className="muted" style={{ fontSize: 12 }}>
                Projects, Proposals, Estimates, Invoices &amp; Contracts
              </div>
            </div>
            <span className="sp" />
            <button type="button" className="ibtn ibtn-sm" onClick={onToggleTheme} aria-label="Toggle theme">
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>

          <div className="row" style={{ gap: 4, background: 'var(--surface-2)', padding: 3, borderRadius: 8 }}>
            <button
              type="button"
              className={`btn btn-sm grow ${authTab === 'password' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => {
                setAuthTab('password');
                setAuthErr(null);
              }}
            >
              <KeyRound size={13} /> Password
            </button>
            <button
              type="button"
              className={`btn btn-sm grow ${authTab === 'magic' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => {
                setAuthTab('magic');
                setAuthErr(null);
              }}
            >
              <Sparkles size={13} /> Magic Link
            </button>
            {canSelfRegister && (
              <button
                type="button"
                className={`btn btn-sm grow ${authTab === 'register' ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => {
                  setAuthTab('register');
                  setAuthErr(null);
                }}
              >
                <UserPlus size={13} /> Register
              </button>
            )}
          </div>

          {authErr && (
            <div style={{ padding: '9px 12px', borderRadius: 8, background: 'rgba(178,60,48,0.1)', color: 'var(--red)', fontSize: 13 }}>{authErr}</div>
          )}

          {regPendingMsg && (
            <div style={{ padding: 14, borderRadius: 10, background: 'rgba(61,142,95,0.1)', border: '1px solid var(--green)', fontSize: 13 }}>
              <div className="row" style={{ gap: 6, color: 'var(--green)', fontWeight: 700, marginBottom: 4 }}>
                <CheckCircle2 size={15} /> Registration Submitted
              </div>
              <div>{regPendingMsg}</div>
            </div>
          )}

          {authTab === 'password' && (
            <form className="col" style={{ gap: 12 }} onSubmit={handlePasswordLogin}>
              <div className="field">
                <label className="label">Contact Email</label>
                <input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@company.com" required />
              </div>
              <div className="field">
                <label className="label">Portal Password</label>
                <input className="input" type="password" value={password} onChange={e => setPassword(e.target.value)} required />
              </div>
              {portalLoginTurnstileOn && authCfg && (
                <TurnstileWidget
                  siteKey={authCfg.turnstile.siteKey}
                  action="portal_login"
                  theme={theme}
                  appearance={authCfg.turnstile.appearance}
                  resetKey={turnstileResetKey}
                  onToken={setTurnstileToken}
                />
              )}
              <button type="submit" className="btn btn-primary" disabled={authBusy || (portalLoginTurnstileOn && !turnstileToken)}>
                {authBusy ? 'Signing in…' : 'Sign in to Client Portal'}
              </button>
            </form>
          )}

          {authTab === 'magic' && (
            <form className="col" style={{ gap: 12 }} onSubmit={handleMagicLinkRequest}>
              <div className="field">
                <label className="label">Contact Email</label>
                <input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@company.com" required />
              </div>
              {portalLoginTurnstileOn && authCfg && (
                <TurnstileWidget
                  siteKey={authCfg.turnstile.siteKey}
                  action="portal_login"
                  theme={theme}
                  appearance={authCfg.turnstile.appearance}
                  resetKey={turnstileResetKey}
                  onToken={setTurnstileToken}
                />
              )}
              <button type="submit" className="btn btn-primary" disabled={authBusy || (portalLoginTurnstileOn && !turnstileToken)}>
                <Mail size={14} /> {authBusy ? 'Generating link…' : 'Send Magic Sign-In Link'}
              </button>
              {magicMsg && (
                <div style={{ padding: 12, borderRadius: 8, background: 'rgba(61,142,95,0.1)', fontSize: 12.5 }}>
                  <div>{magicMsg.text}</div>
                  {magicMsg.devMagicUrl && (
                    <a href={magicMsg.devMagicUrl} className="btn btn-secondary btn-sm" style={{ marginTop: 8, display: 'inline-flex' }}>
                      Open Magic Link Now
                    </a>
                  )}
                </div>
              )}
            </form>
          )}

          {authTab === 'register' &&
            (canSelfRegister ? (
              <form className="col" style={{ gap: 11 }} onSubmit={handleClientRegister}>
                {authCfg?.clientRegistration.welcomeMessage && (
                  <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                    {authCfg.clientRegistration.welcomeMessage}
                  </p>
                )}
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className={`btn btn-sm grow ${regType === 'company' ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setRegType('company')}
                  >
                    Company / Organization
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm grow ${regType === 'individual' ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setRegType('individual')}
                  >
                    Individual Client
                  </button>
                </div>
                {regType === 'company' && (
                  <div className="field">
                    <label className="label">Company / Organization Name *</label>
                    <input className="input" value={regCompany} onChange={e => setRegCompany(e.target.value)} placeholder="Acme Studios Ltd" required />
                  </div>
                )}
                <div className="grid2" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">First Name *</label>
                    <input className="input" value={regFirst} onChange={e => setRegFirst(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label className="label">Last Name</label>
                    <input className="input" value={regLast} onChange={e => setRegLast(e.target.value)} />
                  </div>
                </div>
                <div className="grid2" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Email Address *</label>
                    <input className="input" type="email" value={regEmail} onChange={e => setRegEmail(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label className="label">Phone / WhatsApp</label>
                    <input className="input" value={regPhone} onChange={e => setRegPhone(e.target.value)} placeholder="+234…" />
                  </div>
                </div>
                {regType === 'company' && (
                  <div className="field">
                    <label className="label">Website (optional)</label>
                    <input className="input" value={regWebsite} onChange={e => setRegWebsite(e.target.value)} placeholder="https://…" />
                  </div>
                )}
                <div className="field">
                  <label className="label">Password *</label>
                  <input
                    className="input"
                    type="password"
                    value={regPassword}
                    onChange={e => setRegPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                  />
                  {regPassword && (
                    <span className="hint" style={{ color: pwStrength.color }}>
                      Password strength: {pwStrength.label}
                    </span>
                  )}
                </div>
                <div className="field">
                  <label className="label">Project / Inquiry Note (optional)</label>
                  <textarea
                    className="input"
                    rows={2}
                    value={regNotes}
                    onChange={e => setRegNotes(e.target.value)}
                    placeholder="Tell us briefly how we can help…"
                  />
                </div>
                {clientRegTurnstileOn && authCfg && (
                  <TurnstileWidget
                    siteKey={authCfg.turnstile.siteKey}
                    action="client_register"
                    theme={theme}
                    appearance={authCfg.turnstile.appearance}
                    resetKey={turnstileResetKey}
                    onToken={setTurnstileToken}
                  />
                )}
                <button type="submit" className="btn btn-primary" disabled={authBusy || (clientRegTurnstileOn && !turnstileToken)}>
                  <UserPlus size={14} />{' '}
                  {authBusy ? 'Submitting…' : authCfg?.clientRegistration.approvalMode === 'auto' ? 'Create Client Account' : 'Submit Profile for Approval'}
                </button>
              </form>
            ) : (
              <div className="muted" style={{ fontSize: 13 }}>
                Self-registration is currently disabled. Contact your account manager to enable portal access.
              </div>
            ))}

          {showGooglePortal && (authTab !== 'register' || authCfg?.clientRegistration.allowGoogleSignup) && (
            <>
              <div className="row" style={{ gap: 10, color: 'var(--text-3)', fontSize: 12 }}>
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                <span>or</span>
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              </div>
              <a
                href={`/api/v1/auth/google/start?audience=portal&mode=${authTab === 'register' ? 'register' : 'login'}`}
                className="btn btn-secondary"
                style={{ justifyContent: 'center', gap: 10 }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.83z" />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.1A12 12 0 0 0 12 24z"
                  />
                  <path fill="#FBBC05" d="M5.29 14.3A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.3V6.6H1.28a12 12 0 0 0 0 10.8l4.01-3.1z" />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4.01 3.1C6.23 6.86 8.88 4.75 12 4.75z"
                  />
                </svg>
                {authTab === 'register' ? 'Sign up with Google' : 'Continue with Google'}
              </a>
            </>
          )}

          <div className="muted" style={{ fontSize: 12, textAlign: 'center', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
            Staff member?{' '}
            <a href="/" style={{ color: 'var(--accent)', fontWeight: 600 }}>
              Go to Workspace Login
            </a>
          </div>
        </div>
      </div>
    );
  }

  const perms = session.contact.permissions;
  const selectedProject = selectedProjectId ? (projects.find(p => p.id === selectedProjectId) ?? null) : null;
  const selectedTicket = selectedTicketId ? (tickets.find(t => t.id === selectedTicketId) ?? null) : null;

  return (
    <div
      className={mobileNav ? 'shell mnav' : 'shell'}
      onKeyDown={e => {
        if (e.key === 'Escape') setMobileNav(false);
      }}
    >
      <nav
        className="side"
        id="portal-menu"
        aria-label="Client Portal"
        onClick={e => {
          if ((e.target as Element).closest('button,a,[role="button"]')) setMobileNav(false);
        }}
      >
        <div className="side-top">
          <div className="ws">
            <img src="/favicon.svg" alt="" width={22} height={22} style={{ borderRadius: 5 }} />
            <span className="ws-name trunc">{session.workspace.name}</span>
          </div>
        </div>

        <div className="side-scroll">
          <div style={{ padding: '6px 10px 10px', fontSize: 11.5 }} className="muted">
            <div style={{ fontWeight: 600, color: 'var(--text)' }}>{session.customer.companyName}</div>
            <div>Client Portal</div>
          </div>

          <button type="button" className={`sitem ${route === 'dashboard' ? 'on' : ''}`} onClick={() => setRoute('dashboard')}>
            <House size={16} /> <span>Dashboard</span>
          </button>

          {perms.projects && (
            <button
              type="button"
              className={`sitem ${route === 'projects' ? 'on' : ''}`}
              onClick={() => {
                setRoute('projects');
                setSelectedProjectId(null);
              }}
            >
              <FolderKanban size={16} /> <span>Projects</span>
            </button>
          )}
          {perms.proposals && (
            <button type="button" className={`sitem ${route === 'proposals' ? 'on' : ''}`} onClick={() => setRoute('proposals')}>
              <FileText size={16} /> <span>Proposals</span>
            </button>
          )}
          {perms.estimates && (
            <button type="button" className={`sitem ${route === 'estimates' ? 'on' : ''}`} onClick={() => setRoute('estimates')}>
              <FileSpreadsheet size={16} /> <span>Estimates</span>
            </button>
          )}
          {!!released.length && (
            <button type="button" className={`sitem ${route === 'insurance' ? 'on' : ''}`} onClick={() => setRoute('insurance')}>
              <ShieldCheck size={16} />
              <span>Insurance</span>
            </button>
          )}
          {perms.invoices && (
            <>
              <button type="button" className={`sitem ${route === 'invoices' ? 'on' : ''}`} onClick={() => setRoute('invoices')}>
                <Receipt size={16} /> <span>Invoices &amp; Payments</span>
              </button>
              {perms.credit_notes && (
                <button
                  type="button"
                  className={`sitem ${route === 'statement' ? 'on' : ''}`}
                  onClick={() => openStatement(session.customer.currency || session.workspace.defaultCurrency)}
                >
                  <FileText size={16} /> <span>Account Statement</span>
                </button>
              )}
            </>
          )}
          {perms.credit_notes && (
            <button type="button" className={`sitem ${route === 'credit_notes' ? 'on' : ''}`} onClick={() => setRoute('credit_notes')}>
              <CreditCard size={16} /> <span>Credit Notes</span>
            </button>
          )}
          {perms.contracts && (
            <button type="button" className={`sitem ${route === 'contracts' ? 'on' : ''}`} onClick={() => setRoute('contracts')}>
              <FileSignature size={16} /> <span>Contracts</span>
            </button>
          )}
          {perms.tickets && (
            <button
              type="button"
              className={`sitem ${route === 'tickets' ? 'on' : ''}`}
              onClick={() => {
                setRoute('tickets');
                setSelectedTicketId(null);
              }}
            >
              <LifeBuoy size={16} /> <span>Support Tickets</span>
            </button>
          )}
          <a href="/kb" target="_blank" rel="noreferrer" className="sitem">
            <ExternalLink size={16} /> <span>Knowledge Base</span>
          </a>
        </div>

        <div className="side-bot">
          <button type="button" className={`sitem ${route === 'profile' ? 'on' : ''}`} onClick={() => setRoute('profile')}>
            <UserIcon size={16} /> <span>Profile &amp; Settings</span>
          </button>
          <div
            className={`sitem ${route === 'profile' ? 'on' : ''}`}
            style={{ height: 38, cursor: 'pointer' }}
            onClick={() => setRoute('profile')}
            role="button"
            tabIndex={0}
            title="Open profile & preferences"
          >
            <div className="col" style={{ gap: 1, minWidth: 0 }}>
              <span className="trunc" style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--text)' }}>
                {session.contact.fullName}
              </span>
              <span className="trunc muted" style={{ fontSize: 11 }}>
                {session.contact.email}
              </span>
            </div>
            <button
              type="button"
              className="ibtn ibtn-xs"
              style={{ marginLeft: 'auto' }}
              onClick={e => {
                e.stopPropagation();
                void handleLogout();
              }}
              title="Sign out"
            >
              <LogOut size={13} />
            </button>
          </div>
        </div>
      </nav>

      {mobileNav && <button type="button" className="side-scrim" aria-label="Close menu" onClick={() => setMobileNav(false)} />}
      <main className="main">
        {session.impersonation && (
          <div
            style={{
              background: '#d97706',
              color: '#ffffff',
              padding: '8px 18px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              fontSize: 12.5,
              fontWeight: 500,
              zIndex: 50,
            }}
          >
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <ShieldAlert size={15} />
              <span>
                <strong>Admin Impersonation Mode:</strong> Viewing as <strong>{session.contact.fullName}</strong> ({session.customer.companyName}) · Signed in
                by {session.impersonation.staffName} · Expires {new Date(session.impersonation.expiresAt).toLocaleTimeString()}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: '#ffffff', color: '#92400e', border: 'none', fontWeight: 600 }}
              onClick={() => void handleExitImpersonation()}
            >
              <LogOut size={13} /> Exit Impersonation &amp; Return to Staff App
            </button>
          </div>
        )}
        <header className="topbar">
          <button
            type="button"
            aria-label="Open menu"
            aria-expanded={mobileNav}
            aria-controls="portal-menu"
            className="ibtn portal-menu-toggle"
            onClick={() => setMobileNav(true)}
          >
            <Menu size={18} />
          </button>
          <nav className="crumbs">
            <span className="cur" style={{ fontWeight: 600 }}>
              {session.customer.companyName} · {route.replace('_', ' ').replace(/\b\w/g, m => m.toUpperCase())}
            </span>
          </nav>
          <span className="sp" />
          <HelpCenter portal current={route} />
          <button type="button" className="ibtn" onClick={onToggleTheme} aria-label="Toggle theme">
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </header>

        <div className="content" key={route}>
          {route === 'dashboard' && (
            <ClientDashboard
              session={session}
              dashboard={dashboard}
              onNavigate={next => {
                setRoute(next);
                if (next === 'projects') setSelectedProjectId(null);
                if (next === 'tickets') setSelectedTicketId(null);
              }}
              onOpenProject={projectId => {
                setRoute('projects');
                setSelectedProjectId(projectId);
              }}
              onOpenNewTicket={() => {
                setRoute('tickets');
                setSelectedTicketId(null);
                setShowNewTicket(true);
              }}
            />
          )}

          {route === 'insurance' && (
            <section className="sblock">
              <h2>Insurance documents</h2>
              {!released.length && <p>No documents are available.</p>}
              {released.map(doc => (
                <div className="row" key={doc.id} style={{ flexWrap: 'wrap', gap: 12, paddingBlock: 16, borderTop: '1px solid var(--border)' }}>
                  <div style={{ flex: '1 1 200px', overflowWrap: 'anywhere' }}>
                    <strong>
                      {{ debit: 'Premium debit note', receipt: 'Premium receipt', policy: 'Policy', coverNote: 'Cover note' }[doc.kind]} · {doc.number}
                    </strong>
                    <div className="muted">Issued {new Date(doc.issuedAt).toLocaleDateString()}</div>
                  </div>
                  <a className="btn btn-secondary" href={'/api/v1/portal/insurance/' + doc.id} aria-label={'Download ' + doc.number}>
                    <Download size={15} />
                    Download PDF
                  </a>
                </div>
              ))}
            </section>
          )}
          {route === 'profile' && <ClientProfilePage session={session} onSessionUpdated={setSession} onApplyPortalAppearance={onApplyAppearance} />}

          {route === 'projects' && perms.projects && (
            <div className="page wide">
              {selectedProject ? (
                <>
                  <div className="ph">
                    <div>
                      <button type="button" className="btn btn-secondary btn-sm" style={{ marginBottom: 8 }} onClick={() => setSelectedProjectId(null)}>
                        <ArrowLeft size={13} /> All projects
                      </button>
                      <h1>{selectedProject.name}</h1>
                      <p>{selectedProject.description || `${selectedProject.key} · Status: ${selectedProject.status}`}</p>
                    </div>
                    <div className="badge">
                      {selectedProject.taskProgress.done}/{selectedProject.taskProgress.total} tasks completed
                    </div>
                  </div>

                  {perms.documents && perms.approvals && !session.impersonation && (
                    <div style={{ marginBottom: 14 }}>
                      <ProjectReviews
                        key={selectedProject.id}
                        projectId={selectedProject.id}
                        milestones={selectedProject.milestones}
                        visibility={selectedProject.visibility}
                        canWrite
                        contactId={session.contact.id}
                        onChange={() => void loadRouteData('projects', session)}
                      />
                    </div>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(340px,100%), 1fr))', gap: 14 }}>
                    {selectedProject.visibility.showMilestones && (
                      <section className="panel" style={{ padding: 16 }}>
                        <h3 style={{ marginTop: 0 }}>Milestones</h3>
                        {selectedProject.milestones.length === 0 ? (
                          <span className="muted">No milestones scheduled yet.</span>
                        ) : (
                          <div className="col" style={{ gap: 8 }}>
                            {selectedProject.milestones.map(m => (
                              <div key={m.id} className="row" style={{ padding: 8, borderRadius: 6, background: 'var(--surface-2)' }}>
                                <CheckCircle2 size={15} style={{ color: m.completedAt ? 'var(--green)' : 'var(--text-3)' }} />
                                <span style={{ fontWeight: 500 }}>{m.name}</span>
                                <span className="sp" />
                                <span className="muted" style={{ fontSize: 12 }}>
                                  {m.dueDate || 'TBD'}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {selectedProject.visibility.showTasks && (
                      <section className="panel" style={{ padding: 16 }}>
                        <h3 style={{ marginTop: 0 }}>Project Tasks</h3>
                        {selectedProject.tasks.length === 0 ? (
                          <span className="muted">No tasks shared.</span>
                        ) : (
                          <div className="col" style={{ gap: 6 }}>
                            {selectedProject.tasks.map(t => (
                              <div key={t.id} className="row" style={{ padding: '7px 10px', borderRadius: 6, background: 'var(--surface-2)' }}>
                                <code style={{ fontSize: 11.5 }}>{t.key}</code>
                                <span className="trunc" style={{ fontWeight: 500 }}>
                                  {t.title}
                                </span>
                                <span className="sp" />
                                <span className="badge">{t.status}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {selectedProject.visibility.showFiles && (
                      <section className="panel" style={{ padding: 16 }}>
                        <h3 style={{ marginTop: 0 }} className="row">
                          <Paperclip size={14} /> Shared Files
                        </h3>
                        {selectedProject.files.length === 0 ? (
                          <span className="muted">No shared files yet.</span>
                        ) : (
                          <div className="col" style={{ gap: 6 }}>
                            {selectedProject.files.map(f => (
                              <div key={f.id} className="row" style={{ padding: '7px 10px', borderRadius: 6, background: 'var(--surface-2)' }}>
                                <a className="link trunc" href={`/api/v1/portal/projects/${selectedProject.id}/files/${f.id}/download`}>
                                  {f.name}
                                </a>
                                <span className="sp" />
                                <span className="muted" style={{ fontSize: 11.5 }}>
                                  {Math.round(f.sizeBytes / 1024)} KB
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {selectedProject.visibility.showDiscussions && (
                      <section className="panel" style={{ padding: 16 }}>
                        <h3 style={{ marginTop: 0 }} className="row">
                          <MessageSquare size={14} /> Project Discussions
                        </h3>
                        <div className="col" style={{ gap: 8, marginBottom: 12 }}>
                          {selectedProject.discussions.length === 0 ? (
                            <span className="muted">No messages yet.</span>
                          ) : (
                            selectedProject.discussions.map(d => (
                              <div key={d.id} style={{ padding: 10, borderRadius: 8, background: 'var(--surface-2)' }}>
                                <div className="row" style={{ fontSize: 12 }}>
                                  <strong>{d.authorName}</strong>
                                  <span className="badge" style={{ marginLeft: 6 }}>
                                    {d.authorType}
                                  </span>
                                  <span className="sp" />
                                  <span className="muted">{new Date(d.createdAt).toLocaleString()}</span>
                                </div>
                                <div style={{ marginTop: 4, fontSize: 13 }}>{d.body}</div>
                              </div>
                            ))
                          )}
                        </div>
                        {selectedProject.visibility.allowClientComments && (
                          <form onSubmit={handlePostDiscussion} className="row" style={{ gap: 8 }}>
                            <input
                              className="input grow"
                              placeholder="Write an update or question…"
                              value={discussionBody}
                              onChange={e => setDiscussionBody(e.target.value)}
                              required
                            />
                            <button type="submit" className="btn btn-primary btn-sm">
                              <Send size={13} /> Post
                            </button>
                          </form>
                        )}
                      </section>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="ph">
                    <div>
                      <h1>Projects</h1>
                      <p>Live progress, milestones, shared files, and discussions for {session.customer.companyName}</p>
                    </div>
                  </div>
                  {projects.length === 0 ? (
                    <section className="panel">
                      <EmptyState
                        icon={<FolderKanban size={20} />}
                        title="No portal projects"
                        text="Your shared projects will appear here once linked to your company."
                      />
                    </section>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 14 }}>
                      {projects.map(p => (
                        <section
                          key={p.id}
                          className="panel col"
                          style={{ padding: 16, gap: 10, cursor: 'pointer' }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedProjectId(p.id);
                            }
                          }}
                          onClick={() => setSelectedProjectId(p.id)}
                        >
                          <div className="row">
                            <code style={{ fontSize: 11.5 }}>{p.key}</code>
                            <span className="sp" />
                            <span className="badge">{p.status}</span>
                          </div>
                          {p.pendingReviews && <strong style={{ color: 'var(--accent)' }}>{p.pendingReviews} awaiting your review</strong>}
                          <div>
                            <h3 style={{ margin: '0 0 4px' }}>{p.name}</h3>
                            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                              {p.description || 'Click to inspect milestones, tasks & updates.'}
                            </p>
                          </div>
                          <div className="row muted" style={{ fontSize: 12, marginTop: 'auto', paddingTop: 6 }}>
                            <span>
                              {p.taskProgress.done}/{p.taskProgress.total} tasks done
                            </span>
                            <span className="sp" />
                            <span>{p.dueDate ? `Due ${p.dueDate}` : 'Ongoing'}</span>
                          </div>
                        </section>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {route === 'proposals' && perms.proposals && (
            <div className="page wide">
              <div className="ph">
                <div>
                  <h1>Proposals</h1>
                  <p>Review proposals and available options.</p>
                </div>
              </div>
              <div className="panel" style={{ overflowX: 'auto' }}>
                <table className="perm-t" style={{ minWidth: 680 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', paddingLeft: 14 }}>Proposal</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'left' }}>Valid Until</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposals.map(p => (
                      <tr key={p.id}>
                        <td style={{ paddingLeft: 14 }}>
                          <div style={{ fontWeight: 600 }}>{p.title}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {p.proposalNumber}
                          </div>
                        </td>
                        <td>{proposalStatusBadge(p.status)}</td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(p.totalMinor, p.currency)}</td>
                        <td>{p.expiryDate}</td>
                        <td style={{ textAlign: 'right', paddingRight: 14 }}>
                          <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                            <a className="btn btn-primary btn-sm" href={`/p/proposal/${p.publicToken}`} target="_blank" rel="noreferrer">
                              <ExternalLink size={12} /> {perms.approvals ? 'Review & Sign' : 'View'}
                            </a>
                            {perms.documents && (
                              <a className="ibtn ibtn-xs" href={`/api/v1/public/proposal/${p.publicToken}/pdf`} target="_blank" rel="noreferrer" title="PDF">
                                <Download size={13} />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {proposals.length === 0 && (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 24 }} className="muted">
                          No proposals available.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {route === 'estimates' && perms.estimates && (
            <div className="page wide">
              <div className="ph">
                <div>
                  <h1>Estimates</h1>
                  <p>Review project quotes.</p>
                </div>
              </div>
              <div className="panel" style={{ overflowX: 'auto' }}>
                <table className="perm-t" style={{ minWidth: 680 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', paddingLeft: 14 }}>Estimate #</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'left' }}>Expiry</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {estimates.map(est => (
                      <tr key={est.id}>
                        <td style={{ paddingLeft: 14, fontWeight: 600 }}>{est.estimateNumber}</td>
                        <td>
                          <span className="badge">{est.status}</span>
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(est.totalMinor, est.currency)}</td>
                        <td>{est.expiryDate}</td>
                        <td style={{ textAlign: 'right', paddingRight: 14 }}>
                          <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                            <a className="btn btn-primary btn-sm" href={`/p/estimate/${est.publicToken}`} target="_blank" rel="noreferrer">
                              <ExternalLink size={12} /> {perms.approvals ? 'View / Accept' : 'View'}
                            </a>
                            {perms.documents && (
                              <a className="ibtn ibtn-xs" href={`/api/v1/public/estimate/${est.publicToken}/pdf`} target="_blank" rel="noreferrer">
                                <Download size={13} />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {estimates.length === 0 && (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 24 }} className="muted">
                          No estimates available.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {((route === 'invoices' && perms.invoices) || (route === 'credit_notes' && perms.credit_notes)) && (
            <PortalBilling session={session} section={route} openStatement={openStatement} openCredits={() => setRoute('credit_notes')} />
          )}
          {route === 'statement' && perms.invoices && perms.credit_notes && (
            <div className="page wide">
              <div className="ph">
                <div>
                  <h1>Account Statement</h1>
                  <p>Choose a period and currency. Open a reference to see the related invoice, receipt or credit note.</p>
                </div>
              </div>
              <CustomerStatementPanel
                contactId={session.contact.id}
                initialPeriod={statementPeriod}
                allowDownloads={perms.documents}
                mode="portal"
                customerName={session.customer.companyName}
              />
            </div>
          )}

          {route === 'contracts' && perms.contracts && (
            <div className="page wide">
              <div className="ph">
                <div>
                  <h1>Contracts</h1>
                  <p>Review agreements and signature status.</p>
                </div>
              </div>
              <div className="panel" style={{ overflowX: 'auto' }}>
                <table className="perm-t" style={{ minWidth: 720 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', paddingLeft: 14 }}>Contract</th>
                      <th style={{ textAlign: 'left' }}>Status</th>
                      <th style={{ textAlign: 'left' }}>Term</th>
                      <th style={{ textAlign: 'right' }}>Value</th>
                      <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contracts.map(c => (
                      <tr key={c.id}>
                        <td style={{ paddingLeft: 14 }}>
                          <div style={{ fontWeight: 600 }}>{c.title}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {c.contractNumber}
                          </div>
                        </td>
                        <td>{contractStatusBadge(c.status)}</td>
                        <td style={{ fontSize: 12.5 }}>
                          {c.startDate} → {c.endDate || 'Open'}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(c.valueMinor, c.currency)}</td>
                        <td style={{ textAlign: 'right', paddingRight: 14 }}>
                          <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                            <a className="btn btn-primary btn-sm" href={`/p/contract/${c.publicToken}`} target="_blank" rel="noreferrer">
                              {!perms.approvals || c.signedAt ? 'View' : 'Review & Sign'}
                            </a>
                            {perms.documents && (
                              <a
                                className="ibtn ibtn-xs"
                                href={`/api/v1/public/contract/${c.publicToken}/pdf`}
                                target="_blank"
                                rel="noreferrer"
                                title="Contract PDF"
                              >
                                <Download size={13} />
                              </a>
                            )}
                            {perms.documents && c.signedAt && (
                              <a
                                className="ibtn ibtn-xs"
                                href={`/api/v1/public/contract/${c.publicToken}/certificate-pdf`}
                                target="_blank"
                                rel="noreferrer"
                                title="Audit Certificate PDF"
                              >
                                <Award size={13} />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {contracts.length === 0 && (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 24 }} className="muted">
                          No contracts available.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {route === 'tickets' && perms.tickets && (
            <div className="page wide">
              {selectedTicket ? (
                <>
                  <div className="ph">
                    <div>
                      <button type="button" className="btn btn-secondary btn-sm" style={{ marginBottom: 8 }} onClick={() => setSelectedTicketId(null)}>
                        <ArrowLeft size={13} /> All tickets
                      </button>
                      <h1>
                        {selectedTicket.ticketNumber} · {selectedTicket.subject}
                      </h1>
                      <p>
                        {selectedTicket.department} · Priority: {selectedTicket.priority} · Status: {selectedTicket.status}
                      </p>
                    </div>
                  </div>
                  <div className="col" style={{ gap: 12 }}>
                    <section className="panel" style={{ padding: 16 }}>
                      <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                        Original request · {new Date(selectedTicket.createdAt).toLocaleString()}
                      </div>
                      {selectedTicket.descriptionHtml ? (
                        <SafeHtml html={selectedTicket.descriptionHtml} style={{ fontSize: 14, lineHeight: 1.55 }} />
                      ) : (
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 14 }}>{selectedTicket.description}</div>
                      )}
                    </section>
                    {selectedTicket.replies.map(r => (
                      <section
                        key={r.id}
                        className="panel"
                        style={{ padding: 14, borderLeft: r.authorType === 'staff' ? '3px solid var(--accent)' : '3px solid var(--border-strong)' }}
                      >
                        <div className="row" style={{ fontSize: 12, marginBottom: 4 }}>
                          <strong>{r.authorName}</strong>
                          <span className="badge" style={{ marginLeft: 6 }}>
                            {r.authorType}
                          </span>
                          <span className="sp" />
                          <span className="muted">{new Date(r.createdAt).toLocaleString()}</span>
                        </div>
                        {r.bodyHtml ? (
                          <SafeHtml html={r.bodyHtml} style={{ fontSize: 13.5, lineHeight: 1.55 }} />
                        ) : (
                          <div style={{ whiteSpace: 'pre-wrap', fontSize: 13.5 }}>{r.body}</div>
                        )}
                      </section>
                    ))}
                    <form className="panel col" style={{ padding: 16, gap: 10 }} onSubmit={handleReplyTicket}>
                      <RichTextEditor value={replyBody} onChange={setReplyBody} showMergeFields={false} minHeight={110} />
                      <div>
                        <button type="submit" className="btn btn-primary btn-sm">
                          <Send size={13} /> Send reply
                        </button>
                      </div>
                    </form>
                  </div>
                </>
              ) : (
                <>
                  <div className="ph">
                    <div>
                      <h1>Support Tickets</h1>
                      <p>Submit requests and track support conversations with {session.workspace.name}</p>
                    </div>
                    <button type="button" className="btn btn-primary" onClick={() => setShowNewTicket(true)}>
                      <Plus size={14} /> New ticket
                    </button>
                  </div>
                  <div className="panel" style={{ overflowX: 'auto' }}>
                    <table className="perm-t" style={{ minWidth: 640 }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', paddingLeft: 14 }}>Ticket</th>
                          <th style={{ textAlign: 'left' }}>Department</th>
                          <th style={{ textAlign: 'left' }}>Priority</th>
                          <th style={{ textAlign: 'left' }}>Status</th>
                          <th style={{ textAlign: 'right', paddingRight: 14 }}>Replies</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tickets.map(t => (
                          <tr
                            key={t.id}
                            style={{ cursor: 'pointer' }}
                            onClick={() => {
                              setReplyBody('');
                              setSelectedTicketId(t.id);
                            }}
                          >
                            <td style={{ paddingLeft: 14 }}>
                              <div style={{ fontWeight: 600 }}>{t.subject}</div>
                              <div className="muted" style={{ fontSize: 11.5 }}>
                                {t.ticketNumber}
                              </div>
                            </td>
                            <td>{t.department}</td>
                            <td>
                              <span className="badge">{t.priority}</span>
                            </td>
                            <td>
                              <span className="badge">{t.status}</span>
                            </td>
                            <td style={{ textAlign: 'right', paddingRight: 14 }}>{t.replies.length}</td>
                          </tr>
                        ))}
                        {tickets.length === 0 && (
                          <tr>
                            <td colSpan={5} style={{ textAlign: 'center', padding: 24 }} className="muted">
                              No support tickets yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {showNewTicket && (
                <div className="modal-wrap">
                  <div className="scrim" onClick={() => setShowNewTicket(false)} />
                  <form className="modal fx-modal" onSubmit={handleCreateTicket}>
                    <div className="modal-h">
                      <h2>New Support Ticket</h2>
                      <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNewTicket(false)}>
                        <X size={15} />
                      </button>
                    </div>
                    <div className="modal-b col" style={{ gap: 12 }}>
                      <div className="field">
                        <label className="label">Subject</label>
                        <input className="input" value={tSubject} onChange={e => setTSubject(e.target.value)} required />
                      </div>
                      <div className="row" style={{ gap: 10 }}>
                        <div className="field grow">
                          <label className="label">Department</label>
                          {departments.length > 0 ? (
                            <select
                              className="input"
                              value={tDeptId}
                              onChange={e => {
                                setTDeptId(e.target.value);
                                const found = departments.find(d => d.id === e.target.value);
                                if (found) setTDept(found.name);
                              }}
                            >
                              {departments.map(d => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select className="input" value={tDept} onChange={e => setTDept(e.target.value)}>
                              <option value="General Support">General Support</option>
                              <option value="Billing & Payments">Billing &amp; Payments</option>
                              <option value="Technical Support">Technical Support</option>
                            </select>
                          )}
                        </div>
                        <div className="field" style={{ width: 150 }}>
                          <label className="label">Priority</label>
                          <select className="input" value={tPriority} onChange={e => setTPriority(e.target.value as PortalTicketPriority)}>
                            <option value="low">Low</option>
                            <option value="medium">Medium</option>
                            <option value="high">High</option>
                            <option value="urgent">Urgent</option>
                          </select>
                        </div>
                      </div>
                      <div className="field">
                        <label className="label">Description</label>
                        <RichTextEditor value={tDesc} onChange={setTDesc} showMergeFields={false} minHeight={145} />
                      </div>
                    </div>
                    <div className="modal-f">
                      <button type="button" className="btn btn-secondary" onClick={() => setShowNewTicket(false)}>
                        Cancel
                      </button>
                      <button type="submit" className="btn btn-primary">
                        Submit Ticket
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
