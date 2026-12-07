import { Router } from 'express';
import { EventRole } from '@prisma/client';
import { optionalAuth, requireAuth } from '../../middleware/requireAuth.js';
import { requireEventRole } from '../../middleware/requireEventRole.js';
import {
  createEventController,
  getEventDetailsController,
  listPublicEventsController,
  publishEventController,
  updateEventController,
} from './events.controller.js';

export const eventsRouter = Router();

eventsRouter.get('/', listPublicEventsController);
eventsRouter.post('/', requireAuth, createEventController);
eventsRouter.get('/:eventId', optionalAuth, getEventDetailsController);
eventsRouter.patch(
  '/:eventId',
  requireAuth,
  requireEventRole([EventRole.ORGANIZER]),
  updateEventController
);
eventsRouter.post(
  '/:eventId/publish',
  requireAuth,
  requireEventRole([EventRole.ORGANIZER]),
  publishEventController
);
