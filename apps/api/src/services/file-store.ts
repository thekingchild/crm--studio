import { randomUUID } from 'node:crypto';
import { and, desc, eq, files, type DbClient } from '@crm-studio/db';

export interface UploadedFileDto {
  id: string;
  workspaceId: string;
  projectId: string | null;
  taskId: string | null;
  uploadedById: string | null;
  name: string;
  mimeType: string;
  sizeBytes: number;
  storageDriver: string;
  storageKey: string;
  downloadUrl: string;
  createdAt: string;
}

export interface CreateFileRecordInput {
  workspaceId: string;
  projectId?: string | null;
  taskId?: string | null;
  uploadedById?: string | null;
  name: string;
  mimeType: string;
  sizeBytes: number;
  storageDriver: string;
  storageKey: string;
}

export interface FileStore {
  listFiles(workspaceId: string, filters?: { projectId?: string; taskId?: string }): Promise<UploadedFileDto[]>;
  getFile(workspaceId: string, fileId: string): Promise<UploadedFileDto | null>;
  createFile(input: CreateFileRecordInput): Promise<UploadedFileDto>;
  deleteFile(workspaceId: string, fileId: string): Promise<UploadedFileDto | null>;
}

function isUuid(v: string | null | undefined): boolean {
  return Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
}

function withDownloadUrl(row: Omit<UploadedFileDto, 'downloadUrl'>): UploadedFileDto {
  return {
    ...row,
    downloadUrl: `/api/v1/files/${row.id}/download`,
  };
}

export class MemoryFileStore implements FileStore {
  private readonly records = new Map<string, UploadedFileDto>();

  async listFiles(workspaceId: string, filters?: { projectId?: string; taskId?: string }): Promise<UploadedFileDto[]> {
    return [...this.records.values()]
      .filter(
        f => f.workspaceId === workspaceId && (!filters?.projectId || f.projectId === filters.projectId) && (!filters?.taskId || f.taskId === filters.taskId),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getFile(workspaceId: string, fileId: string): Promise<UploadedFileDto | null> {
    const f = this.records.get(fileId);
    return f && f.workspaceId === workspaceId ? f : null;
  }

  async createFile(input: CreateFileRecordInput): Promise<UploadedFileDto> {
    const id = randomUUID();
    const dto = withDownloadUrl({
      id,
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      uploadedById: input.uploadedById ?? null,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      storageDriver: input.storageDriver,
      storageKey: input.storageKey,
      createdAt: new Date().toISOString(),
    });
    this.records.set(id, dto);
    return dto;
  }

  async deleteFile(workspaceId: string, fileId: string): Promise<UploadedFileDto | null> {
    const found = this.records.get(fileId);
    if (!found || found.workspaceId !== workspaceId) return null;
    this.records.delete(fileId);
    return found;
  }
}

export class DrizzleFileStore implements FileStore {
  constructor(private readonly db: DbClient) {}

  private toDto(row: typeof files.$inferSelect): UploadedFileDto {
    return withDownloadUrl({
      id: row.id,
      workspaceId: row.workspaceId,
      projectId: row.projectId ?? null,
      taskId: row.taskId ?? null,
      uploadedById: row.uploadedById ?? null,
      name: row.name,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      storageDriver: row.storageDriver,
      storageKey: row.storageKey,
      createdAt: row.createdAt.toISOString(),
    });
  }

  async listFiles(workspaceId: string, filters?: { projectId?: string; taskId?: string }): Promise<UploadedFileDto[]> {
    const conds = [eq(files.workspaceId, workspaceId)];
    if (filters?.projectId && isUuid(filters.projectId)) conds.push(eq(files.projectId, filters.projectId));
    if (filters?.taskId && isUuid(filters.taskId)) conds.push(eq(files.taskId, filters.taskId));
    const rows = await this.db
      .select()
      .from(files)
      .where(and(...conds))
      .orderBy(desc(files.createdAt));
    return rows.map(r => this.toDto(r));
  }

  async getFile(workspaceId: string, fileId: string): Promise<UploadedFileDto | null> {
    if (!isUuid(fileId)) return null;
    const [row] = await this.db
      .select()
      .from(files)
      .where(and(eq(files.workspaceId, workspaceId), eq(files.id, fileId)))
      .limit(1);
    return row ? this.toDto(row) : null;
  }

  async createFile(input: CreateFileRecordInput): Promise<UploadedFileDto> {
    const [row] = await this.db
      .insert(files)
      .values({
        workspaceId: input.workspaceId,
        projectId: isUuid(input.projectId) ? input.projectId : null,
        taskId: isUuid(input.taskId) ? input.taskId : null,
        uploadedById: isUuid(input.uploadedById) ? input.uploadedById : null,
        name: input.name,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        storageDriver: input.storageDriver,
        storageKey: input.storageKey,
      })
      .returning();
    return this.toDto(row!);
  }

  async deleteFile(workspaceId: string, fileId: string): Promise<UploadedFileDto | null> {
    if (!isUuid(fileId)) return null;
    const [row] = await this.db
      .delete(files)
      .where(and(eq(files.workspaceId, workspaceId), eq(files.id, fileId)))
      .returning();
    return row ? this.toDto(row) : null;
  }
}
