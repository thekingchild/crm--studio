import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Code2, Globe, LayoutDashboard, RotateCcw, ShieldAlert, Users } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_WORKSPACE_CUSTOM_CODE, type WorkspaceCustomCodeDto } from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

type ScopeTab = 'workspace' | 'portal' | 'public';

export function CustomCodeSettingsSection() {
  const { can } = useAuth();
  const canManage = can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [scopeTab, setScopeTab] = useState<ScopeTab>('workspace');
  const [form, setForm] = useState<WorkspaceCustomCodeDto>(DEFAULT_WORKSPACE_CUSTOM_CODE);

  const query = useQuery({
    queryKey: ['settings', 'custom-code'],
    queryFn: () => apiFetch<{ customCode: WorkspaceCustomCodeDto }>('/api/v1/settings/custom-code'),
    enabled: canManage,
  });

  useEffect(() => {
    if (query.data?.customCode) setForm(query.data.customCode);
  }, [query.data?.customCode.updatedAt]);

  const saveMut = useMutation({
    mutationFn: (payload: Partial<WorkspaceCustomCodeDto>) =>
      apiFetch<{ customCode: WorkspaceCustomCodeDto }>('/api/v1/settings/custom-code', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: res => {
      setForm(res.customCode);
      void qc.invalidateQueries({ queryKey: ['settings', 'custom-code'] });
      toast('Custom CSS & JS saved — reload page to re-execute updated scripts');
    },
    onError: (err: Error) => toast(err.message),
  });

  function handleSave(e: FormEvent) {
    e.preventDefault();
    saveMut.mutate({
      enabled: form.enabled,
      workspaceCss: form.workspaceCss,
      workspaceJs: form.workspaceJs,
      workspaceJsEnabled: form.workspaceJsEnabled,
      portalCss: form.portalCss,
      portalJs: form.portalJs,
      portalJsEnabled: form.portalJsEnabled,
      publicCss: form.publicCss,
      publicJs: form.publicJs,
      publicJsEnabled: form.publicJsEnabled,
    });
  }

  const cssKey = scopeTab === 'workspace' ? 'workspaceCss' : scopeTab === 'portal' ? 'portalCss' : 'publicCss';
  const jsKey = scopeTab === 'workspace' ? 'workspaceJs' : scopeTab === 'portal' ? 'portalJs' : 'publicJs';
  const jsEnabledKey = scopeTab === 'workspace' ? 'workspaceJsEnabled' : scopeTab === 'portal' ? 'portalJsEnabled' : 'publicJsEnabled';

  const scopeMeta: Record<ScopeTab, { title: string; subtitle: string; cssPlaceholder: string; jsPlaceholder: string }> = {
    workspace: {
      title: 'Workspace Staff App',
      subtitle: 'Applies to internal CRM, Projects, Billing, Helpdesk, and Dashboard pages.',
      cssPlaceholder: '/* Example: customize sidebar or card radius */\n.sidebar { --sidebar-w: 248px; }',
      jsPlaceholder: '// Example: initialize internal analytics or support widget\nconsole.info("Workspace custom script loaded");',
    },
    portal: {
      title: 'Client Portal (/portal)',
      subtitle: 'Applies to the authenticated Client Portal experience for external customer contacts.',
      cssPlaceholder: '/* Example: white-label client portal header */\n.portal-header { border-bottom-width: 2px; }',
      jsPlaceholder: '// Example: live chat widget for Client Portal users\n',
    },
    public: {
      title: 'Public Document & KB Pages (/p/*, /kb/*)',
      subtitle: 'Applies to public Invoice, Estimate, Proposal, Contract, Receipt, and Knowledge Base pages.',
      cssPlaceholder: '/* Example: style public invoice header or print typography */\n.pub-sheet { border-radius: 16px; }',
      jsPlaceholder: '// Example: conversion tracking pixel on public proposal pages\n',
    },
  };

  const activeMeta = scopeMeta[scopeTab];

  return (
    <div className="col" style={{ gap: 14 }}>
      <div>
        <h1>Custom CSS &amp; JavaScript</h1>
        <p className="lead" style={{ marginBottom: 6 }}>
          Inject custom stylesheets and optional scripts independently across the internal Workspace, Client Portal, and Public Document pages.
        </p>
      </div>

      <div
        className="panel"
        style={{
          padding: 12,
          borderColor: 'color-mix(in oklab, var(--amber) 45%, var(--border))',
          background: 'color-mix(in oklab, var(--amber) 8%, var(--surface))',
        }}
      >
        <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <ShieldAlert size={18} style={{ color: 'var(--amber)', flexShrink: 0, marginTop: 2 }} />
          <div className="col" style={{ gap: 2, fontSize: 12.5 }}>
            <strong>Security &amp; Administration Notice</strong>
            <span className="muted">
              Custom JavaScript executes directly in users&apos; browsers. Only paste trusted, audited snippets (such as analytics or live chat
              widgets). JavaScript execution is disabled per scope by default until explicitly enabled below.
            </span>
          </div>
        </div>
      </div>

      <form onSubmit={handleSave} className="col" style={{ gap: 14 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div className="row" style={{ gap: 10 }}>
            <Code2 size={16} />
            <div className="col grow">
              <strong>Master Custom Code Switch</strong>
              <span className="faint" style={{ fontSize: 12 }}>
                Toggle off at any time to instantly disable all custom CSS &amp; JS across every scope.
              </span>
            </div>
            <label className="row" style={{ gap: 8, fontWeight: 600, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={form.enabled}
                disabled={!canManage}
                onChange={e => setForm(p => ({ ...p, enabled: e.target.checked }))}
              />
              {form.enabled ? 'Enabled' : 'Disabled'}
            </label>
          </div>
        </div>

        <div className="tabs">
          <button type="button" className={`tab ${scopeTab === 'workspace' ? 'on' : ''}`} onClick={() => setScopeTab('workspace')}>
            <LayoutDashboard size={14} /> Workspace App
          </button>
          <button type="button" className={`tab ${scopeTab === 'portal' ? 'on' : ''}`} onClick={() => setScopeTab('portal')}>
            <Users size={14} /> Client Portal
          </button>
          <button type="button" className={`tab ${scopeTab === 'public' ? 'on' : ''}`} onClick={() => setScopeTab('public')}>
            <Globe size={14} /> Public Pages (/p/*, /kb/*)
          </button>
        </div>

        <div className="panel" style={{ padding: 16 }}>
          <div className="col" style={{ gap: 14 }}>
            <div>
              <strong style={{ fontSize: 14 }}>{activeMeta.title}</strong>
              <div className="faint" style={{ fontSize: 12 }}>{activeMeta.subtitle}</div>
            </div>

            <div className="field">
              <div className="row">
                <label className="label">Custom CSS ({form[cssKey].length.toLocaleString()} / 50,000 chars)</label>
                <span className="sp" />
                {canManage && form[cssKey] && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setForm(p => ({ ...p, [cssKey]: '' }))}
                  >
                    <RotateCcw size={12} /> Clear CSS
                  </button>
                )}
              </div>
              <textarea
                className="input"
                rows={8}
                spellCheck={false}
                disabled={!canManage}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, lineHeight: 1.5 }}
                placeholder={activeMeta.cssPlaceholder}
                value={form[cssKey]}
                onChange={e => setForm(p => ({ ...p, [cssKey]: e.target.value }))}
              />
            </div>

            <div className="field">
              <div className="row" style={{ gap: 10, marginBottom: 4 }}>
                <label className="label" style={{ marginBottom: 0 }}>
                  Custom JavaScript ({form[jsKey].length.toLocaleString()} / 50,000 chars)
                </label>
                <span className="sp" />
                <label className="row" style={{ gap: 6, fontSize: 12.5, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={form[jsEnabledKey]}
                    disabled={!canManage}
                    onChange={e => setForm(p => ({ ...p, [jsEnabledKey]: e.target.checked }))}
                  />
                  Execute JS in this scope
                </label>
              </div>
              {form[jsEnabledKey] && (
                <div className="row" style={{ gap: 6, fontSize: 11.5, color: 'var(--amber)', marginBottom: 4 }}>
                  <AlertTriangle size={13} /> Active: script below will execute for every visitor on {activeMeta.title}.
                </div>
              )}
              <textarea
                className="input"
                rows={7}
                spellCheck={false}
                disabled={!canManage}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, lineHeight: 1.5 }}
                placeholder={activeMeta.jsPlaceholder}
                value={form[jsKey]}
                onChange={e => setForm(p => ({ ...p, [jsKey]: e.target.value }))}
              />
            </div>

            {canManage && (
              <div className="row">
                <span className="faint" style={{ fontSize: 11.5 }}>
                  Changes take effect immediately for CSS and on next navigation/reload for JS.
                </span>
                <span className="sp" />
                <button type="submit" className="btn btn-primary btn-sm" disabled={saveMut.isPending}>
                  <Check size={14} /> {saveMut.isPending ? 'Saving…' : 'Save Custom Code'}
                </button>
              </div>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
