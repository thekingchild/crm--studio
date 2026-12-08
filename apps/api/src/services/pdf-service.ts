import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getPaperDimensions,
  renderBillingDocumentHtml,
  renderHtmlToPdf,
  renderPaymentReceiptHtml,
  type PdfPaymentReceiptRenderInput,
} from '@crm-studio/pdf-templates';
import type { PaperSize, PdfTemplateKey } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import type { DocumentRenderEnvelope } from './billing-store.js';

export interface ReceiptRenderEnvelope {
  workspaceId: string;
  paymentId: string;
  receiptNumber: string;
  versionKey: string;
  templateKey: PdfTemplateKey;
  paperSize: PaperSize;
  renderInput: PdfPaymentReceiptRenderInput;
}

export type PdfRendererFn = (opts: { html: string; paperWidth: string; paperHeight: string }) => Promise<Uint8Array>;

export class PdfService {
  private readonly cacheDir: string;
  private readonly renderer: PdfRendererFn;

  constructor(env: Env, customRenderer?: PdfRendererFn) {
    this.cacheDir = path.resolve(env.STORAGE_LOCAL_DIR, 'pdfs');
    this.renderer =
      customRenderer ??
      (async ({ html, paperWidth, paperHeight }) =>
        renderHtmlToPdf({
          gotenbergUrl: env.GOTENBERG_URL,
          html,
          paperWidth,
          paperHeight,
          marginTop: '0.35',
          marginBottom: '0.35',
          marginLeft: '0.35',
          marginRight: '0.35',
        }));
  }

  getCacheKey(envelope: DocumentRenderEnvelope): string {
    const safeId = envelope.documentId.replace(/[^a-zA-Z0-9-]/g, '');
    return `${envelope.documentType}_${safeId}_v${envelope.pdfVersion}_${envelope.templateKey}_${envelope.paperSize}.pdf`;
  }

  renderHtml(envelope: DocumentRenderEnvelope): string {
    return renderBillingDocumentHtml(envelope.renderInput);
  }

  async renderPdf(envelope: DocumentRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const cacheKey = this.getCacheKey(envelope);
    const cachePath = path.join(this.cacheDir, cacheKey);
    const filename = `${envelope.documentNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;

    try {
      const existing = await fs.readFile(cachePath);
      return { bytes: new Uint8Array(existing), cacheHit: true, filename, cacheKey };
    } catch {
      // Cache miss — render fresh PDF via Gotenberg
    }

    const html = this.renderHtml(envelope);
    const dims = getPaperDimensions(envelope.paperSize);
    const bytes = await this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });

    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
      await fs.writeFile(cachePath, bytes);
    } catch (err) {
      console.warn('[crm-studio/pdf] Unable to write PDF cache file:', err instanceof Error ? err.message : String(err));
    }

    return { bytes, cacheHit: false, filename, cacheKey };
  }

  renderReceiptHtml(envelope: ReceiptRenderEnvelope): string {
    return renderPaymentReceiptHtml(envelope.renderInput);
  }

  async renderReceiptPdf(envelope: ReceiptRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.paymentId.replace(/[^a-zA-Z0-9-]/g, '');
    const safeVer = envelope.versionKey.replace(/[^a-zA-Z0-9_-]/g, '');
    const cacheKey = `receipt_${safeId}_${safeVer}_${envelope.templateKey}_${envelope.paperSize}.pdf`;
    const cachePath = path.join(this.cacheDir, cacheKey);
    const filename = `${envelope.receiptNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;

    try {
      const existing = await fs.readFile(cachePath);
      return { bytes: new Uint8Array(existing), cacheHit: true, filename, cacheKey };
    } catch {
      // Cache miss
    }

    const html = this.renderReceiptHtml(envelope);
    const dims = getPaperDimensions(envelope.paperSize);
    const bytes = await this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });

    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
      await fs.writeFile(cachePath, bytes);
    } catch (err) {
      console.warn('[crm-studio/pdf] Unable to write receipt PDF cache file:', err instanceof Error ? err.message : String(err));
    }

    return { bytes, cacheHit: false, filename, cacheKey };
  }
}
