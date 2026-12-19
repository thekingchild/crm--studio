import { useLocale } from './Localization.js';
import React, { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Loader2, Printer, X } from 'lucide-react';

export interface DocumentPreviewModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  /** URL that returns HTML (GET) */
  htmlUrl?: string;
  /** Optional POST payload to send to htmlUrl (for live unsaved template preview) */
  postBody?: Record<string, unknown>;
  /** Optional direct PDF download URL */
  pdfUrl?: string;
  pdfFilename?: string;
  onClose: () => void;
}

export function DocumentPreviewModal({ open, title, subtitle, htmlUrl, postBody, pdfUrl, pdfFilename = 'document.pdf', onClose }: DocumentPreviewModalProps) {
  const { t } = useLocale();
  const [html, setHtml] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const bodyKey = postBody ? JSON.stringify(postBody) : '';

  useEffect(() => {
    if (!open || !htmlUrl) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPdfNotice(null);

    const run = async () => {
      try {
        const res = await fetch(htmlUrl, {
          method: postBody ? 'POST' : 'GET',
          credentials: 'include',
          headers: postBody ? { 'content-type': 'application/json' } : undefined,
          body: postBody ? bodyKey : undefined,
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          let msg = t('Preview failed (HTTP {status})', { status: res.status });
          try {
            const parsed = JSON.parse(text) as { error?: string };
            if (parsed.error) msg = parsed.error;
          } catch {
            // ignore
          }
          throw new Error(msg);
        }
        const docHtml = await res.text();
        if (!cancelled) setHtml(docHtml);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : t('Unable to load preview'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [open, htmlUrl, bodyKey, t]);

  if (!open) return null;

  const handlePrint = () => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
  };

  const handleOpenNewTab = () => {
    if (!html) {
      if (htmlUrl) window.open(htmlUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const handleDownloadPdf = async () => {
    if (!pdfUrl) return;
    setDownloadingPdf(true);
    setPdfNotice(null);
    try {
      const res = await fetch(pdfUrl, { credentials: 'include' });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        if (payload.code === 'PDF_ENGINE_UNAVAILABLE' || res.status === 503) {
          setPdfNotice(t('PDF renderer (Gotenberg) is currently unavailable — use "Print / Save as PDF" right here for an identical PDF.'));
          return;
        }
        throw new Error(payload.error || t('PDF download failed (HTTP {status})', { status: res.status }));
      }
      if (res.headers.get('content-type')?.startsWith('text/html')) {
        handlePrint();
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pdfFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (err) {
      setPdfNotice(err instanceof Error ? err.message : t('PDF download failed. You can still use Print → Save as PDF.'));
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose} style={{ zIndex: 9000 }}>
      <div
        className="modal"
        onClick={e => e.stopPropagation()}
        style={{
          width: 'min(960px, 95vw)',
          height: 'min(88vh, 900px)',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface)',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{title}</div>
            {subtitle && <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{subtitle}</div>}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={handlePrint} disabled={!html || loading}>
              <Printer size={13} /> {t('Print / Save PDF')}
            </button>
            <button type="button" className="btn btn-sm" onClick={handleOpenNewTab} disabled={!html && !htmlUrl}>
              <ExternalLink size={13} /> {t('New Tab')}
            </button>
            {pdfUrl && (
              <button type="button" className="btn btn-sm btn-primary" onClick={handleDownloadPdf} disabled={downloadingPdf}>
                {downloadingPdf ? <Loader2 size={13} className="spin" /> : <Download size={13} />} {t('Download PDF')}
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} title={t('Close')}>
              <X size={15} />
            </button>
          </div>
        </div>

        {pdfNotice && (
          <div
            style={{
              padding: '8px 16px',
              background: 'rgba(245, 158, 11, 0.12)',
              borderBottom: '1px solid rgba(245, 158, 11, 0.35)',
              color: 'var(--amber, #b45309)',
              fontSize: 12.5,
            }}
          >
            {pdfNotice}
          </div>
        )}

        <div style={{ flex: 1, position: 'relative', background: '#e5e7eb', overflow: 'hidden' }}>
          {loading ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: '#374151', fontSize: 13 }}>
              <Loader2 size={16} /> {t('Rendering preview…')}
            </div>
          ) : error ? (
            <div style={{ padding: 28, textAlign: 'center', color: 'var(--red)' }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('Preview could not be loaded')}</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{error}</div>
            </div>
          ) : (
            <iframe
              ref={iframeRef}
              title={title}
              srcDoc={html}
              sandbox="allow-same-origin allow-modals"
              style={{ width: '100%', height: '100%', border: 'none', background: '#ffffff' }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
