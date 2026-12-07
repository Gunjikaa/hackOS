import { z } from 'zod';
import {
  EventApprovalMode,
  EventMemberStatus,
  EventRole,
  EventStatus,
} from '@prisma/client';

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
  approvalMode: z
    .nativeEnum(EventApprovalMode)
    .default(EventApprovalMode.AUTO),
});

export type CreateEventInput = z.infer<typeof createEventSchema>;

export interface CreatedEventResult {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  description: string | null;
  timezone: string;
  status: EventStatus;
  approvalMode: EventApprovalMode;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  membership: {
    id: string;
    role: EventRole;
    status: EventMemberStatus;
  };
}

export const listPublicEventsQuerySchema = z.object({
  page: z.coerce
    .number()
    .int('Page must be an integer')
    .min(1, 'Page must be at least 1')
    .default(1),
  limit: z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit cannot exceed 50')
    .default(20),
  search: z
    .string()
    .trim()
    .max(100, 'Search query cannot exceed 100 characters')
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
});

export type ListPublicEventsQuery = z.infer<typeof listPublicEventsQuerySchema>;

export interface PublicEventSummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  timezone: string;
  status: EventStatus;
  publishedAt: Date | null;
  createdAt: Date;
}

export interface PublicEventListResult {
  items: PublicEventSummary[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export const eventIdParamSchema = z.object({
  eventId: z.string().uuid('Invalid event ID'),
});

export const updateEventSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, 'Event name must be at least 3 characters')
      .max(120, 'Event name cannot exceed 120 characters')
      .optional(),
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
      .nullable()
      .optional(),
    timezone: z
      .string()
      .trim()
      .min(1, 'Timezone cannot be empty')
      .max(64, 'Timezone cannot exceed 64 characters')
      .refine(isValidIanaTimeZone, 'Invalid IANA timezone')
      .optional(),
    approvalMode: z.nativeEnum(EventApprovalMode).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.slug !== undefined ||
      data.description !== undefined ||
      data.timezone !== undefined ||
      data.approvalMode !== undefined,
    { message: 'At least one field must be provided for update' }
  );

export type UpdateEventInput = z.infer<typeof updateEventSchema>;

export interface EventDetailResult {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  timezone: string;
  status: EventStatus;
  approvalMode: EventApprovalMode;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  membership?: {
    id: string;
    role: EventRole;
    status: EventMemberStatus;
  };
}
