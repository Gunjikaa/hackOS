import { Router } from 'express';
import { requireAuth } from '../../middleware/requireAuth.js';
import { createEventController } from './events.controller.js';

export const eventsRouter = Router();

eventsRouter.post('/', requireAuth, createEventController);
