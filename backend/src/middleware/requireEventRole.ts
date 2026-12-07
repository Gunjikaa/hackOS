import { Request, Response, NextFunction } from 'express';
import { EventMemberStatus, EventRole } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { AppError } from './errorHandler.js';

export interface EventContext {
  id: string;
  ownerId: string;
  slug: string;
  name: string;
}

export interface EventMembershipContext {
  id: string;
  eventId: string;
  userId: string;
  role: EventRole;
  status: EventMemberStatus;
}

declare global {
  namespace Express {
    interface Request {
      event?: EventContext;
      eventMember?: EventMembershipContext;
    }
  }
}

export interface RequireEventRoleOptions {
  paramName?: string;
}

const eventIdSchema = z.string().uuid();

/**
 * Verifies that a user holds an ACTIVE membership with one of the permitted roles
 * for a given event. Reusable by middleware and non-:eventId service flows.
 */
export async function verifyEventMembership(
  userId: string,
  eventId: string,
  allowedRoles: readonly EventRole[]
): Promise<{ event: EventContext; eventMember: EventMembershipContext }> {
  const parsedEventId = eventIdSchema.safeParse(eventId);
  if (!parsedEventId.success) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'Invalid event ID.',
    });
  }

  // Fail closed if no roles are explicitly permitted
  if (allowedRoles.length === 0) {
    throw new AppError({
      code: 'FORBIDDEN',
      statusCode: 403,
      message: 'You do not have permission.',
    });
  }

  // EventMember is the sole source of truth for authorization; Event.ownerId
  // never bypasses membership or status checks.
  const event = await prisma.event.findUnique({
    where: { id: parsedEventId.data },
    select: {
      id: true,
      ownerId: true,
      slug: true,
      name: true,
      members: {
        where: { userId },
        select: {
          id: true,
          eventId: true,
          userId: true,
          role: true,
          status: true,
        },
        take: 1,
      },
    },
  });

  if (!event) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: 'Event not found.',
    });
  }

  const member = event.members[0];
  if (!member) {
    throw new AppError({
      code: 'FORBIDDEN',
      statusCode: 403,
      message: 'You do not have access to this event.',
    });
  }

  if (member.status !== EventMemberStatus.ACTIVE) {
    throw new AppError({
      code: 'FORBIDDEN',
      statusCode: 403,
      message: 'Your membership for this event is not active.',
    });
  }

  if (!allowedRoles.includes(member.role)) {
    throw new AppError({
      code: 'FORBIDDEN',
      statusCode: 403,
      message: 'You do not have permission.',
    });
  }

  return {
    event: {
      id: event.id,
      ownerId: event.ownerId,
      slug: event.slug,
      name: event.name,
    },
    eventMember: member,
  };
}

/**
 * Express middleware enforcing event-scoped membership and role permissions.
 * Expects req.user to be populated (typically via requireAuth).
 */
export function requireEventRole(
  allowedRoles: readonly EventRole[],
  options?: RequireEventRoleOptions
) {
  const paramName = options?.paramName ?? 'eventId';

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.id) {
        throw new AppError({
          code: 'UNAUTHENTICATED',
          statusCode: 401,
          message: 'Authentication required.',
        });
      }

      const rawParam = req.params[paramName];
      const eventId = typeof rawParam === 'string' ? rawParam : '';

      const { event, eventMember } = await verifyEventMembership(
        req.user.id,
        eventId,
        allowedRoles
      );

      req.event = event;
      req.eventMember = eventMember;
      next();
    } catch (error) {
      next(error);
    }
  };
}
