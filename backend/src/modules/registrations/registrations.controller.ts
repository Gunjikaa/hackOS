import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../middleware/errorHandler.js';
import {
  eventIdParamSchema,
  listEventMembersQuerySchema,
  listEventRegistrationsQuerySchema,
  registrationIdParamSchema,
  reviewRegistrationSchema,
} from './registrations.schema.js';
import {
  listEventMembers,
  listEventRegistrations,
  registerForEvent,
  reviewRegistrationStatus,
} from './registrations.service.js';

export async function registerForEventController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        statusCode: 401,
        message: 'Authentication required.',
      });
    }

    const parsedParams = eventIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'Invalid event ID.',
      });
    }

    const result = await registerForEvent(parsedParams.data.eventId, req.user.id);

    res.status(201).json({
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function listEventRegistrationsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id || !req.event?.id) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        statusCode: 401,
        message: 'Authentication required.',
      });
    }

    const validatedQuery = listEventRegistrationsQuerySchema.parse(req.query);
    const result = await listEventRegistrations(req.event.id, validatedQuery);

    res.status(200).json({
      data: result.items,
      pagination: result.pagination,
    });
  } catch (error) {
    next(error);
  }
}

export async function reviewRegistrationController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        statusCode: 401,
        message: 'Authentication required.',
      });
    }

    const parsedParams = registrationIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'Invalid registration ID.',
      });
    }

    const validatedInput = reviewRegistrationSchema.parse(req.body);
    const result = await reviewRegistrationStatus(
      parsedParams.data.registrationId,
      req.user.id,
      validatedInput
    );

    res.status(200).json({
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function listEventMembersController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id || !req.event?.id) {
      throw new AppError({
        code: 'UNAUTHENTICATED',
        statusCode: 401,
        message: 'Authentication required.',
      });
    }

    const validatedQuery = listEventMembersQuerySchema.parse(req.query);
    const result = await listEventMembers(req.event.id, validatedQuery);

    res.status(200).json({
      data: result.items,
      pagination: result.pagination,
    });
  } catch (error) {
    next(error);
  }
}
