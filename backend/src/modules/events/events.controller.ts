import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../middleware/errorHandler.js';
import { createEventSchema, listPublicEventsQuerySchema } from './events.schema.js';
import { createEvent, listPublicEvents } from './events.service.js';

export async function listPublicEventsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const validatedQuery = listPublicEventsQuerySchema.parse(req.query);
    const result = await listPublicEvents(validatedQuery);

    res.status(200).json({
      data: result.items,
      pagination: result.pagination,
    });
  } catch (error) {
    next(error);
  }
}

export async function createEventController(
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

    const validatedInput = createEventSchema.parse(req.body);
    const createdEvent = await createEvent(req.user.id, validatedInput);

    res.status(201).json({
      data: createdEvent,
    });
  } catch (error) {
    next(error);
  }
}
