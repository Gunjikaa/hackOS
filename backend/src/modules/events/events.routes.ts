import { Router } from 'express';
import { requireAuth } from '../../middleware/requireAuth.js';
import {
  createEventController,
  listPublicEventsController,
} from './events.controller.js';

export const eventsRouter = Router();

eventsRouter.get('/', listPublicEventsController);
eventsRouter.post('/', requireAuth, createEventController);
