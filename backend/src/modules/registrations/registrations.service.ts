import {
  EventApprovalMode,
  EventMemberStatus,
  EventRole,
  EventStatus,
  Prisma,
  RegistrationStatus,
} from '@prisma/client';
import { prisma } from '../../lib/db.js';
import { AppError } from '../../middleware/errorHandler.js';
import { verifyEventMembership } from '../../middleware/requireEventRole.js';
import { recordAuditLog } from '../audit/audit.service.js';
import {
  EventMemberListResult,
  ListEventMembersQuery,
  ListEventRegistrationsQuery,
  OrganizerRegistrationListResult,
  RegistrationWithMembershipResult,
  ReviewRegistrationInput,
} from './registrations.schema.js';

export async function registerForEvent(
  eventId: string,
  actorUserId: string
): Promise<RegistrationWithMembershipResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const event = await tx.event.findUnique({
        where: { id: eventId },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          approvalMode: true,
        },
      });

      if (!event) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: 'Event not found.',
        });
      }

      const existingMembership = await tx.eventMember.findUnique({
        where: {
          eventId_userId: {
            eventId,
            userId: actorUserId,
          },
        },
        select: {
          id: true,
          role: true,
          status: true,
        },
      });

      if (event.status !== EventStatus.PUBLISHED) {
        if (
          event.status === EventStatus.DRAFT &&
          (!existingMembership || existingMembership.status !== EventMemberStatus.ACTIVE)
        ) {
          throw new AppError({
            code: 'NOT_FOUND',
            statusCode: 404,
            message: 'Event not found.',
          });
        }

        throw new AppError({
          code: 'CONFLICT',
          statusCode: 409,
          message: 'Registrations are only open for published events.',
        });
      }

      // Enforce ADR-012: a user cannot register as participant if they already hold
      // any membership/role (e.g. ORGANIZER, JUDGE, PARTICIPANT) in this event.
      if (existingMembership) {
        throw new AppError({
          code: 'CONFLICT',
          statusCode: 409,
          message: 'You already have an existing membership in this event.',
        });
      }

      const existingRegistration = await tx.registration.findUnique({
        where: {
          eventId_userId: {
            eventId,
            userId: actorUserId,
          },
        },
        select: { id: true },
      });

      if (existingRegistration) {
        throw new AppError({
          code: 'CONFLICT',
          statusCode: 409,
          message: 'You have already registered for this event.',
        });
      }

      const now = new Date();
      const isAutoApproved = event.approvalMode === EventApprovalMode.AUTO;

      const registration = await tx.registration.create({
        data: {
          eventId,
          userId: actorUserId,
          status: isAutoApproved
            ? RegistrationStatus.APPROVED
            : RegistrationStatus.PENDING,
          reviewedAt: isAutoApproved ? now : null,
          reviewedBy: null,
        },
        select: {
          id: true,
          eventId: true,
          userId: true,
          status: true,
          registeredAt: true,
          reviewedAt: true,
          reviewedBy: true,
        },
      });

      let membership: RegistrationWithMembershipResult['membership'] = null;
      if (isAutoApproved) {
        membership = await tx.eventMember.create({
          data: {
            eventId,
            userId: actorUserId,
            role: EventRole.PARTICIPANT,
            status: EventMemberStatus.ACTIVE,
          },
          select: {
            id: true,
            eventId: true,
            userId: true,
            role: true,
            status: true,
            createdAt: true,
          },
        });
      }

      await recordAuditLog(tx, {
        eventId: event.id,
        actorUserId,
        action: 'REGISTRATION_SUBMITTED',
        entityType: 'Registration',
        entityId: registration.id,
        metadata: {
          eventSlug: event.slug,
          eventName: event.name,
          approvalMode: event.approvalMode,
          registrationStatus: registration.status,
        },
      });

      return { registration, membership };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'You have already registered for this event.',
      });
    }
    throw error;
  }
}

