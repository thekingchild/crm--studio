import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, MailCheck, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { APP_NAME, CURRENCY_META, evaluatePasswordStrength, type AuthSessionPayload } from '@crm-studio/shared';
import { ApiClientError, apiFetch } from '../../lib/api.js';
import { useAuth } from './AuthContext.js';

type AuthView = 'login' | 'setup' | 'forgot' | 'forgot-sent' | 'reset' | 'reset-done';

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
  const [view, setView] = useState<AuthView>(needsSetup ? 'setup' : 'login');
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

  // Setup state
  const [workspaceName, setWorkspaceName] = useState('CRM Studio');
  const [defaultCurrency, setDefaultCurrency] = useState('NGN');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');

  // Reset state
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const activeView: AuthView = needsSetup && view === 'login' ? 'setup' : view;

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

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    clearErrors();
    setBusy(true);
    try {
      const session = await apiFetch<AuthSessionPayload>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          rememberMe,
          ...(totpRequired && totpCode ? { totpCode } : {}),
        }),
      });
      setSession(session);
    } catch (err) {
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
        body: JSON.stringify({ email }),
      });
      if (res.devResetToken) setResetToken(res.devResetToken);
      setView('forgot-sent');
    } catch (err) {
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

  return (
    <div className="auth">
      <div className="auth-top">
        <span className="brand">
          <img src="/favicon.svg" alt="" width={22} height={22} style={{ borderRadius: 5 }} />
          <span>{publicWorkspace?.name || APP_NAME}</span>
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
          </form>
        )}

        {!apiOffline && activeView === 'login' && (
          <form className="auth-card fx-auth" onSubmit={handleLogin} noValidate>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <img src="/favicon.svg" alt="" width={34} height={34} style={{ borderRadius: 8 }} />
            </div>
            <h1>Welcome back</h1>
            <p className="sub">Sign in to {publicWorkspace?.name || APP_NAME}</p>

            {error && (
              <div className="alert danger" role="alert">
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
            )}

            <div className="field">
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

            <div className="field">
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

            <label className="row" style={{ fontSize: 13, gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" className="check" checked={rememberMe} onChange={e => setRememberMe(e.target.checked)} />
              Remember me for 30 days
            </label>

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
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
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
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
            <div className="field">
              <label className="label" htmlFor="r-token">
                Reset token
              </label>
              <input id="r-token" className="input input-lg" value={resetToken} onChange={e => setResetToken(e.target.value)} required />
            </div>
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
              {busy ? 'Updating…' : 'Reset password'}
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
