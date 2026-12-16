import { DemoAccountPicker } from './DemoBanner.js';
import { ResetInterval, scenarios } from './DemoSettings.js';
import { AlertCircle, ArrowLeft, CheckCircle2, DatabaseBackup, Eye, EyeOff, KeyRound, MailCheck, Moon, ShieldCheck, Sun, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  APP_NAME,
  CURRENCY_META,
  evaluatePasswordStrength,
  type AuthSessionPayload,
  type DemoAccount,
  type BackupRestoreResultDto,
  type BackupValidationResultDto,
  type PublicAuthConfigDto,
} from '@crm-studio/shared';
import { TurnstileWidget } from '../../components/TurnstileWidget.js';
import { ApiClientError, apiFetch } from '../../lib/api.js';
import { toSameOriginApiUrl } from '../../lib/publicUrl.js';
import { useAuth } from './AuthContext.js';

type AuthView = 'login' | 'setup' | 'setup-restore' | 'forgot' | 'forgot-sent' | 'reset' | 'reset-done';

interface AuthScreensProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

function StrengthMeter({ password }: { password: string }) {
  const { score, label, color } = evaluatePasswordStrength(password);
  if (!password) return null;
  return (
    <div className="col" style={{ gap: 4, marginTop: 4 }}>
      <div className="strength" aria-hidden="true">
        {[1, 2, 3, 4].map(i => (
          <i key={i} className={score >= i ? 'on' : ''} style={{ ['--c' as string]: color }} />
        ))}
      </div>
      <span className="hint" style={{ color }}>
        Password strength: {label}
      </span>
    </div>
  );
}