export async function listEventRegistrations(
  eventId: string,
  query: ListEventRegistrationsQuery
): Promise<OrganizerRegistrationListResult> {
  const { page, limit, status } = query;
  const skip = (page - 1) * limit;

  const where: Prisma.RegistrationWhereInput = {
    eventId,
    ...(status ? { status } : {}),
  };

  const [rows, total] = await prisma.$transaction([
    prisma.registration.findMany({
      where,
      select: {
        id: true,
        eventId: true,
        userId: true,
        status: true,
        registeredAt: true,
        reviewedAt: true,
        reviewedBy: true,
        user: {
          select: {
            id: true,
            email: true,
            profile: {
              select: {
                displayName: true,
                collegeName: true,
              },
            },
          },
        },
      },
      orderBy: [{ registeredAt: 'desc' }, { id: 'desc' }],
      skip,
      take: limit,
    }),
    prisma.registration.count({ where }),
  ]);

  const items = rows.map((row) => ({
    id: row.id,
    eventId: row.eventId,
    userId: row.userId,
    status: row.status,
    registeredAt: row.registeredAt,
    reviewedAt: row.reviewedAt,
    reviewedBy: row.reviewedBy,
    applicant: {
      id: row.user.id,
      email: row.user.email,
      displayName: row.user.profile?.displayName ?? '',
      collegeName: row.user.profile?.collegeName ?? null,
    },
  }));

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

export async function reviewRegistrationStatus(
  registrationId: string,
  actorUserId: string,
  input: ReviewRegistrationInput
): Promise<RegistrationWithMembershipResult> {
  const target = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      eventId: true,
      userId: true,
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
  });

  if (!target) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: 'Registration not found.',
    });
  }

  // Enforce event-scoped ORGANIZER authorization via shared helper
  await verifyEventMembership(actorUserId, target.eventId, [EventRole.ORGANIZER]);

  try {
    return await prisma.$transaction(async (tx) => {
      const now = new Date();

      const updatedCount = await tx.registration.updateMany({
        where: {
          id: registrationId,
          status: RegistrationStatus.PENDING,
        },
        data: {
          status: input.status,
          reviewedAt: now,
          reviewedBy: actorUserId,
        },
      });

      if (updatedCount.count === 0) {
        throw new AppError({
          code: 'CONFLICT',
          statusCode: 409,
          message: 'Only pending registrations can be reviewed.',
        });
      }

      const registration = await tx.registration.findUniqueOrThrow({
        where: { id: registrationId },
        select: {
          id: true,
          eventId: true,
          userId: true,
          status: true,
          registeredAt: true,
          reviewedAt: true,
          reviewedBy: true,
        },
      });

      let membership: RegistrationWithMembershipResult['membership'] = null;

      if (input.status === RegistrationStatus.APPROVED) {
        const existingMember = await tx.eventMember.findUnique({
          where: {
            eventId_userId: {
              eventId: target.eventId,
              userId: target.userId,
            },
          },
          select: { id: true },
        });

        if (existingMember) {
          throw new AppError({
            code: 'CONFLICT',
            statusCode: 409,
            message: 'User already has an existing membership in this event.',
          });
        }

        membership = await tx.eventMember.create({
          data: {
            eventId: target.eventId,
            userId: target.userId,
            role: EventRole.PARTICIPANT,
            status: EventMemberStatus.ACTIVE,
          },
          select: {
            id: true,
            eventId: true,
            userId: true,
            role: true,
            status: true,
            createdAt: true,
          },
        });
      }

      await recordAuditLog(tx, {
        eventId: target.event.id,
        actorUserId,
        action:
          input.status === RegistrationStatus.APPROVED
            ? 'REGISTRATION_APPROVED'
            : 'REGISTRATION_REJECTED',
        entityType: 'Registration',
        entityId: registration.id,
        metadata: {
          eventSlug: target.event.slug,
          eventName: target.event.name,
          applicantUserId: target.userId,
          status: registration.status,
        },
      });

      return { registration, membership };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'User already has an existing membership in this event.',
      });
    }
    throw error;
  }
}

export async function listEventMembers(
  eventId: string,
  query: ListEventMembersQuery
): Promise<EventMemberListResult> {
  const { page, limit, role, status } = query;
  const skip = (page - 1) * limit;

  const where: Prisma.EventMemberWhereInput = {
    eventId,
    ...(role ? { role } : {}),
    ...(status ? { status } : {}),
  };

  const [rows, total] = await prisma.$transaction([
    prisma.eventMember.findMany({
      where,
      select: {
        id: true,
        eventId: true,
        userId: true,
        role: true,
        status: true,
        createdAt: true,
        user: {
          select: {
            id: true,
            email: true,
            profile: {
              select: {
                displayName: true,
                collegeName: true,
              },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: limit,
    }),
    prisma.eventMember.count({ where }),
  ]);

  const items = rows.map((row) => ({
    id: row.id,
    eventId: row.eventId,
    userId: row.userId,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
    user: {
      id: row.user.id,
      email: row.user.email,
      displayName: row.user.profile?.displayName ?? '',
      collegeName: row.user.profile?.collegeName ?? null,
    },
  }));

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
