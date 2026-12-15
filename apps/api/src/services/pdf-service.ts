import { createHash } from 'node:crypto';
import {
  getPaperDimensions,
  isSafePdfImageSrc,
  renderBillingDocumentHtml,
  renderContractCertificateHtml,
  renderContractHtml,
  renderCustomerStatementHtml,
  renderHtmlToPdf,
  renderPaymentReceiptHtml,
  renderProposalHtml,
  renderReportHtml,
  type PdfContractRenderInput,
  type PdfCustomerStatementRenderInput,
  type PdfPaymentReceiptRenderInput,
  type PdfProposalRenderInput,
  type PdfReportRenderInput,
} from '@crm-studio/pdf-templates';
import type { PaperSize, PdfTemplateKey } from '@crm-studio/shared';
import { fileTypeFromBuffer } from 'file-type';
import type { Env } from '../config/env.js';
import { requestPublicUrl } from '../lib/ssrf.js';
import type { DocumentRenderEnvelope } from './billing-store.js';
import { createStorageService, type StorageService } from './storage-service.js';

export interface ReceiptRenderEnvelope {
  workspaceId: string;
  paymentId: string;
  receiptNumber: string;
  versionKey: string;
  templateKey: PdfTemplateKey;
  paperSize: PaperSize;
  renderInput: PdfPaymentReceiptRenderInput;
}

export interface ProposalRenderEnvelope {
  workspaceId: string;
  proposalId: string;
  proposalNumber: string;
  pdfVersion: number;
  paperSize: PaperSize;
  renderInput: PdfProposalRenderInput;
}

export interface ContractRenderEnvelope {
  workspaceId: string;
  contractId: string;
  contractNumber: string;
  pdfVersion: number;
  paperSize: PaperSize;
  renderInput: PdfContractRenderInput;
}

export type PdfRendererFn = (opts: { html: string; paperWidth: string; paperHeight: string }) => Promise<Uint8Array>;

export class PdfService {
  private readonly storage: StorageService;
  private readonly renderer: PdfRendererFn;

