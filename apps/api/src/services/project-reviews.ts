import { createHash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { projectReviewVersions } from '@crm-studio/db';
import {
  normalizePortalPermissions,
  normalizeProjectPortalVisibility,
  type ContactDto,
  type PortalSessionPayload,
  type ProjectReviewDto,
  type ProjectReviewsPayload,
  type projectReviewSchema,
  type reviewCommentSchema,
  type reviewDecisionSchema,
} from '@crm-studio/shared';
import { sha256Hex } from '../lib/crypto.js';
import type { CrmStore } from './crm-store.js';
import { EngagementError } from './engagement-store.js';
import type { PmStore } from './pm-store.js';
import type { StorageService } from './storage-service.js';

export type ReviewVersion = typeof projectReviewVersions.$inferSelect;
export type ReviewContact = Pick<ContactDto, 'id' | 'firstName' | 'lastName' | 'email' | 'portalEnabled' | 'portalPermissions'>;
interface ReviewState {
  customerId: string;
  visibility: Record<string, boolean>;
  people: ReviewContact[];
  milestones: Array<{ id: string }>;
  versions: ReviewVersion[];
}
export type ReviewAction<T> = (state: ReviewState) => { result: T; save?: ReviewVersion; completion?: Date | null };

type Actor = { workspaceId: string; projectId: string } & ({ staffId: string; portal?: never } | { portal: PortalSessionPayload; staffId?: never });
const missing = () => new EngagementError(404, 'REVIEW_NOT_FOUND', 'Review or project not found.');
const conflict = () => new EngagementError(409, 'REVIEW_CHANGED', 'This version was replaced or already decided. Refresh to see the latest review.');
const denied = () => new EngagementError(403, 'REVIEW_FORBIDDEN', 'The assigned contact needs active project, document and approval access.');
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const reviewIdentity = (person: Pick<ReviewContact, 'id' | 'email'>) => sha256Hex(person.id + '|' + person.email.trim().toLowerCase());
const display = (person: ReviewContact) => [person.firstName, person.lastName].join(' ').trim() || person.email;
function eligible(person: ReviewContact) {
  const p = normalizePortalPermissions(person.portalPermissions);
  return person.portalEnabled && p.projects && p.documents && p.approvals;
}

interface Scope extends ReviewState {
  current: Map<string, ReviewVersion>;
  canComment: boolean;
  showComments: boolean;
}
function view(v: ReviewVersion, scope: Scope, client: boolean): ProjectReviewDto {
  const current = scope.current.get(v.milestoneId)?.id === v.id;
  const person = scope.people.find(p => p.id === v.reviewerId && reviewIdentity(p) === v.reviewerHash);
  return {
    id: v.id,
    milestoneId: v.milestoneId,
    version: v.version,
    current,
    name: v.name,
    sizeBytes: v.sizeBytes,
    sha256: v.sha256,
    message: v.message,
    status: v.status,
    createdAt: v.createdAt,
    decidedAt: v.decidedAt,
    decisionComment: v.decisionComment,
    comments: client ? v.comments.filter(c => scope.showComments && c.visibleToClient) : v.comments,
    downloadable: !!v.storageKey && (!client || current),
    ...(!client ? { reviewerId: v.reviewerId, reviewerName: person ? display(person) : 'Former reviewer' } : {}),
  };
}

export class ProjectReviews {
  constructor(
    private pm: PmStore,
    private crm: CrmStore,
    private storage: StorageService,
  ) {}
  private async run<T>(actor: Actor, operation: (scope: Scope) => ReturnType<ReviewAction<T>>): Promise<T> {
    const { workspaceId, projectId, portal } = actor;
    if (portal) {
      if (portal.impersonation) throw new EngagementError(403, 'IMPERSONATION_FORBIDDEN', 'Sign in directly to review a milestone.');
      const p = portal.contact.permissions;
      if (!p.projects || !p.documents || !p.approvals) throw denied();
    }
    const result = await this.pm.withProjectReviews<T>(
      workspaceId,
      projectId,
      async customerId => (await this.crm.getCustomer360(workspaceId, customerId))?.contacts ?? [],
      state => {
        const visibility = normalizeProjectPortalVisibility(state.visibility);
        if (
          !visibility.visibleInPortal ||
          !visibility.showMilestones ||
          !visibility.showFiles ||
          (portal && (portal.workspace.id !== workspaceId || portal.customer.id !== state.customerId))
        )
          throw missing();
        const reviewer = portal && state.people.find(p => p.id === portal.contact.id);
        if (portal && (!reviewer || !eligible(reviewer) || reviewer.email !== portal.contact.email)) throw denied();
        const current = new Map<string, ReviewVersion>();
        for (const v of state.versions) if (!current.has(v.milestoneId)) current.set(v.milestoneId, v);
        const assigned = (v: ReviewVersion) =>
          v.customerId === state.customerId && (!reviewer || (v.reviewerId === reviewer.id && v.reviewerHash === reviewIdentity(reviewer)));
        // Filter after selecting the head. A reassigned reviewer cannot regain access to a superseded file.
        const versions = state.versions.filter(v => assigned(v) && assigned(current.get(v.milestoneId)!));
        return operation({
          ...state,
          current,
          versions,
          showComments: visibility.showDiscussions,
          canComment: visibility.showDiscussions && visibility.allowClientComments,
        });
      },
    );
    if (result === null) throw missing();
    return result;
  }

  list(actor: Actor): Promise<ProjectReviewsPayload> {
    return this.run(actor, s => ({
      result: {
        reviews: s.versions.map(v => view(v, s, !!actor.portal)),
        ...(actor.portal ? {} : { reviewers: s.people.filter(eligible).map(p => ({ id: p.id, name: display(p), email: p.email })) }),
      },
    }));
  }

  async publish(actor: Actor, input: z.infer<typeof projectReviewSchema>, file: { bytes: Uint8Array; name: string; mimeType: string }) {
    if (!actor.staffId) throw denied();
    const { staffId, workspaceId, projectId } = actor;
    const validate = (s: Scope) => {
      if (!s.milestones.some(m => m.id === input.milestoneId)) throw missing();
      const person = s.people.find(p => p.id === input.reviewerId);
      if (!person || !eligible(person)) throw denied();
      const previous = s.current.get(input.milestoneId);
      if ((previous?.customerId === s.customerId ? previous.id : undefined) !== input.replacesId) throw conflict();
      return { person, previous };
    };
    const intended = await this.run(actor, s => ({ result: reviewIdentity(validate(s).person) }));
    const id = randomUUID();
    const storageKey = `workspaces/${workspaceId}/reviews/${randomUUID()}`;
    const sha256 = digest(file.bytes);
    await this.storage.putObject(storageKey, file.bytes, 'application/octet-stream');
    try {
      return await this.run(actor, s => {
        const { person, previous } = validate(s);
        if (reviewIdentity(person) !== intended) throw conflict();
        const save: ReviewVersion = {
          id,
          workspaceId,
          projectId,
          milestoneId: input.milestoneId,
          customerId: s.customerId,
          reviewerId: person.id,
          reviewerHash: intended,
          requestedById: staffId,
          version: (previous?.version ?? 0) + 1,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.bytes.byteLength,
          sha256,
          storageKey,
          message: input.message,
          status: 'pending',
          createdAt: new Date().toISOString(),
          decidedAt: null,
          decisionComment: '',
          comments: [],
        };
        return { result: { id, version: save.version, status: save.status }, save, completion: null };
      });
    } catch (error) {
      // Only discard a staged object on a known rejection, never after an uncertain commit.
      if (error instanceof EngagementError) await this.storage.deleteObject(storageKey);
      throw error;
    }
  }
  private find(s: Scope, id: string, requireCurrent = true) {
    const v = s.versions.find(v => v.id === id);
    if (!v) throw missing();
    if (requireCurrent && s.current.get(v.milestoneId)?.id !== v.id) throw conflict();
    return v;
  }
  async download(actor: Actor, id: string) {
    const v = await this.run(actor, s => ({ result: this.find(s, id, !!actor.portal) }));
    if (!v.storageKey?.startsWith(`workspaces/${actor.workspaceId}/reviews/`)) throw missing();
    const bytes = await this.storage.getObject(v.storageKey);
    if (!bytes || digest(bytes) !== v.sha256) throw new EngagementError(409, 'REVIEW_UNAVAILABLE', 'The original file is unavailable. Ask for a new review.');
    await this.run(actor, s => ({ result: this.find(s, id, !!actor.portal).id }));
    return { bytes, name: v.name };
  }
  comment(actor: Actor, id: string, input: z.infer<typeof reviewCommentSchema>) {
    return this.run(actor, s => {
      const v = this.find(s, id);
      if (actor.portal && !s.canComment) throw new EngagementError(403, 'COMMENTS_DISABLED', 'Client comments are disabled for this project.');
      if (v.status !== 'pending') throw conflict();
      const comments: ReviewVersion['comments'] = [
        ...v.comments,
        {
          id: randomUUID(),
          author: actor.portal ? 'reviewer' : 'staff',
          createdAt: new Date().toISOString(),
          body: input.body,
          visibleToClient: !!actor.portal || input.visibleToClient,
        },
      ];
      return { result: { ok: true }, save: { ...v, comments } };
    });
  }
  async decide(actor: Actor, id: string, input: z.infer<typeof reviewDecisionSchema>) {
    if (!actor.portal) throw denied();
    // Do object I/O outside the lock, then recheck the whole request inside the write transaction.
    await this.download(actor, id);
    return this.run(actor, s => {
      const v = this.find(s, id);
      if (v.status !== 'pending' || v.version !== input.version) throw conflict();
      const now = new Date();
      const status = input.decision === 'approve' ? 'approved' : 'changes_requested';
      return {
        result: { status, version: v.version },
        save: { ...v, status, decidedAt: now.toISOString(), decisionComment: input.comment },
        completion: status === 'approved' ? now : null,
      };
    });
  }
}
