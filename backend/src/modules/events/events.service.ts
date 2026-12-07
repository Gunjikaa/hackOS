import crypto from 'node:crypto';
import { EventMemberStatus, EventRole, EventStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/db.js';
import { AppError } from '../../middleware/errorHandler.js';
import { recordAuditLog } from '../audit/audit.service.js';
import {
  CreateEventInput,
  CreatedEventResult,
  EventDetailResult,
  ListPublicEventsQuery,
  PublicEventListResult,
  SLUG_REGEX,
  UpdateEventInput,
} from './events.schema.js';

function slugifyEventName(name: string): string {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
    .replace(/-+$/g, '');

  if (normalized.length >= 3) {
    return normalized;
  }

  // Ensure generated slugs always meet minimum length requirements
  const suffix = crypto.randomBytes(3).toString('hex');
  return normalized.length > 0 ? `${normalized}-${suffix}` : `event-${suffix}`;
}

async function resolveUniqueSlug(
  tx: Prisma.TransactionClient,
  name: string,
  explicitSlug?: string
): Promise<string> {
  if (explicitSlug !== undefined) {
    const existing = await tx.event.findUnique({
      where: { slug: explicitSlug },
      select: { id: true },
    });
    if (existing) {
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'An event with this slug already exists.',
      });
    }
    return explicitSlug;
  }

  const baseSlug = slugifyEventName(name);
  let candidate = baseSlug;

  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await tx.event.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing && SLUG_REGEX.test(candidate)) {
      return candidate;
    }
    const suffix = crypto.randomBytes(3).toString('hex');
    candidate = `${baseSlug.slice(0, 72).replace(/-+$/g, '')}-${suffix}`;
  }

  throw new AppError({
    code: 'CONFLICT',
    statusCode: 409,
    message: 'Unable to allocate a unique event slug. Please provide one explicitly.',
  });
}

export async function createEvent(
  actorUserId: string,
  input: CreateEventInput
): Promise<CreatedEventResult> {
  const { name, slug: explicitSlug, description, timezone, approvalMode } = input;

  try {
    return await prisma.$transaction(async (tx) => {
      const slug = await resolveUniqueSlug(tx, name, explicitSlug);

      const event = await tx.event.create({
        data: {
          ownerId: actorUserId,
          name,
          slug,
          description: description ?? null,
          timezone,
          approvalMode,
        },
      });

      const membership = await tx.eventMember.create({
        data: {
          eventId: event.id,
          userId: actorUserId,
          role: EventRole.ORGANIZER,
          status: EventMemberStatus.ACTIVE,
        },
      });

      await recordAuditLog(tx, {
        eventId: event.id,
        actorUserId,
        action: 'EVENT_CREATED',
        entityType: 'Event',
        entityId: event.id,
        metadata: {
          eventSlug: event.slug,
          eventName: event.name,
          timezone: event.timezone,
          approvalMode: event.approvalMode,
        },
      });

      return {
        id: event.id,
        ownerId: event.ownerId,
        name: event.name,
        slug: event.slug,
        description: event.description,
        timezone: event.timezone,
        status: event.status,
        approvalMode: event.approvalMode,
        publishedAt: event.publishedAt,
        createdAt: event.createdAt,
        updatedAt: event.updatedAt,
        membership: {
          id: membership.id,
          role: membership.role,
          status: membership.status,
        },
      };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'An event with this slug already exists.',
      });
    }
    throw error;
  }
}

export async function listPublicEvents(
  query: ListPublicEventsQuery
): Promise<PublicEventListResult> {
  const { page, limit, search } = query;
  const skip = (page - 1) * limit;

  const where: Prisma.EventWhereInput = {
    status: EventStatus.PUBLISHED,
    ...(search
      ? {
          name: {
            contains: search,
            mode: 'insensitive',
          },
        }
      : {}),
  };

  const [items, total] = await prisma.$transaction([
    prisma.event.findMany({
      where,
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        timezone: true,
        status: true,
        publishedAt: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: limit,
    }),
    prisma.event.count({ where }),
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    },
  };
}

