import crypto from 'node:crypto';
import { EventMemberStatus, EventRole, EventStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/db.js';
import { AppError } from '../../middleware/errorHandler.js';
import { recordAuditLog } from '../audit/audit.service.js';
import {
  CreateEventInput,
  CreatedEventResult,
  ListPublicEventsQuery,
  PublicEventListResult,
  SLUG_REGEX,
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
  const { name, slug: explicitSlug, description, timezone } = input;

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
