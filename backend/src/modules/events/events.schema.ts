import { z } from 'zod';
import { EventMemberStatus, EventRole } from '@prisma/client';

export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isValidIanaTimeZone(value: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const createEventSchema = z.object({
  name: z
    .string({ required_error: 'Event name is required' })
    .trim()
    .min(3, 'Event name must be at least 3 characters')
    .max(120, 'Event name cannot exceed 120 characters'),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(
      z
        .string()
        .min(3, 'Slug must be at least 3 characters')
        .max(80, 'Slug cannot exceed 80 characters')
        .regex(
          SLUG_REGEX,
          'Slug must contain only lowercase letters, numbers, and single hyphens'
        )
    )
    .optional(),
  description: z
    .string()
    .trim()
    .max(5000, 'Description cannot exceed 5000 characters')
    .optional(),
  timezone: z
    .string()
    .trim()
    .min(1, 'Timezone cannot be empty')
    .max(64, 'Timezone cannot exceed 64 characters')
    .refine(isValidIanaTimeZone, 'Invalid IANA timezone')
    .default('UTC'),
});

export type CreateEventInput = z.infer<typeof createEventSchema>;

export interface CreatedEventResult {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  description: string | null;
  timezone: string;
  createdAt: Date;
  updatedAt: Date;
  membership: {
    id: string;
    role: EventRole;
    status: EventMemberStatus;
  };
}
