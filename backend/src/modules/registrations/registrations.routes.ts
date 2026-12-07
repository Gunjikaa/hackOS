import { Router } from 'express';
import { EventRole } from '@prisma/client';
import { requireAuth } from '../../middleware/requireAuth.js';
import { requireEventRole } from '../../middleware/requireEventRole.js';
import {
  listEventRegistrationsController,
  registerForEventController,
  reviewRegistrationController,
} from './registrations.controller.js';

export const eventRegistrationsRouter = Router({ mergeParams: true });

eventRegistrationsRouter.post('/', requireAuth, registerForEventController);
eventRegistrationsRouter.get(
  '/',
  requireAuth,
  requireEventRole([EventRole.ORGANIZER]),
  listEventRegistrationsController
);

export const registrationsRouter = Router();

registrationsRouter.patch(
  '/:registrationId/status',
  requireAuth,
  reviewRegistrationController
);