export function AuthScreens({ theme, onToggleTheme }: AuthScreensProps) {
  const { needsSetup, publicWorkspace, apiOffline, setSession, refresh } = useAuth();
  const [linkToken] = useState(() => (window.location.pathname === '/reset-password' ? new URLSearchParams(window.location.search).get('token') : null));

  const [view, setView] = useState<AuthView>(linkToken ? 'reset' : needsSetup ? 'setup' : 'login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Login state
  const [email, setEmail] = useState('admin@crmstudio.local');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [totpRequired, setTotpRequired] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [googleTotp, setGoogleTotp] = useState(false);

  // Setup state
  const [workspaceName, setWorkspaceName] = useState('CRM Studio');
  const [defaultCurrency, setDefaultCurrency] = useState('NGN');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [demoAccount, setDemoAccount] = useState<DemoAccount>('staff');
  const [scenario, setScenario] = useState<keyof typeof scenarios | ''>('');
  const [resetMinutes, setResetMinutes] = useState('60');
  const [setupPassword, setSetupPassword] = useState('');

  // Reset state
  const [resetToken, setResetToken] = useState(linkToken ?? '');
  const [newPassword, setNewPassword] = useState('');

  // Public auth config (Google OAuth, Turnstile, Client Registration, Workspace Logo)
  const [authCfg, setAuthCfg] = useState<PublicAuthConfigDto | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  // Fresh-install restore from backup state
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [backupValidation, setBackupValidation] = useState<BackupValidationResultDto | null>(null);
  const [backupRestored, setBackupRestored] = useState<BackupRestoreResultDto | null>(null);

  useEffect(() => {
    void apiFetch<PublicAuthConfigDto>('/api/v1/auth/public-config')
      .then(cfg => setAuthCfg(cfg))
      .catch(() => null);
    const params = new URLSearchParams(window.location.search);
    if (params.has('token') && window.location.pathname === '/reset-password') window.history.replaceState(null, '', '/reset-password');
    const oauthErr = params.get('auth_error');
    if (params.get('google_totp') === '1') {
      setGoogleTotp(true);
      setTotpRequired(true);
    }
    if (oauthErr) {
      setError(oauthErr);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const activeView: AuthView = needsSetup && view === 'login' ? 'setup' : view;
  const brandLogo = toSameOriginApiUrl(authCfg?.workspace?.logoUrl || publicWorkspace?.logoUrl);
  const loginTurnstileOn = Boolean(authCfg?.turnstile.enabled && authCfg.turnstile.siteKey && authCfg.turnstile.forms.staffLogin);
  const forgotTurnstileOn = Boolean(authCfg?.turnstile.enabled && authCfg.turnstile.siteKey && authCfg.turnstile.forms.staffForgotPassword);

  function clearErrors() {
    setError(null);
    setFieldErrors({});
  }

  async function handleSetup(e: FormEvent) {
    e.preventDefault();
    clearErrors();
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionPayload>('/api/v1/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          workspaceName,
          defaultCurrency,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          adminName,
          adminEmail,
          password: setupPassword,
          demo: scenario ? { scenario, resetMinutes: Number(resetMinutes) } : undefined,
        }),
      });
      setSession(session);
      await refresh();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        if (err.fieldErrors) setFieldErrors(err.fieldErrors);
      } else {
        setError('Could not connect to CRM Studio API.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function enterDemo() {
    clearErrors();
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionPayload>('/api/v1/auth/demo', { method: 'POST', body: JSON.stringify({ account: demoAccount }) });
      window.history.replaceState({}, '', '/');
      setSession(session);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to start the demo.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    clearErrors();
    setBusy(true);
    try {
      if (googleTotp) {
        const session = await apiFetch<AuthSessionPayload>('/api/v1/auth/google/totp', {
          method: 'POST',
          body: JSON.stringify({ totpCode }),
        });
        window.history.replaceState({}, '', window.location.pathname);
        setSession(session);
        return;
      }
      const session = await apiFetch<AuthSessionPayload>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          rememberMe,
          ...(totpRequired && totpCode ? { totpCode } : {}),
          ...(loginTurnstileOn && turnstileToken ? { turnstileToken } : {}),
        }),
      });
      setSession(session);
    } catch (err) {
      if (loginTurnstileOn) setTurnstileResetKey(k => k + 1);
      if (err instanceof ApiClientError) {
        if (err.code === 'TOTP_REQUIRED') {
          setTotpRequired(true);
          setError('Enter the 6-digit code from your authenticator app.');
        } else {
          setError(err.message);
          if (err.fieldErrors) setFieldErrors(err.fieldErrors);
        }
      } else {
        setError('Could not connect to CRM Studio API.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleForgot(e: FormEvent) {
    e.preventDefault();
    clearErrors();
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; devResetToken?: string }>('/api/v1/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({
          email,
          ...(forgotTurnstileOn && turnstileToken ? { turnstileToken } : {}),
        }),
      });
      setResetToken(res.devResetToken ?? '');
      setView('forgot-sent');
    } catch (err) {
      if (forgotTurnstileOn) setTurnstileResetKey(k => k + 1);
      setError(err instanceof ApiClientError ? err.message : 'Unable to send reset request.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(e: FormEvent) {
    e.preventDefault();
    clearErrors();
    setBusy(true);
    try {
      await apiFetch('/api/v1/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, password: newPassword }),
      });
      setResetToken('');
      setNewPassword('');
      setView('reset-done');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        if (err.fieldErrors) setFieldErrors(err.fieldErrors);
      } else {
        setError('Unable to reset password.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleValidateFreshBackup() {
    if (!backupFile) return;
    clearErrors();
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', backupFile);
      if (backupPassphrase.trim()) fd.append('migrationPassphrase', backupPassphrase.trim());
      const res = await apiFetch<BackupValidationResultDto>('/api/v1/auth/setup/restore/validate', { method: 'POST', body: fd });
      setBackupValidation(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to validate backup archive');
    } finally {
      setBusy(false);
    }
  }

  async function handleFreshRestore(e: FormEvent) {
    e.preventDefault();
    if (!backupFile) return;
    clearErrors();
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', backupFile);
      if (backupPassphrase.trim()) fd.append('migrationPassphrase', backupPassphrase.trim());
      const res = await apiFetch<BackupRestoreResultDto>('/api/v1/auth/setup/restore', { method: 'POST', body: fd });
      setBackupRestored(res);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore backup archive');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-top">
        <span className="brand">
          {brandLogo ? (
            <img src={brandLogo} alt={publicWorkspace?.name || APP_NAME} style={{ maxHeight: 26, maxWidth: 120, objectFit: 'contain' }} />
          ) : (
            <img src="/favicon.svg" alt="" width={22} height={22} style={{ borderRadius: 5 }} />
          )}
          <span>{publicWorkspace?.name || authCfg?.workspace?.name || APP_NAME}</span>
        </span>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="ibtn" onClick={onToggleTheme} aria-label="Toggle theme">
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
        </div>
      </div>

      <div className="auth-c">
        {apiOffline && (
          <div className="auth-card">
            <div className="alert danger" role="alert">
              <AlertCircle size={15} />
              <span>
                <strong>API unreachable.</strong> Start the backend (`pnpm dev`) and ensure PostgreSQL is running.
              </span>
            </div>
            <button type="button" className="btn btn-primary btn-lg btn-block" onClick={() => void refresh()}>
              Retry connection
            </button>
          </div>
        )}

        {!apiOffline && activeView === 'setup' && (
          <form className="auth-card fx-auth" onSubmit={handleSetup} noValidate>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <img src="/favicon.svg" alt="" width={34} height={34} style={{ borderRadius: 8 }} />
            </div>
            <h1>Initialize {APP_NAME}</h1>
            <p className="sub">Set up your organization and Owner account for this deployment.</p>

            {error && (
              <div className="alert danger" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}

            <div className="field">
              <label className="label" htmlFor="setup-ws">
                Workspace / Company name
              </label>
              <input
                id="setup-ws"
                className={`input input-lg ${fieldErrors.workspaceName ? 'is-error' : ''}`}
                value={workspaceName}
                onChange={e => setWorkspaceName(e.target.value)}
                placeholder="Acme Agency"
                required
              />
              {fieldErrors.workspaceName && <span className="err">{fieldErrors.workspaceName}</span>}
            </div>

            <div className="field">
              <label className="label" htmlFor="setup-cur">
                Default billing currency
              </label>
              <select id="setup-cur" className="input input-lg" value={defaultCurrency} onChange={e => setDefaultCurrency(e.target.value)}>
                {Object.entries(CURRENCY_META).map(([code, meta]) => (
                  <option key={code} value={code}>
                    {code} ({meta.symbol}) — {meta.name}
                  </option>
                ))}
              </select>
            </div>

            <label className="field">
              <span className="label">Activate demo mode?</span>
              <select className="input input-lg" value={scenario} onChange={e => setScenario(e.target.value as typeof scenario)}>
                <option value="">No, start with an empty workspace</option>
                <option value="professional">Yes, professional services</option>
                <option value="insurance">Yes, insurance broker</option>
              </select>
              <span className="hint">Demo mode adds public access to private copies of fictional data. Your owner workspace stays empty.</span>
            </label>
            {scenario && <ResetInterval value={resetMinutes} onChange={setResetMinutes} />}
            <div className="field">
              <label className="label" htmlFor="setup-name">
                Your full name
              </label>
              <input
                id="setup-name"
                className={`input input-lg ${fieldErrors.adminName ? 'is-error' : ''}`}
                value={adminName}
                onChange={e => setAdminName(e.target.value)}
                placeholder="Ada Lovelace"
                required
              />
              {fieldErrors.adminName && <span className="err">{fieldErrors.adminName}</span>}
            </div>

            <div className="field">
              <label className="label" htmlFor="setup-email">
                Admin email
              </label>
              <input
                id="setup-email"
                type="email"
                className={`input input-lg ${fieldErrors.adminEmail ? 'is-error' : ''}`}
                value={adminEmail}
                onChange={e => setAdminEmail(e.target.value)}
                placeholder="you@company.com"
                required
              />
              {fieldErrors.adminEmail && <span className="err">{fieldErrors.adminEmail}</span>}
            </div>

            <div className="field">
              <label className="label" htmlFor="setup-pw">
                Password
              </label>
              <input
                id="setup-pw"
                type="password"
                className={`input input-lg ${fieldErrors.password ? 'is-error' : ''}`}
                value={setupPassword}
                onChange={e => setSetupPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
              <StrengthMeter password={setupPassword} />
              {fieldErrors.password && <span className="err">{fieldErrors.password}</span>}
            </div>

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? 'Creating workspace…' : 'Complete setup'}
            </button>

            <p className="auth-foot">
              Migrating from another installation?{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  clearErrors();
                  setView('setup-restore');
                }}
              >
                Restore from backup archive
              </button>
            </p>
          </form>
        )}

        {!apiOffline && activeView === 'setup-restore' && (
          <form className="auth-card fx-auth" onSubmit={handleFreshRestore} noValidate>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <span className="ftype" style={{ ['--c' as string]: 'var(--accent)', width: 44, height: 44, borderRadius: 11 }}>
                <DatabaseBackup size={20} />
              </span>
            </div>
            <h1>Restore Installation</h1>
            <p className="sub">Migrate an existing CRM Studio workspace archive onto this new installation.</p>

            {error && (
              <div className="alert danger" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}

            {backupRestored ? (
              <div className="col" style={{ gap: 12 }}>
                <div style={{ padding: 14, borderRadius: 8, background: 'rgba(61,142,95,0.1)', color: 'var(--green)', fontSize: 13 }}>
                  <strong>{backupRestored.workspaceName}</strong> restored ({backupRestored.totalRowsRestored.toLocaleString()} rows,{' '}
                  {backupRestored.filesRestored} files).
                </div>
                <button type="button" className="btn btn-primary btn-lg btn-block" onClick={() => setView('login')}>
                  Continue to Sign In
                </button>
              </div>
            ) : (
              <>
                <div className="field">
                  <label className="label">Backup Archive (.crmbackup.json.gz or .json)</label>
                  <input
                    type="file"
                    accept=".gz,.json,.crmbackup"
                    className="input"
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      setBackupFile(e.target.files?.[0] ?? null);
                      setBackupValidation(null);
                    }}
                    required
                  />
                </div>
                <div className="field">
                  <label className="label">Migration Passphrase (if archive was encrypted)</label>
                  <input
                    type="password"
                    className="input input-lg"
                    placeholder="Optional passphrase"
                    value={backupPassphrase}
                    onChange={e => setBackupPassphrase(e.target.value)}
                  />
                </div>
                {backupValidation && (
                  <div style={{ padding: 10, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12.5 }}>
                    <strong>{backupValidation.manifest.sourceWorkspaceName}</strong> · {backupValidation.manifest.totalRows.toLocaleString()} rows ·{' '}
                    {backupValidation.manifest.filesCount} files
                    {backupValidation.warnings.map((w, i) => (
                      <div key={i} style={{ color: 'var(--amber)', marginTop: 4 }}>
                        • {w}
                      </div>
                    ))}
                  </div>
                )}
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-lg grow"
                    disabled={!backupFile || busy}
                    onClick={() => void handleValidateFreshBackup()}
                  >
                    Validate
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary btn-lg grow"
                    disabled={!backupFile || busy || (backupValidation !== null && !backupValidation.valid)}
                  >
                    <Upload size={14} /> {busy ? 'Restoring…' : 'Restore'}
                  </button>
                </div>
                <p className="auth-foot">
                  <button
                    type="button"
                    className="link row"
                    style={{ display: 'inline-flex', gap: 6 }}
                    onClick={() => {
                      clearErrors();
                      setView('setup');
                    }}
                  >
                    <ArrowLeft size={14} /> Back to fresh setup
                  </button>
                </p>
              </>
            )}
          </form>
        )}

        {!apiOffline && activeView === 'login' && (
          <form className="auth-card fx-auth" onSubmit={handleLogin} noValidate>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              {brandLogo ? (
                <img src={brandLogo} alt={publicWorkspace?.name || APP_NAME} style={{ maxHeight: 44, maxWidth: 180, objectFit: 'contain' }} />
              ) : (
                <img src="/favicon.svg" alt="" width={34} height={34} style={{ borderRadius: 8 }} />
              )}
            </div>
            <h1>Welcome back</h1>
            <p className="sub">Sign in to {publicWorkspace?.name || APP_NAME}</p>

            {error && (
              <div className="alert danger" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}

            {publicWorkspace?.demo && !googleTotp && !totpRequired && (
              <>
                <DemoAccountPicker scenario={publicWorkspace.demo.scenario} account={demoAccount} disabled={busy} onSelect={setDemoAccount} />
                {publicWorkspace.demo.scenario === 'insurance' && <p className="hint">For policies and reconciliation, choose Insurance broker.</p>}
                <button type="button" className="btn btn-primary btn-lg btn-block" disabled={busy} onClick={() => void enterDemo()}>
                  Try the {scenarios[publicWorkspace.demo.scenario].toLowerCase()} demo
                </button>
                <p className="hint">
                  No password needed. You can switch accounts during the demo. Use fictional data only. The demo resets after{' '}
                  {publicWorkspace.demo.resetMinutes} minutes.
                </p>
                <div className="or">Staff sign-in</div>
              </>
            )}
            <div className="field" hidden={googleTotp}>
              <label className="label" htmlFor="l-email">
                Email
              </label>
              <input
                id="l-email"
                type="email"
                className={`input input-lg ${fieldErrors.email ? 'is-error' : ''}`}
                value={email}
                onChange={e => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
              {fieldErrors.email && <span className="err">{fieldErrors.email}</span>}
            </div>

            <div className="field" hidden={googleTotp}>
              <div className="row">
                <label className="label" htmlFor="l-pw">
                  Password
                </label>
                <span className="sp" />
                <button
                  type="button"
                  className="link"
                  style={{ fontSize: 12.5 }}
                  onClick={() => {
                    clearErrors();
                    setView('forgot');
                  }}
                >
                  Forgot password?
                </button>
              </div>
              <div className="inwrap">
                <input
                  id="l-pw"
                  type={showPw ? 'text' : 'password'}
                  className={`input input-lg ${fieldErrors.password ? 'is-error' : ''}`}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  autoComplete="current-password"
                  style={{ paddingRight: 38 }}
                  required
                />
                <button
                  type="button"
                  className="ibtn ibtn-sm"
                  style={{ position: 'absolute', right: 5 }}
                  onClick={() => setShowPw(v => !v)}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                >
                  {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {fieldErrors.password && <span className="err">{fieldErrors.password}</span>}
            </div>

            {totpRequired && (
              <div className="field">
                <label className="label" htmlFor="l-totp">
                  <span className="row" style={{ gap: 6 }}>
                    <ShieldCheck size={14} /> Two-factor code
                  </span>
                </label>
                <input
                  id="l-totp"
                  inputMode="numeric"
                  maxLength={6}
                  className="input input-lg"
                  value={totpCode}
                  onChange={e => setTotpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  autoFocus
                />
              </div>
            )}

            {!googleTotp && (
              <label className="row" style={{ fontSize: 13, gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" className="check" checked={rememberMe} onChange={e => setRememberMe(e.target.checked)} />
                Remember me for 30 days
              </label>
            )}

            {!googleTotp && loginTurnstileOn && authCfg && (
              <TurnstileWidget
                siteKey={authCfg.turnstile.siteKey}
                action="staff_login"
                theme={theme}
                appearance={authCfg.turnstile.appearance}
                resetKey={turnstileResetKey}
                onToken={setTurnstileToken}
              />
            )}

            <button
              type="submit"
              className="btn btn-primary btn-lg btn-block"
              disabled={busy || (googleTotp ? totpCode.length !== 6 : loginTurnstileOn && !turnstileToken)}
            >
              {busy ? 'Signing in…' : googleTotp ? 'Verify code and sign in' : 'Sign in'}
            </button>

            {googleTotp && (
              <a className="link" href="/login">
                Back to sign in
              </a>
            )}
            {authCfg?.googleAuth.staffEnabled && (
              <>
                <div className="row" style={{ gap: 10, margin: '4px 0', color: 'var(--text-3)', fontSize: 12 }}>
                  <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                  <span>or</span>
                  <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                </div>
                <a
                  onClick={() => {
                    if (window.location.pathname === '/connect/mcp')
                      sessionStorage.setItem('mcp-return', JSON.stringify({ query: window.location.search, at: Date.now() }));
                  }}
                  href="/api/v1/auth/google/start?audience=staff&mode=login"
                  className="btn btn-secondary btn-lg btn-block"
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
                  {authCfg.googleAuth.staffSignupEnabled ? 'Continue with Google' : 'Sign in with Google'}
                </a>
              </>
            )}

            <p className="auth-foot" style={{ marginTop: 8 }}>
              Are you a client?{' '}
              <a href="/portal" className="link">
                Client Portal
              </a>
              {authCfg?.clientRegistration.enabled && (
                <>
                  {' '}
                  ·{' '}
                  <a href="/portal/register" className="link">
                    Register Profile
                  </a>
                </>
              )}
            </p>
          </form>
        )}

        {!apiOffline && activeView === 'forgot' && (
          <form className="auth-card fx-auth" onSubmit={handleForgot} noValidate>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <span className="ftype" style={{ ['--c' as string]: 'var(--accent)', width: 44, height: 44, borderRadius: 11 }}>
                <KeyRound size={20} />
              </span>
            </div>
            <h1>Reset your password</h1>
            <p className="sub">Enter your account email and we&apos;ll issue a reset link.</p>
            {error && (
              <div className="alert danger" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor="f-email">
                Email
              </label>
              <input id="f-email" type="email" className="input input-lg" value={email} onChange={e => setEmail(e.target.value)} required />
            </div>
            {forgotTurnstileOn && authCfg && (
              <TurnstileWidget
                siteKey={authCfg.turnstile.siteKey}
                action="forgot_password"
                theme={theme}
                appearance={authCfg.turnstile.appearance}
                resetKey={turnstileResetKey}
                onToken={setTurnstileToken}
              />
            )}
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || (forgotTurnstileOn && !turnstileToken)}>
              {busy ? 'Sending…' : 'Send reset link'}
            </button>
            <p className="auth-foot">
              <button
                type="button"
                className="link row"
                style={{ display: 'inline-flex', gap: 6 }}
                onClick={() => {
                  clearErrors();
                  setView('login');
                }}
              >
                <ArrowLeft size={14} /> Back to sign in
              </button>
            </p>
          </form>
        )}

        {!apiOffline && activeView === 'forgot-sent' && (
          <div className="auth-card fx-auth">
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <span className="ftype" style={{ ['--c' as string]: 'var(--green)', width: 44, height: 44, borderRadius: 11 }}>
                <MailCheck size={20} />
              </span>
            </div>
            <h1>Check your email</h1>
            <p className="sub">
              If an account exists for <strong style={{ color: 'var(--text)' }}>{email}</strong>, a reset link is valid for 30 minutes.
            </p>
            {resetToken && (
              <button type="button" className="btn btn-primary btn-lg btn-block" onClick={() => setView('reset')}>
                Continue with dev reset token
              </button>
            )}
            <p className="auth-foot">
              <button type="button" className="link row" style={{ display: 'inline-flex', gap: 6 }} onClick={() => setView('login')}>
                <ArrowLeft size={14} /> Back to sign in
              </button>
            </p>
          </div>
        )}

        {!apiOffline && activeView === 'reset' && (
          <form className="auth-card fx-auth" onSubmit={handleReset} noValidate>
            <h1>Choose a new password</h1>
            <p className="sub">All active sessions will be signed out after resetting.</p>
            {error && (
              <div className="alert danger" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}
            {!linkToken && (
              <div className="field">
                <label className="label" htmlFor="r-token">
                  Reset token
                </label>
                <input id="r-token" className="input input-lg" value={resetToken} onChange={e => setResetToken(e.target.value)} required />
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor="r-pw">
                New password
              </label>
              <input
                id="r-pw"
                type="password"
                className="input input-lg"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
              <StrengthMeter password={newPassword} />
            </div>
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? 'Updating…' : 'Set password'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setResetToken('');
                setNewPassword('');
                window.history.replaceState(null, '', '/login');
                setView('forgot');
                clearErrors();
              }}
            >
              Request a fresh link
            </button>
          </form>
        )}

        {!apiOffline && activeView === 'reset-done' && (
          <div className="auth-card fx-auth">
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <span className="ftype" style={{ ['--c' as string]: 'var(--green)', width: 44, height: 44, borderRadius: 11 }}>
                <CheckCircle2 size={20} />
              </span>
            </div>
            <h1>Password updated</h1>
            <p className="sub">You can now sign in with your new password.</p>
            <button
              type="button"
              className="btn btn-primary btn-lg btn-block"
              onClick={() => {
                if (linkToken) {
                  window.location.replace('/login');
                  return;
                }
                setPassword('');
                setView('login');
              }}
            >
              Sign in
            </button>
          </div>
        )}
      </div>

      <div className="auth-foot" style={{ padding: 18, fontSize: 12 }}>
        <span className="faint">
          © {new Date().getFullYear()} {APP_NAME}
        </span>
      </div>
    </div>
  );
}