export async function getEventDetails(
  eventId: string,
  viewerUserId?: string
): Promise<EventDetailResult> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      timezone: true,
      status: true,
      approvalMode: true,
      publishedAt: true,
      createdAt: true,
      updatedAt: true,
      ...(viewerUserId
        ? {
            members: {
              where: {
                userId: viewerUserId,
                status: EventMemberStatus.ACTIVE,
              },
              select: {
                id: true,
                role: true,
                status: true,
              },
              take: 1,
            },
          }
        : {}),
    },
  });

  if (!event) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: 'Event not found.',
    });
  }

  const activeMember = 'members' in event ? event.members[0] : undefined;

  // Non-public events (DRAFT, ARCHIVED) are hidden from everyone except active members
  if (event.status !== EventStatus.PUBLISHED && !activeMember) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: 'Event not found.',
    });
  }

  return {
    id: event.id,
    name: event.name,
    slug: event.slug,
    description: event.description,
    timezone: event.timezone,
    status: event.status,
    approvalMode: event.approvalMode,
    publishedAt: event.publishedAt,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    ...(activeMember ? { membership: activeMember } : {}),
  };
}

export async function updateEvent(
  eventId: string,
  actorUserId: string,
  input: UpdateEventInput
): Promise<EventDetailResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.event.findUnique({
        where: { id: eventId },
        select: { id: true, slug: true },
      });

      if (!existing) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: 'Event not found.',
        });
      }

      if (input.slug !== undefined && input.slug !== existing.slug) {
        const slugTaken = await tx.event.findUnique({
          where: { slug: input.slug },
          select: { id: true },
        });
        if (slugTaken) {
          throw new AppError({
            code: 'CONFLICT',
            statusCode: 409,
            message: 'An event with this slug already exists.',
          });
        }
      }

      const data: Prisma.EventUpdateInput = {};
      const updatedFields: string[] = [];

      if (input.name !== undefined) {
        data.name = input.name;
        updatedFields.push('name');
      }
      if (input.slug !== undefined) {
        data.slug = input.slug;
        updatedFields.push('slug');
      }
      if (input.description !== undefined) {
        data.description = input.description;
        updatedFields.push('description');
      }
      if (input.timezone !== undefined) {
        data.timezone = input.timezone;
        updatedFields.push('timezone');
      }
      if (input.approvalMode !== undefined) {
        data.approvalMode = input.approvalMode;
        updatedFields.push('approvalMode');
      }

      const updated = await tx.event.update({
        where: { id: eventId },
        data,
        select: {
          id: true,
          name: true,
          slug: true,
          description: true,
          timezone: true,
          status: true,
          approvalMode: true,
          publishedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      await recordAuditLog(tx, {
        eventId: updated.id,
        actorUserId,
        action: 'EVENT_UPDATED',
        entityType: 'Event',
        entityId: updated.id,
        metadata: {
          eventSlug: updated.slug,
          eventName: updated.name,
          updatedFields,
        },
      });

      return updated;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'An event with this slug already exists.',
      });
    }
    throw error;
  }
}

export async function publishEvent(
  eventId: string,
  actorUserId: string
): Promise<EventDetailResult> {
  return await prisma.$transaction(async (tx) => {
    const now = new Date();

    const result = await tx.event.updateMany({
      where: {
        id: eventId,
        status: EventStatus.DRAFT,
      },
      data: {
        status: EventStatus.PUBLISHED,
        publishedAt: now,
      },
    });

    const event = await tx.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        timezone: true,
        status: true,
        approvalMode: true,
        publishedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!event) {
      throw new AppError({
        code: 'NOT_FOUND',
        statusCode: 404,
        message: 'Event not found.',
      });
    }

    if (result.count === 0) {
      if (event.status === EventStatus.ARCHIVED) {
        throw new AppError({
          code: 'CONFLICT',
          statusCode: 409,
          message: 'Archived events cannot be published.',
        });
      }
      // Already PUBLISHED — return idempotently without overwriting publishedAt
      return event;
    }

    await recordAuditLog(tx, {
      eventId: event.id,
      actorUserId,
      action: 'EVENT_PUBLISHED',
      entityType: 'Event',
      entityId: event.id,
      metadata: {
        eventSlug: event.slug,
        eventName: event.name,
        publishedAt: event.publishedAt?.toISOString() ?? now.toISOString(),
      },
    });

    return event;
  });
}
