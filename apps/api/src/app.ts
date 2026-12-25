import { mediaRoutes } from './routes/media.js';
import { MediaLibrary } from './services/media.js';
import { DrizzleMediaStore, MemoryMediaStore } from './services/media-store.js';
import { activityRoutes, MemoryActivityStore, DrizzleActivityStore } from './services/document-activity.js';
import { documentPostingGuard } from './services/document-posting.js';
import { DrizzleGrantStore, MemoryGrantStore, resolveGrant } from './services/mcp-grants.js';
import { connectionRoutes } from './routes/connections.js';
import { reminderRoutes } from './routes/reminders.js';
import { Reminders, DrizzleReminderStore, MemoryReminderStore } from './services/reminders.js';
import { demoMiddleware } from './middleware/demo.js';
import { renderHtmlToPdf } from '@crm-studio/pdf-templates';
import { ClientStatementService } from './services/brokerage-statements.js';
import { InsuranceDelivery } from './services/brokerage-delivery.js';
import { BrokerageReports } from './services/brokerage-reports.js';
import { brokerageRoutes } from './routes/brokerage.js';
import { CorrectionService } from './services/brokerage-corrections.js';
import { TransferService } from './services/brokerage-transfers.js';
import { CommissionService } from './services/brokerage-commissions.js';
import { CollectionService } from './services/brokerage-receipts.js';
import { PolicyService } from './services/brokerage-policies.js';
import { BrokerageService } from './services/brokerage.js';
import { DrizzleBrokerageStore, MemoryBrokerageStore } from './services/brokerage-store.js';
import { collectionsAssistantRoutes } from './routes/collections-assistant.js';
import { documentAssistantRoutes } from './routes/document-assistant.js';
import { communicationAssistantRoutes } from './routes/communication-assistant.js';
import { AssistantConnector } from './services/assistant-provider.js';
import { customerAssistantRoutes } from './routes/customer-assistant.js';
import { assistantRoutes } from './routes/assistant.js';
import type { AssistantProvider } from './services/assistant.js';
import { installBranding, previewHead, publicBranding } from './services/site-branding.js';
import { pushRoutes } from './routes/task-push.js';
import { taskPush } from './services/task-push.js';
import { DashboardGoalsService } from './services/dashboard-goals.js';
import { editorDraftRoutes } from './routes/editor-drafts.js';
import { DrizzleEditorDraftStore, MemoryEditorDraftStore } from './services/editor-drafts.js';
import { credentialRoutes } from './routes/credential-rotation.js';
import { CredentialStore } from './services/credential-store.js';
import { CredentialRotation } from './services/credential-rotation.js';
import { OwnerAlerts } from './services/owner-alerts.js';
import { privacyRoutes } from './routes/privacy.js';
import { DrizzlePrivacyStore, MemoryPrivacyStore } from './services/privacy-store.js';
import { staffConnection } from './services/sign-in.js';
import { signInRoutes } from './routes/sign-in.js';
import { DrizzleExecutionStore, MemoryExecutionStore, WorkflowExecutions } from './services/workflow-executions.js';
import { sql as inboxSql } from '@crm-studio/db';
import { DrizzleReplyStore } from './services/scheduled-replies.js';
import { type InboxTransaction, createConversationRoutes } from './routes/conversations.js';
import { Conversations, DrizzleConversationStore, MemoryConversationStore } from './services/conversations.js';
import { Planning } from './services/planning.js';
import { DrizzlePlanningStore, MemoryPlanningStore } from './services/planning-store.js';
import { DrizzleTaxReviewStore, MemoryTaxReviewStore, TaxReviews } from './services/tax-review.js';
import { financeRoutes } from './routes/finance-approvals.js';
import { createSalesRoutes } from './routes/sales.js';
import { MemorySalesStore, DrizzleSalesStore } from './services/sales-store.js';
import { isDeepStrictEqual } from 'node:util';
import { createAccountingRoutes, createInternalAccountingRoutes } from './routes/accounting.js';
import { AccountingService } from './services/accounting-service.js';
import { SettlementService } from './services/settlements.js';
import { DrizzleSettlementStore, MemorySettlementStore } from './services/settlement-store.js';
import { BankStatementService } from './services/bank-statements.js';
import { DrizzleAccountingStore, MemoryAccountingStore } from './services/accounting-store.js';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { Redis } from 'ioredis';
import { reminders as reminderTable, or, sql, lte, checkDbHealth, createDb, workspaces, type DbClient } from '@crm-studio/db';
import { checkGotenbergHealth } from '@crm-studio/pdf-templates';
import { boundedCheck, systemHealth } from './services/system-health.js';
import { recordAccessMiddleware } from './services/record-access.js';
import { recordAccessRoutes } from './routes/record-access.js';
import { createRequireAuth, requirePermission } from './middleware/auth.js';
import { documentMaxBytes, WORKER_HEARTBEAT_KEY, APP_DESCRIPTION, APP_NAME, APP_VERSION, parseQueueRedisUrl } from '@crm-studio/shared';
import type { Env } from './config/env.js';
import { createStructuredRequestLogger } from './lib/logger.js';
import { createIdempotencyMiddleware, createRateLimitMiddleware } from './middleware/platform.js';
import { captureAudit, securityAuditRoutes } from './routes/security-audit.js';
import { DrizzleAuditStore, MemoryAuditStore, SecurityAudit } from './services/security-audit.js';
import { createAuthBruteForceMiddleware, createCsrfProtectionMiddleware, createSecurityHeadersMiddleware } from './middleware/security.js';
import { createAuthRoutes } from './routes/auth.js';
import { internalWorkflowRoutes, createAutomationRoutes, createCustomCodeRoutes, createPublicCustomCodeRoutes } from './routes/automations.js';
import { createBackupRoutes, createFreshInstallRestoreRoutes } from './routes/backups.js';
import { createBillingRoutes, createPublicBillingRoutes } from './routes/billing.js';
import { createCampaignRoutes, createInternalCampaignRoutes, createPublicCampaignRoutes } from './routes/campaigns.js';
import { createCrmRoutes, createPublicCrmRoutes } from './routes/crm.js';
import { DashboardLayoutService } from './services/dashboard-layouts.js';
import { createDashboardRoutes } from './routes/dashboard.js';
import { createDataTransferRoutes } from './routes/data-transfer.js';
import { createEngagementRoutes, createPublicEngagementRoutes } from './routes/engagement.js';
import { createFileRoutes, createPublicFileRoutes } from './routes/files.js';
import { createHelpdeskRoutes, createHelpdeskWebhookRoutes, createPublicKbRoutes } from './routes/helpdesk.js';
import { createInternalLogRetentionRoutes, createLogManagementRoutes } from './routes/logs.js';
import { createMemberRoutes } from './routes/members.js';
import { createInternalMigrationRoutes, createMigrationRoutes, type MigrationQueueDispatcher } from './routes/migrations.js';
import { createInternalNotificationRoutes, createNotificationRoutes, createNotificationWebhookRoutes } from './routes/notifications.js';
import { createOpenApiRoutes } from './routes/openapi.js';
import { renewalWorkerRoutes, createPaymentRoutes, createPaymentWebhookRoutes, createPublicPaymentRoutes } from './routes/payments.js';
import { createPlatformRoutes } from './routes/platform.js';
import { createPmRoutes } from './routes/pm.js';
import { portalDocuments } from './middleware/portal-documents.js';
import { createPortalRoutes, createStaffPortalManagementRoutes } from './routes/portal.js';
import { createRealtimeBroadcastMiddleware, createRealtimeRoutes } from './routes/realtime.js';
import { MemorySavedReportStore, DrizzleSavedReportStore } from './services/saved-report-store.js';
import { ReportDelivery } from './services/report-delivery.js';
import { DrizzleReportScheduleStore, MemoryReportScheduleStore } from './services/report-schedule-store.js';
import { internalTickRoutes } from './routes/internal-tick.js';
import { createReportRoutes } from './routes/reports.js';
import { createSearchRoutes } from './routes/search.js';
import { createPublicAuthAccessRoutes, createSecurityAdminRoutes } from './routes/security-access.js';
import { AuthService } from './services/auth-service.js';
import { DrizzleAuthStore, MemoryAuthStore, type AuthStore } from './services/auth-store.js';
import { AutomationService, DrizzleAutomationStore, MemoryAutomationStore, type AutomationStore } from './services/automation-service.js';
import { BackupService } from './services/backup-service.js';
import { DrizzleBillingStore, MemoryBillingStore, type BillingStore } from './services/billing-store.js';
import { CampaignService } from './services/campaign-service.js';
import { DrizzleCampaignStore, MemoryCampaignStore, type CampaignStore } from './services/campaign-store.js';
import { DrizzleCrmStore, MemoryCrmStore, type CrmStore } from './services/crm-store.js';
import { DashboardService } from './services/dashboard-service.js';
import { EmailTransportRegistry } from './services/email-providers.js';
import { DrizzleEngagementStore } from './services/engagement-store-drizzle.js';
import { MemoryEngagementStore } from './services/engagement-store-memory.js';
import type { EngagementStore } from './services/engagement-store.js';
import { DrizzleFileStore, MemoryFileStore, type FileStore } from './services/file-store.js';
import { DrizzleHelpdeskStore, MemoryHelpdeskStore, type HelpdeskStore } from './services/helpdesk-store.js';
import { DrizzleLogRetentionService, MemoryLogRetentionService, type LogRetentionService } from './services/log-retention-service.js';
import { createMcpRoutes } from './services/mcp-server.js';
import { NotificationService, type NotificationQueueDispatcher } from './services/notification-service.js';
import { DrizzleNotificationStore, MemoryNotificationStore, type NotificationStore } from './services/notification-store.js';
import { PaymentGatewayRegistry } from './services/payment-gateways.js';
import { DrizzlePaymentRepository, MemoryPaymentRepository, type PaymentRepository } from './services/payment-repo.js';
import { PaymentError, PaymentService, type PaymentBatchTransaction } from './services/payment-service.js';
import { PdfService, type PdfRendererFn } from './services/pdf-service.js';
import {
  DrizzleMigrationRepository,
  MemoryMigrationRepository,
  PerfexMigrationService,
  type MigrationRepository,
} from './services/perfex-migration-service.js';
import { DrizzlePlatformStore, MemoryPlatformStore, type PlatformStore } from './services/platform-store.js';
import { DrizzlePmStore, MemoryPmStore, type PmStore } from './services/pm-store.js';
import { ProjectReviews } from './services/project-reviews.js';
import { PortalService } from './services/portal-service.js';
import { StatementService } from './services/statement-service.js';
import { createBullMqDispatchers, type HelpdeskQueueDispatcher } from './services/queue-producers.js';
import { RealtimeEventBus } from './services/realtime-bus.js';
import { ReportService } from './services/report-service.js';
import { SecurityAccessService, type GoogleCodeExchangerFn, type GoogleIdTokenVerifierFn } from './services/security-access-service.js';
import { createBackupStorage, createStorageService, type StorageService } from './services/storage-service.js';
import { WebhookDispatcher, type WebhookQueueDispatcher } from './services/webhook-dispatcher.js';
import { MetaWhatsAppProvider, type WhatsAppProviderAdapter } from './services/whatsapp-provider.js';

