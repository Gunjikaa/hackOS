import { Prisma, PrismaClient } from '@prisma/client';

export type AuditDbClient = PrismaClient | Prisma.TransactionClient;

export interface CreateAuditLogInput {
  eventId?: string | null;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonObject;
}

/**
 * Appends an immutable audit log entry.
 * Only exposes creation — existing audit records must never be modified or deleted
 * by ordinary application operations.
 */
export async function recordAuditLog(
  db: AuditDbClient,
  input: CreateAuditLogInput
): Promise<void> {
  await db.auditLog.create({
    data: {
      eventId: input.eventId ?? null,
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      metadata: input.metadata ?? {},
    },
  });
}
