import { z } from 'zod';
import {
  EventMemberStatus,
  EventRole,
  RegistrationStatus,
} from '@prisma/client';

export const eventIdParamSchema = z.object({
  eventId: z.string().uuid('Invalid event ID'),
});

export const registrationIdParamSchema = z.object({
  registrationId: z.string().uuid('Invalid registration ID'),
});

export const listEventRegistrationsQuerySchema = z.object({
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
  status: z.nativeEnum(RegistrationStatus).optional(),
});

export type ListEventRegistrationsQuery = z.infer<
  typeof listEventRegistrationsQuerySchema
>;

export const reviewRegistrationSchema = z.object({
  status: z.enum([RegistrationStatus.APPROVED, RegistrationStatus.REJECTED]),
});

export type ReviewRegistrationInput = z.infer<typeof reviewRegistrationSchema>;

export const listEventMembersQuerySchema = z.object({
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
  role: z.nativeEnum(EventRole).optional(),
  status: z.nativeEnum(EventMemberStatus).optional(),
});

export type ListEventMembersQuery = z.infer<typeof listEventMembersQuerySchema>;

export interface RegistrationResult {
  id: string;
  eventId: string;
  userId: string;
  status: RegistrationStatus;
  registeredAt: Date;
  reviewedAt: Date | null;
  reviewedBy: string | null;
}

export interface RegistrationWithMembershipResult {
  registration: RegistrationResult;
  membership: {
    id: string;
    eventId: string;
    userId: string;
    role: EventRole;
    status: EventMemberStatus;
    createdAt: Date;
  } | null;
}

export interface OrganizerRegistrationItem extends RegistrationResult {
  applicant: {
    id: string;
    email: string;
    displayName: string;
    collegeName: string | null;
  };
}

export interface OrganizerRegistrationListResult {
  items: OrganizerRegistrationItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface EventMemberItem {
  id: string;
  eventId: string;
  userId: string;
  role: EventRole;
  status: EventMemberStatus;
  createdAt: Date;
  user: {
    id: string;
    email: string;
    displayName: string;
    collegeName: string | null;
  };
}

export interface EventMemberListResult {
  items: EventMemberItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