export interface AppDependencies {
  env: Env;
  db?: DbClient;
  redis?: Redis;
  authStore?: AuthStore;
  pmStore?: PmStore;
  crmStore?: CrmStore;
  billingStore?: BillingStore;
  campaignStore?: CampaignStore;
  campaignService?: CampaignService;
  paymentRepo?: PaymentRepository;
  memoryAccounting?: MemoryAccountingStore;
  paymentGateways?: PaymentGatewayRegistry;
  paymentService?: PaymentService;
  engagementStore?: EngagementStore;
  portalService?: PortalService;
  notificationStore?: NotificationStore;
  notificationService?: NotificationService;
  notificationQueueDispatcher?: NotificationQueueDispatcher;
  emailTransports?: EmailTransportRegistry;
  whatsappProvider?: WhatsAppProviderAdapter;
  helpdeskStore?: HelpdeskStore;
  helpdeskQueueDispatcher?: HelpdeskQueueDispatcher;
  automationStore?: AutomationStore;
  automationService?: AutomationService;
  reportService?: ReportService;
  dashboardService?: DashboardService;
  realtimeBus?: RealtimeEventBus;
  storageService?: StorageService;
  fileStore?: FileStore;
  pdfService?: PdfService;
  pdfRenderer?: PdfRendererFn;
  platformStore?: PlatformStore;
  securityAudit?: SecurityAudit;
  webhookDispatcher?: WebhookDispatcher;
  webhookQueueDispatcher?: WebhookQueueDispatcher;
  webhookFetchImpl?: typeof fetch;
  documentReader?: import('./services/document-reader.js').DocumentReader;
  assistantRequest?: typeof import('./lib/ssrf.js').requestPublicUrl;
  assistantProvider?: AssistantProvider;
  pushRequest?: typeof import('./lib/ssrf.js').requestPublicUrl;
  securityFetchImpl?: typeof fetch;
  googleCodeExchanger?: GoogleCodeExchangerFn;
  googleIdTokenVerifier?: GoogleIdTokenVerifierFn;
  backupService?: BackupService;
  securityService?: SecurityAccessService;
  migrationRepo?: MigrationRepository;
  migrationService?: PerfexMigrationService;
  migrationQueueDispatcher?: MigrationQueueDispatcher;
  rateLimitDefaultPerMin?: number;
  authBruteForceMaxAttempts?: number;
  close?: () => Promise<void>;
}