  constructor(env: Env, customRenderer?: PdfRendererFn, storage?: StorageService) {
    this.storage = storage ?? createStorageService(env);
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

  private async resolveLogoForPdf(logoUrl: string | null | undefined): Promise<string | null | undefined> {
    if (!logoUrl) return logoUrl;
    const match = logoUrl.match(/\/api\/v1\/public\/logos\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9._-]+)$/);
    if (!match?.[1] || !match?.[2]) return this.embedPdfImage(logoUrl);
    try {
      const bytes = await this.storage.getObject(`logos/${match[1]}/${match[2]}`);
      if (!bytes) return null;
      const ext = match[2].split('.').pop()?.toLowerCase() ?? 'png';
      const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
    } catch {
      return null;
    }
  }

  private async embedPdfImage(url: string) {
    if (!isSafePdfImageSrc(url)) return '';
    if (url.startsWith('data:')) return url;
    try {
      const image = await requestPublicUrl(url, { requireHttps: true, maxBytes: 2_000_000 });
      if (image.status !== 200) return '';
      const detected = await fileTypeFromBuffer(image.bytes);
      if (!detected || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(detected.mime)) return '';
      return `data:${detected.mime};base64,${image.bytes.toString('base64')}`;
    } catch {
      return '';
    }
  }

  private async renderWithCache(
    cacheKey: string,
    filename: string,
    paperSize: PaperSize,
    renderHtmlFn: () => string | Promise<string>,
  ): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    cacheKey = 'v19_' + cacheKey;
    const existing = await this.storage.getObject(`pdfs/${cacheKey}`);
    if (existing) {
      return { bytes: existing, cacheHit: true, filename, cacheKey };
    }

    const html = await renderHtmlFn();
    const dims = getPaperDimensions(paperSize);
    const bytes = await this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });

    await this.storage.putObject(`pdfs/${cacheKey}`, bytes, 'application/pdf').catch(err => {
      console.warn('[crm-studio/pdf] Unable to write PDF cache object:', err instanceof Error ? err.message : String(err));
    });

    return { bytes, cacheHit: false, filename, cacheKey };
  }

  getCacheKey(envelope: DocumentRenderEnvelope): string {
    const safeId = envelope.documentId.replace(/[^a-zA-Z0-9-]/g, '');
    const accounts = envelope.renderInput.offlinePaymentAccounts;
    const bankVersion = accounts?.length ? '_' + createHash('sha256').update(JSON.stringify(accounts)).digest('hex').slice(0, 24) : '';
    return `${envelope.documentType}_${safeId}_v${envelope.pdfVersion}_${envelope.templateKey}_${envelope.paperSize}${bankVersion}.pdf`;
  }

  renderHtml(envelope: DocumentRenderEnvelope): string {
    return renderBillingDocumentHtml(envelope.renderInput);
  }

  async renderPdf(envelope: DocumentRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const cacheKey = this.getCacheKey(envelope);
    const filename = `${envelope.documentNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, async () => {
      const resolvedLogo = await this.resolveLogoForPdf(envelope.renderInput.workspace.logoUrl);
      return renderBillingDocumentHtml({
        ...envelope.renderInput,
        workspace: { ...envelope.renderInput.workspace, logoUrl: resolvedLogo },
      });
    });
  }

  renderReceiptHtml(envelope: ReceiptRenderEnvelope): string {
    return renderPaymentReceiptHtml(envelope.renderInput);
  }

  async renderReceiptPdf(envelope: ReceiptRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.paymentId.replace(/[^a-zA-Z0-9-]/g, '');
    const safeVer = envelope.versionKey.replace(/[^a-zA-Z0-9_-]/g, '');
    const cacheKey = `receipt_${safeId}_${safeVer}_${envelope.templateKey}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.receiptNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, async () => {
      const resolvedLogo = await this.resolveLogoForPdf(envelope.renderInput.workspace.logoUrl);
      return renderPaymentReceiptHtml({
        ...envelope.renderInput,
        workspace: { ...envelope.renderInput.workspace, logoUrl: resolvedLogo },
      });
    });
  }

  renderProposalHtml(envelope: ProposalRenderEnvelope): string {
    return renderProposalHtml(envelope.renderInput);
  }

  async renderProposalPdf(envelope: ProposalRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.proposalId.replace(/[^a-zA-Z0-9-]/g, '');
    const cacheKey = `proposal_${safeId}_v${envelope.pdfVersion}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.proposalNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, async () => {
      const source = envelope.renderInput;
      const images = new Map<string, Promise<string>>();
      const embed = (url: string) => {
        const previous = images.get(url);
        if (previous) return previous;
        if (images.size >= 8) return Promise.resolve('');
        const pending = this.embedPdfImage(url);
        images.set(url, pending);
        return pending;
      };
      const [resolvedLogo, blocks] = await Promise.all([
        this.resolveLogoForPdf(source.workspace.logoUrl),
        Promise.all(
          source.blocks.map(async block => {
            if (block.type === 'image_gallery') {
              const gallery = await Promise.all(block.images.map(async image => ({ ...image, url: await embed(image.url) })));
              return { ...block, images: gallery.filter(image => image.url) };
            }
            if (block.type === 'cover' && block.coverImageUrl) {
              return { ...block, coverImageUrl: await embed(block.coverImageUrl) };
            }
            return block;
          }),
        ),
      ]);
      return renderProposalHtml({
        ...source,
        blocks,
        workspace: { ...source.workspace, logoUrl: resolvedLogo },
      });
    });
  }

  renderContractHtml(envelope: ContractRenderEnvelope): string {
    return renderContractHtml(envelope.renderInput);
  }

  async renderContractPdf(envelope: ContractRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.contractId.replace(/[^a-zA-Z0-9-]/g, '');
    const cacheKey = `contract_${safeId}_v${envelope.pdfVersion}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.contractNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, async () => {
      const resolvedLogo = await this.resolveLogoForPdf(envelope.renderInput.workspace.logoUrl);
      return renderContractHtml({
        ...envelope.renderInput,
        workspace: { ...envelope.renderInput.workspace, logoUrl: resolvedLogo },
      });
    });
  }

  renderContractCertificateHtml(envelope: ContractRenderEnvelope): string {
    return renderContractCertificateHtml(envelope.renderInput);
  }

  async renderContractCertificatePdf(envelope: ContractRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.contractId.replace(/[^a-zA-Z0-9-]/g, '');
    const cacheKey = `contract_cert_${safeId}_v${envelope.pdfVersion}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.contractNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}_Certificate.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, async () => {
      const resolvedLogo = await this.resolveLogoForPdf(envelope.renderInput.workspace.logoUrl);
      return renderContractCertificateHtml({
        ...envelope.renderInput,
        workspace: { ...envelope.renderInput.workspace, logoUrl: resolvedLogo },
      });
    });
  }

  async renderSampleHtmlToPdf(html: string, paperSize: 'A4' | 'Letter' = 'A4'): Promise<Uint8Array> {
    const dims = getPaperDimensions(paperSize);
    return this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });
  }

  renderReportHtml(input: PdfReportRenderInput): string {
    return renderReportHtml(input);
  }

  async renderReportPdf(input: PdfReportRenderInput, filenameBase: string): Promise<{ bytes: Uint8Array; filename: string }> {
    const html = this.renderReportHtml(input);
    const dims = getPaperDimensions('A4');
    const bytes = await this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });
    const safeName = filenameBase.replace(/[^a-zA-Z0-9._-]/g, '_');
    return { bytes, filename: `${safeName}.pdf` };
  }

  renderCustomerStatementHtml(input: PdfCustomerStatementRenderInput): string {
    return renderCustomerStatementHtml(input);
  }

  async renderCustomerStatementPdf(input: PdfCustomerStatementRenderInput, filenameBase: string): Promise<{ bytes: Uint8Array; filename: string }> {
    const resolvedLogo = await this.resolveLogoForPdf(input.workspace.logoUrl);
    const html = this.renderCustomerStatementHtml({
      ...input,
      workspace: { ...input.workspace, logoUrl: resolvedLogo },
    });
    const dims = getPaperDimensions(input.paperSize ?? 'A4');
    const bytes = await this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });
    const safeName = filenameBase.replace(/[^a-zA-Z0-9._-]/g, '_');
    return { bytes, filename: `${safeName}.pdf` };
  }
}
