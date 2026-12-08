import {
  getPaperDimensions,
  renderBillingDocumentHtml,
  renderContractCertificateHtml,
  renderContractHtml,
  renderHtmlToPdf,
  renderPaymentReceiptHtml,
  renderProposalHtml,
  renderReportHtml,
  type PdfContractRenderInput,
  type PdfPaymentReceiptRenderInput,
  type PdfProposalRenderInput,
  type PdfReportRenderInput,
} from '@crm-studio/pdf-templates';
import type { PaperSize, PdfTemplateKey } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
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

  private async renderWithCache(
    cacheKey: string,
    filename: string,
    paperSize: PaperSize,
    renderHtmlFn: () => string,
  ): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const existing = await this.storage.getObject(`pdfs/${cacheKey}`);
    if (existing) {
      return { bytes: existing, cacheHit: true, filename, cacheKey };
    }

    const html = renderHtmlFn();
    const dims = getPaperDimensions(paperSize);
    const bytes = await this.renderer({ html, paperWidth: dims.paperWidth, paperHeight: dims.paperHeight });

    await this.storage.putObject(`pdfs/${cacheKey}`, bytes, 'application/pdf').catch(err => {
      console.warn('[crm-studio/pdf] Unable to write PDF cache object:', err instanceof Error ? err.message : String(err));
    });

    return { bytes, cacheHit: false, filename, cacheKey };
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
    const filename = `${envelope.documentNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, () => this.renderHtml(envelope));
  }

  renderReceiptHtml(envelope: ReceiptRenderEnvelope): string {
    return renderPaymentReceiptHtml(envelope.renderInput);
  }

  async renderReceiptPdf(envelope: ReceiptRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.paymentId.replace(/[^a-zA-Z0-9-]/g, '');
    const safeVer = envelope.versionKey.replace(/[^a-zA-Z0-9_-]/g, '');
    const cacheKey = `receipt_${safeId}_${safeVer}_${envelope.templateKey}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.receiptNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, () => this.renderReceiptHtml(envelope));
  }

  renderProposalHtml(envelope: ProposalRenderEnvelope): string {
    return renderProposalHtml(envelope.renderInput);
  }

  async renderProposalPdf(envelope: ProposalRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.proposalId.replace(/[^a-zA-Z0-9-]/g, '');
    const cacheKey = `proposal_${safeId}_v${envelope.pdfVersion}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.proposalNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, () => this.renderProposalHtml(envelope));
  }

  renderContractHtml(envelope: ContractRenderEnvelope): string {
    return renderContractHtml(envelope.renderInput);
  }

  async renderContractPdf(envelope: ContractRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.contractId.replace(/[^a-zA-Z0-9-]/g, '');
    const cacheKey = `contract_${safeId}_v${envelope.pdfVersion}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.contractNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, () => this.renderContractHtml(envelope));
  }

  renderContractCertificateHtml(envelope: ContractRenderEnvelope): string {
    return renderContractCertificateHtml(envelope.renderInput);
  }

  async renderContractCertificatePdf(envelope: ContractRenderEnvelope): Promise<{ bytes: Uint8Array; cacheHit: boolean; filename: string; cacheKey: string }> {
    const safeId = envelope.contractId.replace(/[^a-zA-Z0-9-]/g, '');
    const cacheKey = `contract_cert_${safeId}_v${envelope.pdfVersion}_${envelope.paperSize}.pdf`;
    const filename = `${envelope.contractNumber.replace(/[^a-zA-Z0-9._-]/g, '_')}_Certificate.pdf`;
    return this.renderWithCache(cacheKey, filename, envelope.paperSize, () => this.renderContractCertificateHtml(envelope));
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
}
