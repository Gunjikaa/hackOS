import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../middleware/errorHandler.js';
import {
  createEventSchema,
  eventIdParamSchema,
  listPublicEventsQuerySchema,
  updateEventSchema,
} from './events.schema.js';
import {
  createEvent,
  getEventDetails,
  listPublicEvents,
  publishEvent,
  updateEvent,
} from './events.service.js';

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

export async function getEventDetailsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const parsedParams = eventIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'Invalid event ID.',
      });
    }

    const event = await getEventDetails(parsedParams.data.eventId, req.user?.id);

    res.status(200).json({
      data: event,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateEventController(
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

    const validatedInput = updateEventSchema.parse(req.body);
    const updatedEvent = await updateEvent(req.event.id, req.user.id, validatedInput);

    res.status(200).json({
      data: updatedEvent,
    });
  } catch (error) {
    next(error);
  }
}

export async function publishEventController(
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

    const publishedEvent = await publishEvent(req.event.id, req.user.id);

    res.status(200).json({
      data: publishedEvent,
    });
  } catch (error) {
    next(error);
  }
}