async function checkRedisHealth(redis: Redis | undefined): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  if (!redis) return { ok: false, latencyMs: 0, error: 'Redis client not configured' };
  const start = performance.now();
  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }
    const res = await redis.ping();
    return {
      ok: res === 'PONG',
      latencyMs: Math.round(performance.now() - start),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createRuntimeDeps(env: Env): AppDependencies {
  const redisOptions = parseQueueRedisUrl(env.REDIS_URL);
  const { db, queryClient } = createDb(env.DATABASE_URL);
  const redis = new Redis({
    ...redisOptions,
    maxRetriesPerRequest: 1,
    connectTimeout: 2500,
    enableOfflineQueue: false,
    retryStrategy: times => Math.min(times * 250, 5000),
  });
  redis.on('error', () => {
    /* Handled gracefully in health, rate-limiter, and queue callers */
  });

  const queues = createBullMqDispatchers(env);
  const realtimeBus = new RealtimeEventBus({ redisUrl: env.REDIS_URL });

  return {
    env,
    db,
    redis,
    realtimeBus,
    notificationQueueDispatcher: queues.notificationQueueDispatcher,
    webhookQueueDispatcher: queues.webhookQueueDispatcher,
    migrationQueueDispatcher: queues.migrationQueueDispatcher,
    helpdeskQueueDispatcher: queues.helpdeskQueueDispatcher,
    close: async () => {
      await realtimeBus.close();
      await queues.close();
      redis.disconnect();
      await queryClient.end({ timeout: 5 });
    },
  };
}

export function createApp(deps: AppDependencies): Hono {
  return buildApp(deps, false);
}

function buildApp(deps: AppDependencies, sample: boolean): Hono {
  const app = new Hono();
  const storageService = deps.storageService ?? createStorageService(deps.env);

  app.use('*', createStructuredRequestLogger('crm-studio/api'));
  app.use('*', createSecurityHeadersMiddleware(deps.env));
  app.use(
    '*',
    cors({
      origin: deps.env.NODE_ENV === 'production' ? [deps.env.APP_URL] : [deps.env.APP_URL, 'http://localhost:5173', 'http://127.0.0.1:5173'],
      credentials: true,
    }),
  );
  app.use('*', createCsrfProtectionMiddleware(deps.env));

  // Route-aware request body size limits to mitigate memory exhaustion & oversized payload DoS
  const largeTransferLimit = bodyLimit({
    maxSize: 100 * 1024 * 1024,
    onError: c => c.json({ error: 'Request payload exceeds 100 MB limit.', code: 'PAYLOAD_TOO_LARGE' }, 413),
  });
  const uploadBodyLimit = bodyLimit({
    maxSize: Math.max(10, Math.ceil(deps.env.MAX_UPLOAD_MB * 1.4)) * 1024 * 1024,
    onError: c => c.json({ error: `Upload payload exceeds maximum allowed size (${deps.env.MAX_UPLOAD_MB} MB).`, code: 'PAYLOAD_TOO_LARGE' }, 413),
  });
  const documentBodyLimit = bodyLimit({
    maxSize: documentMaxBytes,
    onError: c => c.json({ error: 'Choose a document up to 5 MB.', code: 'PAYLOAD_TOO_LARGE' }, 413),
  });
  const csvImportBodyLimit = bodyLimit({
    maxSize: 8 * 1024 * 1024,
    onError: c => c.json({ error: 'CSV import payload exceeds 8 MB limit.', code: 'PAYLOAD_TOO_LARGE' }, 413),
  });
  const defaultApiBodyLimit = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: c => c.json({ error: 'Request payload exceeds 2 MB limit.', code: 'PAYLOAD_TOO_LARGE' }, 413),
  });
  app.use('/api/v1/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/api/v1/assistant/documents/extract') return documentBodyLimit(c, next);
    if (p === '/api/v1/auth/internal/perfex/run') return next();
    if (p.startsWith('/api/v1/migrations/') || p.startsWith('/api/v1/backups') || p.startsWith('/api/v1/auth/setup/restore')) {
      return largeTransferLimit(c, next);
    }
    if (
      p === '/api/v1/brokerage/delivery' ||
      p === '/api/v1/media' ||
      p === '/api/v1/files' ||
      p.startsWith('/api/v1/files/') ||
      p === '/api/v1/billing/branding/logo' ||
      p.endsWith('/proof-upload') ||
      p.endsWith('/pay/offline') ||
      p.endsWith('/receipt')
    ) {
      return uploadBodyLimit(c, next);
    }
    if (p.startsWith('/api/v1/data/import/')) {
      return csvImportBodyLimit(c, next);
    }
    return defaultApiBodyLimit(c, next);
  });
  app.use('/mcp', defaultApiBodyLimit);
  app.use('/mcp/*', defaultApiBodyLimit);

  // Fast container liveness probe (Coolify / Easypanel / Docker HEALTHCHECK)
  app.get('/health/live', c => {
    return c.json({
      status: 'ok',
      app: APP_NAME,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Full dependency readiness probe (PostgreSQL, Redis, Gotenberg, Storage)
  const checkDependencies = async () => {
    const unavailable = { ok: false, latencyMs: 0 };
    const [postgres, redis, gotenberg, storage] = await Promise.all([
      boundedCheck(() => (deps.db ? checkDbHealth(deps.db) : Promise.resolve(unavailable)), unavailable),
      boundedCheck(() => checkRedisHealth(deps.redis), unavailable),
      boundedCheck(() => checkGotenbergHealth(deps.env.GOTENBERG_URL), unavailable),
      boundedCheck(() => storageService.checkHealth(), { ok: false, driver: storageService.driver }),
    ]);
    // Public probes retain their shape but must never expose raw provider or connection errors.
    const publicProbe = <T extends { ok: boolean; error?: string }>(result: T) => ({ ...result, error: result.ok ? undefined : 'Service unavailable' });
    return { postgres: publicProbe(postgres), redis: publicProbe(redis), gotenberg: publicProbe(gotenberg), storage: publicProbe(storage) };
  };
  const readinessHandler = async (c: Context) => {
    const { postgres: dbHealth, redis: redisHealth, gotenberg: gotenbergHealth, storage: storageHealth } = await checkDependencies();
    const ready = dbHealth.ok && redisHealth.ok && gotenbergHealth.ok && storageHealth.ok;

    return c.json(
      {
        status: ready ? 'ok' : 'degraded',
        app: APP_NAME,
        mode: 'single-deployment',
        timestamp: new Date().toISOString(),
        services: {
          postgres: dbHealth,
          redis: redisHealth,
          gotenberg: gotenbergHealth,
          storage: storageHealth,
        },
      },
      ready ? 200 : 503,
    );
  };

  app.get('/health', readinessHandler);
  app.get('/health/ready', readinessHandler);

  app.get('/api/v1/meta', c => {
    return c.json({
      name: APP_NAME,
      description: APP_DESCRIPTION,
      version: APP_VERSION,
      deploymentMode: 'single',
      capabilities: {
        crm: true,
        projectManagement: true,
        invoicing: true,
        payments: ['paystack', 'flutterwave', 'offline'],
        notifications: ['email', 'meta-whatsapp-cloud-api'],
        pdfEngine: 'gotenberg',
        perfexMigration: true,
        openApiDocs: '/api/docs',
        reminders: true,
        mediaLibrary: true,
        mcpOAuth: true,
        personalApiKeys: true,
        subscriptionReport: true,
        mcpServer: '/mcp',
        outgoingWebhooks: true,
        scopedApiKeys: true,
      },
    });
  });

  const authStore = deps.authStore ?? (deps.db ? new DrizzleAuthStore(deps.db) : new MemoryAuthStore());
  const authService = new AuthService(authStore, deps.env.ENCRYPTION_KEY, deps.env.APP_NAME);
  const platformStore = deps.platformStore ?? (deps.db ? new DrizzlePlatformStore(deps.db, deps.env.ENCRYPTION_KEY) : new MemoryPlatformStore());
  const grants = deps.db ? new DrizzleGrantStore(deps.db) : new MemoryGrantStore();
  authService.setApiKeyResolver(key => (key.startsWith('crm_mcp_') ? resolveGrant(grants, key) : platformStore.resolveApiKey(key)));
  const webhookDispatcher =
    deps.webhookDispatcher ??
    new WebhookDispatcher(platformStore, deps.webhookFetchImpl, {
      requireHttps: deps.env.NODE_ENV === 'production',
      queueDispatcher: deps.webhookQueueDispatcher,
    });

  const pmStore =
    deps.pmStore ??
    (deps.db
      ? new DrizzlePmStore(deps.db)
      : new MemoryPmStore(async workspaceId => {
          const ws = await authStore.getWorkspaceById(workspaceId);
          const members = await authService.listMembers(workspaceId);
          return {
            workspace: ws
              ? {
                  id: ws.id,
                  name: ws.name,
                  slug: ws.slug,
                  brandColor: ws.brandColor,
                  defaultCurrency: ws.defaultCurrency,
                  timezone: ws.timezone,
                }
              : {
                  id: workspaceId,
                  name: 'CRM Studio',
                  slug: 'crm-studio',
                  brandColor: '#4b5bd6',
                  defaultCurrency: 'NGN',
                  timezone: 'UTC',
                },
            members: members.map(m => ({
              id: m.id,
              email: m.email,
              name: m.name,
              title: m.title,
              avatarColor: m.avatarColor,
              timezone: m.timezone,
              status: m.status,
              role: { id: m.role.id, key: m.role.key, name: m.role.name },
            })),
          };
        }));

  const crmStore =
    deps.crmStore ??
    (deps.db
      ? new DrizzleCrmStore(deps.db, pmStore, deps.env.ENCRYPTION_KEY, ws => authService.listMembers(ws))
      : new MemoryCrmStore(pmStore, deps.env.ENCRYPTION_KEY, ws => authService.listMembers(ws)));

  const billingStore =
    deps.billingStore ?? (deps.db ? new DrizzleBillingStore(deps.db, crmStore, pmStore) : new MemoryBillingStore(crmStore, pmStore, undefined, authStore));
  const campaignStore = deps.campaignStore ?? (deps.db ? new DrizzleCampaignStore(deps.db) : new MemoryCampaignStore());
  const fileStore = deps.fileStore ?? (deps.db ? new DrizzleFileStore(deps.db) : new MemoryFileStore());
  const pdfService = deps.pdfService ?? new PdfService(deps.env, deps.pdfRenderer, storageService);
  const paymentRepo = deps.paymentRepo ?? (deps.db ? new DrizzlePaymentRepository(deps.db) : new MemoryPaymentRepository());
  const paymentGateways = deps.paymentGateways ?? new PaymentGatewayRegistry();
  const makePaymentService = (repo: PaymentRepository, billing: BillingStore, crm = crmStore) =>
    new PaymentService(repo, billing, crm, deps.env, paymentGateways, undefined, storageService);
  let runPaymentBatch: PaymentBatchTransaction | undefined;
  if (deps.db && paymentRepo instanceof DrizzlePaymentRepository && billingStore instanceof DrizzleBillingStore) {
    const db = deps.db;
    runPaymentBatch = work =>
      db.transaction(tx => {
        const batchPm = new DrizzlePmStore(tx);
        const batchCrm = new DrizzleCrmStore(tx, batchPm, deps.env.ENCRYPTION_KEY);
        return work(makePaymentService(new DrizzlePaymentRepository(tx), new DrizzleBillingStore(tx, batchCrm, batchPm, billingStore.finance), batchCrm));
      });
  } else if (paymentRepo instanceof MemoryPaymentRepository && billingStore instanceof MemoryBillingStore) {
    runPaymentBatch = async work => {
      const originalBilling = structuredClone(billingStore.capturePaymentBatchState());
      const originalPayments = structuredClone(paymentRepo.capturePaymentBatchState());
      const stagedBilling = billingStore.cloneForPaymentBatch();
      const stagedPayments = paymentRepo.cloneForPaymentBatch();
      const result = await work(makePaymentService(stagedPayments, stagedBilling));
      if (
        !isDeepStrictEqual(originalBilling, billingStore.capturePaymentBatchState()) ||
        !isDeepStrictEqual(originalPayments, paymentRepo.capturePaymentBatchState())
      ) {
        throw new PaymentError(409, 'PAYMENT_BATCH_CONFLICT', 'Payment or invoice state changed during the batch. Refresh and retry.');
      }
      billingStore.commitPaymentBatch(stagedBilling);
      paymentRepo.commitPaymentBatch(stagedPayments);
      return result;
    };
  }
  const accountingStore = deps.db ? new DrizzleAccountingStore(deps.db) : (deps.memoryAccounting ?? new MemoryAccountingStore(paymentRepo));
  if (paymentRepo instanceof MemoryPaymentRepository && accountingStore instanceof MemoryAccountingStore)
    paymentRepo.clientBook = ws => accountingStore.clientBook(ws);
  const memoryBrokerage = deps.db
    ? undefined
    : new MemoryBrokerageStore(authStore, accountingStore, paymentRepo, crmStore instanceof MemoryCrmStore ? crmStore : undefined);
  const brokerageStore = deps.db ? new DrizzleBrokerageStore(deps.db) : memoryBrokerage!;
  const renderBrokerage: PdfRendererFn = sample
    ? async ({ html }) => new TextEncoder().encode(html)
    : (deps.pdfRenderer ?? (opts => renderHtmlToPdf({ ...opts, gotenbergUrl: deps.env.GOTENBERG_URL })));
  const clientStatements = new ClientStatementService(brokerageStore, deps.env.ENCRYPTION_KEY);
  const brokerage = new BrokerageService(brokerageStore, deps.env.ENCRYPTION_KEY, renderBrokerage);
  const collections = new CollectionService(brokerageStore, deps.env.ENCRYPTION_KEY, renderBrokerage);
  const policies = new PolicyService(brokerageStore, deps.env.ENCRYPTION_KEY, renderBrokerage);
  authService.brokerageSummary = user => brokerage.summary(user);
  const paymentService =
    deps.paymentService ??
    new PaymentService(
      paymentRepo,
      billingStore,
      crmStore,
      deps.env,
      paymentGateways,
      sample ? undefined : pdfService,
      storageService,
      runPaymentBatch,
      async (ws, id) => !!(await accountingStore.read(ws, 'configuration')).settings?.channelMap?.routes.offline[id],
    );
  const engagementStore =
    deps.engagementStore ??
    (deps.db ? new DrizzleEngagementStore(deps.db, billingStore, crmStore, pmStore) : new MemoryEngagementStore(billingStore, crmStore, pmStore));
  const notificationStore = deps.notificationStore ?? (deps.db ? new DrizzleNotificationStore(deps.db) : new MemoryNotificationStore());
  if (billingStore instanceof MemoryBillingStore) {
    billingStore.reminderPolicy = ws => notificationStore.getNotificationPolicy(ws);
    billingStore.publishSubscription = async (workspaceId, event) => {
      if (event) await webhookDispatcher.dispatch(workspaceId, event.event, event.data, event.id);
    };
  }
  const emailTransports = deps.emailTransports ?? new EmailTransportRegistry();
  const campaignService =
    deps.campaignService ??
    new CampaignService(campaignStore, deps.env, emailTransports, {
      crmStore,
      pmStore,
      billingStore,
      notificationStore,
    });
  const whatsappProvider = deps.whatsappProvider ?? new MetaWhatsAppProvider();
  const notificationService =
    deps.notificationService ??
    new NotificationService(notificationStore, deps.env, emailTransports, whatsappProvider, {
      crmStore,
      pmStore,
      billingStore,
      paymentService,
      engagementStore,
      pdfService,
      queueDispatcher: deps.notificationQueueDispatcher,
    });
  const insuranceDelivery = new InsuranceDelivery(brokerageStore, deps.env.ENCRYPTION_KEY, renderBrokerage, notificationService);
  const helpdeskStore =
    deps.helpdeskStore ??
    (deps.db
      ? new DrizzleHelpdeskStore(deps.db, deps.env, crmStore, pmStore, billingStore)
      : new MemoryHelpdeskStore(deps.env, crmStore, pmStore, billingStore));
  const inbox = new Conversations(
    deps.db ? new DrizzleConversationStore(deps.db) : new MemoryConversationStore(),
    helpdeskStore,
    notificationStore,
    crmStore,
    pmStore,
    notificationService,
    deps.db ? new DrizzleReplyStore(deps.db) : undefined,
  );
  // Use the same transaction for conversion, assignment and the reference saved on the thread.
  const inboxDb = deps.db;
  let memoryWrites: Promise<unknown> = Promise.resolve();
  const inboxTransaction: InboxTransaction = inboxDb
    ? (ws, thread, work) =>
        inboxDb.transaction(async tx => {
          await tx.execute(inboxSql`select pg_advisory_xact_lock(hashtextextended(${'inbox:' + ws + ':' + thread},0))`);
          const pm = new DrizzlePmStore(tx);
          const crm = new DrizzleCrmStore(tx, pm, deps.env.ENCRYPTION_KEY, id => authService.listMembers(id));
          const helpdesk = new DrizzleHelpdeskStore(tx, deps.env, crm, pm, new DrizzleBillingStore(tx, crm, pm));
          return work(new Conversations(new DrizzleConversationStore(tx), helpdesk, new DrizzleNotificationStore(tx), crm, pm));
        })
    : (_ws, _thread, work) => {
        const result = memoryWrites.then(() => work(inbox));
        memoryWrites = result.catch(() => undefined);
        return result;
      };
  const automationStore = deps.automationStore ?? (deps.db ? new DrizzleAutomationStore(deps.db) : new MemoryAutomationStore());
  const automationService =
    deps.automationService ??
    new AutomationService(automationStore, {
      pmStore,
      helpdeskStore,
      notificationService,
      webhookDispatcher,
    });
  automationService.flows ??= new WorkflowExecutions(deps.db ? new DrizzleExecutionStore(deps.db) : new MemoryExecutionStore(), automationStore, {
    pm: pmStore,
    auth: authService,
    crm: crmStore,
    helpdesk: helpdeskStore,
    immediate: (ws, rule, payload) => automationService.executeRule(ws, rule, payload, false),
    plan: (ws, run, action) => automationService.prepareAction(ws, { ...run.definition, id: run.ruleId, publisherId: run.publisherId }, action, run.payload),
  });
  webhookDispatcher.onEvent(async (workspaceId, eventType, data) => {
    await automationService.dispatch(workspaceId, eventType, data);
  });
  const onAutomationEvent = (workspaceId: string, trigger: string, payload: Record<string, unknown>) => {
    return automationService.dispatch(workspaceId, trigger, payload).then(() => undefined);
  };
  if (accountingStore instanceof MemoryAccountingStore) {
    if (billingStore instanceof MemoryBillingStore) accountingStore.journalSeries = ws => billingStore.journalSeries(ws);
    accountingStore.journalParties = async (ws, type, ids) => {
      const rows =
        type === 'customer'
          ? (await crmStore.listCustomers(ws)).filter(c => c.status === 'active').map(c => ({ id: c.id, name: c.companyName }))
          : (await crmStore.procurementData(ws)).suppliers.map(({ id, name }) => ({ id, name }));
      return rows.filter(row => !ids || ids.includes(row.id)).sort((a, b) => a.name.localeCompare(b.name));
    };
    accountingStore.documentAccountIds = async ws => {
      const documents = await Promise.all([
        billingStore.listInvoices(ws),
        billingStore.listCreditNotes(ws),
        billingStore.listRecurringInvoices(ws),
        crmStore.listExpenses(ws),
      ]);
      return new Set(documents.flat().flatMap(row => (row.postingAccountId ? [row.postingAccountId] : [])));
    };
  }
  const accountingService = new AccountingService(accountingStore, billingStore, crmStore, paymentRepo, deps.env.ENCRYPTION_KEY);
  if (crmStore instanceof MemoryCrmStore && accountingStore instanceof MemoryAccountingStore)
    crmStore.fx = { store: accountingStore, currencies: ws => billingStore.listCurrencies(ws) };
  if (billingStore instanceof MemoryBillingStore && accountingStore instanceof MemoryAccountingStore) billingStore.ledger = accountingStore;
  const taxReviews = new TaxReviews(deps.db ? new DrizzleTaxReviewStore(deps.db) : new MemoryTaxReviewStore(), accountingService);
  const reportService = deps.reportService ?? new ReportService(billingStore, paymentService, crmStore, pmStore, engagementStore);
  const savedReports = deps.db ? new DrizzleSavedReportStore(deps.db) : new MemorySavedReportStore();
  const reportDelivery = new ReportDelivery(
    deps.db ? new DrizzleReportScheduleStore(deps.db) : new MemoryReportScheduleStore(),
    savedReports,
    authStore,
    pmStore,
    reportService,
    pdfService,
    notificationService,
    deps.env.ENCRYPTION_KEY,
    deps.env.APP_URL,
  );
  const realtimeBus = deps.realtimeBus ?? new RealtimeEventBus();
  const reviews = new ProjectReviews(pmStore, crmStore, storageService);
  const portalService =
    deps.portalService ??
    new PortalService(
      engagementStore,
      crmStore,
      pmStore,
      billingStore,
      paymentService,
      helpdeskStore,
      notificationService,
      fileStore,
      (ws, id) => insuranceDelivery.revokeContact(ws, id),
      onAutomationEvent,
    );
  const backupService =
    deps.backupService ??
    new BackupService(
      deps.db,
      authStore,
      authService,
      storageService,
      deps.env.ENCRYPTION_KEY,
      webhookDispatcher,
      createBackupStorage(deps.env, storageService),
      memoryBrokerage,
    );
  const logRetentionService: LogRetentionService = deps.db ? new DrizzleLogRetentionService(deps.db) : new MemoryLogRetentionService(platformStore);
  const securityService =
    deps.securityService ??
    new SecurityAccessService(
      deps.db,
      deps.env,
      authService,
      crmStore,
      portalService,
      notificationService,
      webhookDispatcher,
      deps.securityFetchImpl,
      deps.googleCodeExchanger,
      deps.googleIdTokenVerifier,
    );
  const sales = deps.db ? new DrizzleSalesStore(deps.db) : new MemorySalesStore(crmStore);
  const planningStore = deps.db ? new DrizzlePlanningStore(deps.db) : new MemoryPlanningStore(accountingStore, pmStore, billingStore, crmStore, paymentRepo);
  const dashboardService =
    deps.dashboardService ??
    new DashboardService(billingStore, paymentService, crmStore, pmStore, engagementStore, helpdeskStore, sales, securityService, campaignStore, planningStore);
  const statementService = new StatementService(billingStore, paymentService, crmStore, pmStore);
  const migrationRepo = deps.migrationRepo ?? (deps.db ? new DrizzleMigrationRepository(deps.db) : new MemoryMigrationRepository());
  const migrationService =
    deps.migrationService ??
    new PerfexMigrationService({
      repo: migrationRepo,
      env: deps.env,
      authStore,
      pmStore,
      crmStore,
      billingStore,
      paymentService,
      engagementStore,
      helpdeskStore,
      platformStore,
      webhookDispatcher,
    });

  // OpenAPI 3.1 spec + Scalar interactive API reference
  app.route('/api', createOpenApiRoutes(deps.env));

  // Brute-force protection on authentication & password-reset endpoints
  const authBruteForce = createAuthBruteForceMiddleware({
    redis: deps.redis,
    maxAttempts: deps.authBruteForceMaxAttempts ?? 10,
  });
  app.use('/api/v1/auth/login', authBruteForce);
  app.use('/api/v1/auth/setup', authBruteForce);
  app.use('/api/v1/auth/setup/restore', authBruteForce);
  app.use('/api/v1/auth/setup/restore/validate', authBruteForce);
  app.use('/api/v1/auth/forgot-password', authBruteForce);
  app.use('/api/v1/auth/reset-password', authBruteForce);
  app.use('/api/v1/auth/change-password', authBruteForce);
  app.use('/api/v1/auth/sign-in-policy/reset/*', authBruteForce);
  app.use('/api/v1/auth/2fa/confirm', authBruteForce);
  app.use('/api/v1/auth/2fa/disable', authBruteForce);
  app.use('/api/v1/auth/google/token', authBruteForce);
  app.use('/api/v1/auth/google/totp', authBruteForce);
  app.use('/api/v1/portal/auth/login', authBruteForce);
  app.use('/api/v1/portal/auth/magic-link', authBruteForce);
  app.use('/api/v1/portal/auth/magic-link/verify', authBruteForce);
  app.use('/api/v1/auth/client-register', authBruteForce);

  // Rate limiting & Idempotency-Key support across /api/v1/* and /mcp
  const rateLimitMiddleware = createRateLimitMiddleware(authService, {
    redis: deps.redis,
    defaultLimitPerMin: deps.rateLimitDefaultPerMin ?? 300,
  });
  app.use('/api/v1/*', staffConnection(deps.env.STAFF_TRUSTED_PROXIES));
  app.use('/mcp', staffConnection(deps.env.STAFF_TRUSTED_PROXIES));
  app.use('/api/v1/auth/connections/*', bodyLimit({ maxSize: 16384 }));
  app.use('/api/v1/*', rateLimitMiddleware);
  app.use('/mcp', rateLimitMiddleware);
  app.use('/mcp/*', rateLimitMiddleware);
  if (!sample)
    app.use(
      '/api/v1/*',
      demoMiddleware(authService, deps.env.NODE_ENV === 'production', child => buildApp(child, true)),
    );
  const records = recordAccessMiddleware(authService, pmStore);
  app.use('/api/v1/*', records);
  app.use('/mcp', records);
  app.use('/api/v1/public/:type/:token/*', portalDocuments(portalService, billingStore, engagementStore));
  app.use('/api/v1/*', createIdempotencyMiddleware(platformStore, authService, portalService));
  const securityAudit =
    deps.securityAudit ??
    new SecurityAudit(deps.db ? new DrizzleAuditStore(deps.db) : new MemoryAuditStore(), deps.env.AUDIT_SIGNING_KEY ?? deps.env.ENCRYPTION_KEY);
  const ownerAlerts = new OwnerAlerts(authStore, pmStore, deps.db);
  app.use('/api/v1/*', documentPostingGuard(accountingStore));
  app.use('/api/v1/*', captureAudit(securityAudit, ownerAlerts));
  const privacyStore = deps.db
    ? new DrizzlePrivacyStore(deps.db)
    : crmStore instanceof MemoryCrmStore &&
        billingStore instanceof MemoryBillingStore &&
        campaignStore instanceof MemoryCampaignStore &&
        engagementStore instanceof MemoryEngagementStore
      ? new MemoryPrivacyStore(authStore, crmStore, billingStore, campaignStore, engagementStore, securityService)
      : undefined;
  app.route(
    '/api/v1/brokerage',
    brokerageRoutes(
      authService,
      brokerage,
      policies,
      collections,
      new CommissionService(brokerageStore, deps.env.ENCRYPTION_KEY),
      new TransferService(brokerageStore, deps.env.ENCRYPTION_KEY, renderBrokerage),
      new CorrectionService(brokerageStore, deps.env.ENCRYPTION_KEY),
      clientStatements,
      insuranceDelivery,
      new BrokerageReports(brokerageStore, deps.env.ENCRYPTION_KEY, reportService),
    ),
  );
  app.route('/api/v1/privacy', privacyRoutes(authService, privacyStore, deps.env.ENCRYPTION_KEY));
  const credentialStore = new CredentialStore(authStore, { notificationStore, campaignStore, helpdeskStore, platformStore, paymentRepo }, deps.db);
  app.route('/api/v1/credential-rotations', credentialRoutes(authService, new CredentialRotation(credentialStore, deps.env.ENCRYPTION_KEY)));
  app.route('/api/v1/security-audit', securityAuditRoutes(authService, securityAudit));
  app.use('/api/v1/*', createRealtimeBroadcastMiddleware(authService, realtimeBus));

  const salesDeps = {
    auth: authService,
    crm: crmStore,
    pm: pmStore,
    billing: billingStore,
    payments: paymentService,
    engagement: engagementStore,
    notifications: notificationStore,
    helpdesk: helpdeskStore,
    sales,
  };
  app.route('/api/v1/assistant/collections', collectionsAssistantRoutes(authService, reportService, billingStore, paymentService, deps.env.ENCRYPTION_KEY));
  app.route('/api/v1/assistant/documents', documentAssistantRoutes(authService, crmStore, deps.env.ENCRYPTION_KEY, deps.documentReader));
  const connector = new AssistantConnector(deps.env.ENCRYPTION_KEY, deps.assistantRequest);
  app.route(
    '/api/v1/assistant/communications',
    communicationAssistantRoutes(authService, { inbox, helpdesk: helpdeskStore, engagement: engagementStore }, connector),
  );
  app.route('/api/v1/assistant/customers', customerAssistantRoutes(salesDeps, webhookDispatcher, connector));
  app.route(
    '/api/v1',
    activityRoutes(authService, deps.db ? new DrizzleActivityStore(deps.db) : new MemoryActivityStore(), billingStore, crmStore, engagementStore),
  );
  app.route('/api/v1/assistant', assistantRoutes(authService, pmStore, connector, deps.assistantProvider));
  app.route('/api/v1/auth/sign-in-policy', signInRoutes(authService, authStore, deps.env.AUDIT_SIGNING_KEY ?? deps.env.ENCRYPTION_KEY));
  app.route('/api/v1/record-access', recordAccessRoutes(authService, pmStore, crmStore));
  app.route('/', connectionRoutes(deps.env, authService, platformStore, grants));
  const reminders = new Reminders(
    deps.db ? new DrizzleReminderStore(deps.db) : new MemoryReminderStore(),
    authService,
    pmStore,
    notificationService,
    deps.env.APP_URL,
    billingStore,
    webhookDispatcher,
  );
  app.route('/api/v1/reminders', reminderRoutes(authService, reminders));
  app.route(
    '/api/v1/auth',
    internalTickRoutes('reminder', reminders, deps.env.ENCRYPTION_KEY, async () => {
      if (deps.db)
        return (
          await deps.db
            .selectDistinct({ id: reminderTable.workspaceId })
            .from(reminderTable)
            .where(or(lte(reminderTable.nextAlert, new Date()), sql`${reminderTable.subscriptionId} is not null and not ${reminderTable.voided}`))
        ).map(r => r.id);
      const ws = await authStore.getFirstWorkspace();
      return ws ? [ws.id] : [];
    }),
  );
  const media = new MediaLibrary(deps.db ? new DrizzleMediaStore(deps.db) : new MemoryMediaStore(), storageService, pmStore, deps.env);
  app.route('/api/v1', mediaRoutes(authService, media, platformStore));
  // Native Streamable HTTP MCP Server (/mcp)
  app.route(
    '/mcp',
    createMcpRoutes({
      media,
      reminders,
      securityAudit,
      env: deps.env,
      authService,
      platformStore,
      pmStore,
      crmStore,
      billingStore,
      paymentService,
      engagementStore,
      notificationService,
      reportService,
      accountingService,
      helpdeskStore,
      automationService,
      campaignService,
    }),
  );

  // Platform routes (API Keys, Outgoing Webhooks, Audit Logs) mounted BEFORE wildcard /:provider payment webhooks
  app.route('/api/v1', createPlatformRoutes(authService, platformStore, webhookDispatcher, deps.env));
  app.route('/api/v1', createMigrationRoutes(authService, migrationService, deps.migrationQueueDispatcher));
  app.route('/api/v1', createFileRoutes(authService, fileStore, storageService, deps.env));
  app.route('/api/v1/sales', createSalesRoutes(salesDeps));
  app.route('/api/v1', createSearchRoutes({ authService, pmStore, crmStore, billingStore, engagementStore, helpdeskStore }));
  app.route('/api/v1', createDataTransferRoutes(authService, crmStore, billingStore));
  app.route('/api/v1', createRealtimeRoutes(authService, realtimeBus));

  // Specific webhook paths mounted BEFORE wildcard /:provider payment webhooks
  app.route('/api/v1/webhooks', createNotificationWebhookRoutes(notificationService));
  app.route('/api/v1/webhooks', createHelpdeskWebhookRoutes(helpdeskStore, notificationService, webhookDispatcher, realtimeBus, onAutomationEvent));
  app.route('/api/v1/webhooks', createPaymentWebhookRoutes(paymentService, deps.env, webhookDispatcher));
  // Never resolve a document, track a view or publish the requested URL to link crawlers.
  const readBranding = async () => {
    const ws = await authStore.getFirstWorkspace();
    return publicBranding(ws?.id ?? '', ws ? await billingStore.getBillingBranding(ws.id) : {}, deps.env.APP_NAME);
  };
  app.route('/api/v1/public/site-branding', installBranding(readBranding, storageService));
  app.get('/api/v1/public/site-branding', async c => c.json(await readBranding()));
  app.get('/api/v1/public/site-branding/head', async c => c.html(previewHead(await readBranding(), deps.env.APP_URL)));
  app.route('/api/v1/public', createPublicCrmRoutes(crmStore, securityService, webhookDispatcher));
  app.route('/api/v1/public', createPublicCustomCodeRoutes(authStore, authService, portalService, deps.env));
  app.route('/api/v1/public', createPublicKbRoutes(helpdeskStore));
  app.route('/api/v1/public', createPublicEngagementRoutes(engagementStore, pdfService, deps.env, webhookDispatcher));
  app.route('/api/v1/public', createPublicBillingRoutes(billingStore, pdfService, deps.env, paymentService, webhookDispatcher, storageService));
  app.route('/api/v1/public', createPublicPaymentRoutes(paymentService, pdfService, deps.env, webhookDispatcher));
  app.route('/api/v1/public', createPublicFileRoutes(billingStore, fileStore, storageService, deps.env));
  app.route('/api/v1/public', createPublicCampaignRoutes(campaignService));
  app.route(
    '/api/v1/portal',
    createPortalRoutes(
      portalService,
      deps.env,
      securityService,
      platformStore,
      statementService,
      pdfService,
      realtimeBus,
      fileStore,
      storageService,
      reviews,
      insuranceDelivery,
    ),
  );
  app.route('/api/v1/auth', createPublicAuthAccessRoutes(securityService, deps.env));
  app.route('/api/v1/auth', createFreshInstallRestoreRoutes(authService, backupService, deps.env.ENCRYPTION_KEY));
  app.route(
    '/api/v1/auth',
    internalWorkflowRoutes(deps.db, automationService, deps.env.ENCRYPTION_KEY, ws => inbox.dispatchDue(ws, authService)),
  );
  app.route(
    '/api/v1/auth',
    internalTickRoutes('report', reportDelivery, deps.env.ENCRYPTION_KEY, async () => {
      if (deps.db) return (await deps.db.select({ id: workspaces.id }).from(workspaces)).map(ws => ws.id);
      const ws = await authStore.getFirstWorkspace();
      return ws ? [ws.id] : [];
    }),
  );
  app.route(
    '/api/v1/auth',
    internalTickRoutes('brokerage', insuranceDelivery, deps.env.ENCRYPTION_KEY, () => brokerageStore.deliveryWorkspaces()),
  );
  app.route('/api/v1/auth', renewalWorkerRoutes(paymentService, deps.env, webhookDispatcher));
  app.route('/api/v1/auth', createInternalAccountingRoutes(deps.db, accountingService, deps.env.ENCRYPTION_KEY, crmStore));
  app.route('/api/v1/auth', createInternalLogRetentionRoutes(logRetentionService, deps.env.ENCRYPTION_KEY));
  app.route('/api/v1/auth', createInternalCampaignRoutes(campaignService, deps.env.ENCRYPTION_KEY));
  app.route('/api/v1/auth', createInternalMigrationRoutes(authService, migrationService, deps.env.ENCRYPTION_KEY));
  app.route('/api/v1/auth', createInternalNotificationRoutes(notificationService, deps.env.ENCRYPTION_KEY));
  const push = taskPush(deps.env, authStore, pmStore, deps.pushRequest);
  app.route('/api/v1/auth', pushRoutes(authService, authStore, push, deps.env.ENCRYPTION_KEY));
  app.route('/api/v1/auth', createAuthRoutes(authService, deps.env, notificationService, securityService, ownerAlerts));
  app.get('/api/v1/system/health', createRequireAuth(authService), requirePermission('workspace:manage'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required' }, 403);
    const workspaceId = c.get('auth').workspace.id;
    const [checks, heartbeat, mail] = await Promise.all([
      checkDependencies(),
      boundedCheck(async () => deps.redis?.get(WORKER_HEARTBEAT_KEY), undefined),
      boundedCheck(async () => {
        const [config, sentAt] = await Promise.all([notificationStore.getEmailConfig(workspaceId), notificationStore.lastEmailSentAt(workspaceId)]);
        return { enabled: Boolean(config?.enabled), sentAt };
      }, null),
    ]);
    c.header('Cache-Control', 'no-store');
    return c.json(
      systemHealth(
        { ...checks, postgres: { ...checks.postgres, configured: !!deps.db }, redis: { ...checks.redis, configured: !!deps.redis } },
        heartbeat,
        mail,
      ),
    );
  });
  app.route('/api/v1', createBackupRoutes(authService, backupService, platformStore));
  app.route('/api/v1', createLogManagementRoutes(authService, logRetentionService, platformStore, privacyStore));
  app.route('/api/v1', createSecurityAdminRoutes(authService, securityService, deps.env));
  app.route('/api/v1', createMemberRoutes(authService, notificationService, deps.env));
  app.route('/api/v1', createPmRoutes(authService, pmStore, webhookDispatcher, push));
  app.route('/api/v1', financeRoutes(authService, billingStore.finance, crmStore));
  app.route('/api/v1', createCrmRoutes(authService, crmStore, webhookDispatcher, storageService, billingStore, onAutomationEvent, portalService));
  app.route(
    '/api/v1',
    createBillingRoutes(
      authService,
      engagementStore,
      billingStore,
      pdfService,
      deps.env,
      paymentService,
      notificationService,
      webhookDispatcher,
      storageService,
      statementService,
      crmStore,
      taxReviews,
    ),
  );
  app.route(
    '/api/v1',
    createPaymentRoutes(authService, paymentService, pdfService, deps.env, sample ? undefined : notificationService, webhookDispatcher, crmStore),
  );
  app.route('/api/v1', createEngagementRoutes(authService, engagementStore, pdfService, deps.env, notificationService, webhookDispatcher, crmStore));
  app.route('/api/v1', createNotificationRoutes(authService, notificationService));
  app.route('/api/v1', createCampaignRoutes(authService, campaignService));
  app.route(
    '/api/v1',
    createHelpdeskRoutes(authService, helpdeskStore, notificationService, webhookDispatcher, onAutomationEvent, deps.helpdeskQueueDispatcher, crmStore),
  );
  app.route(
    '/api/v1/editor-drafts',
    editorDraftRoutes(
      authService,
      deps.db ? new DrizzleEditorDraftStore(deps.db) : new MemoryEditorDraftStore(),
      billingStore,
      engagementStore,
      crmStore,
      inbox,
    ),
  );
  app.route('/api/v1/conversations', createConversationRoutes(authService, inbox, inboxTransaction));
  app.route('/api/v1', createAutomationRoutes(authService, automationService));
  app.route('/api/v1', createCustomCodeRoutes(authService, authStore, deps.env));
  const bankStatements = new BankStatementService(accountingStore);
  const settlements = new SettlementService(
    deps.db ? new DrizzleSettlementStore(deps.db) : new MemorySettlementStore(paymentRepo, accountingStore),
    bankStatements,
  );
  const planning = new Planning(planningStore);
  app.route(
    '/api/v1',
    createAccountingRoutes(authService, accountingService, platformStore, bankStatements, settlements, taxReviews, planning, clientStatements),
  );
  app.route('/api/v1', createReportRoutes(authService, reportService, pdfService, savedReports, pmStore, reportDelivery));
  app.route(
    '/api/v1',
    createDashboardRoutes(
      authService,
      dashboardService,
      new DashboardLayoutService(authStore, savedReports, pmStore),
      new DashboardGoalsService(authStore, billingStore, paymentService, crmStore, pmStore, planning),
    ),
  );
  app.route('/api/v1', createStaffPortalManagementRoutes(authService, portalService, engagementStore, pmStore, deps.env, platformStore, reviews));

  app.notFound(c => c.json({ error: 'Not found', path: c.req.path }, 404));

  return app;
}
