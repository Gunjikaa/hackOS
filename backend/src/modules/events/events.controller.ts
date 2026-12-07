import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../middleware/errorHandler.js';
import { createEventSchema } from './events.schema.js';
import { createEvent } from './events.service.js';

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
