import { z } from "zod";
import {
  CONFIRMATION_SOURCES,
  DOMAIN_LIMITS,
  INTAKE_EVENT_STATUSES,
  SUPPORTED_LOCALES,
  UNIT_SYSTEMS,
  USER_ROLES,
} from "../config/constants";

const TIME_OF_DAY_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS_OF_WEEK_REGEX = /^[1-7](,[1-7])*$/;

export const createUserSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(DOMAIN_LIMITS.MIN_PASSWORD_LENGTH),
  fullName: z.string().trim().min(2).max(DOMAIN_LIMITS.MAX_FULL_NAME_LENGTH),
  role: z.enum(USER_ROLES).default("PATIENT"),
  locale: z.enum(SUPPORTED_LOCALES).default("uk"),
  timezone: z.string().trim().min(2).default("Europe/Kyiv"),
  unitSystem: z.enum(UNIT_SYSTEMS).default("METRIC"),
});

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(DOMAIN_LIMITS.MAX_FULL_NAME_LENGTH).optional(),
  locale: z.enum(SUPPORTED_LOCALES).optional(),
  timezone: z.string().trim().min(2).optional(),
  unitSystem: z.enum(UNIT_SYSTEMS).optional(),
});

export const createDeviceSchema = z.object({
  serialNumber: z.string().trim().min(3).max(64),
  ownerId: z.string().uuid(),
  firmwareVersion: z.string().trim().min(1).max(32).default("1.0.0"),
  rtcBatteryOk: z.boolean().default(true),
});

export const createCompartmentSchema = z.object({
  deviceId: z.string().uuid(),
  slotCode: z.string().trim().min(1).max(DOMAIN_LIMITS.MAX_SLOT_CODE_LENGTH),
  medicationName: z.string().trim().min(1).max(DOMAIN_LIMITS.MAX_MEDICATION_NAME_LENGTH),
  dosageMg: z.number().min(DOMAIN_LIMITS.MIN_DOSAGE_MG).max(DOMAIN_LIMITS.MAX_DOSAGE_MG),
  tareMassGrams: z.number().min(0).default(0),
});

export const createScheduleSchema = z.object({
  patientId: z.string().uuid(),
  compartmentId: z.string().uuid(),
  timeOfDay: z.string().regex(TIME_OF_DAY_REGEX, "Expected HH:MM in 24-hour format"),
  daysOfWeek: z.string().regex(DAYS_OF_WEEK_REGEX, "Expected comma-separated days 1..7"),
  gracePeriodMinutes: z
    .number()
    .int()
    .min(DOMAIN_LIMITS.MIN_GRACE_PERIOD_MINUTES)
    .max(DOMAIN_LIMITS.MAX_GRACE_PERIOD_MINUTES)
    .default(DOMAIN_LIMITS.DEFAULT_GRACE_PERIOD_MINUTES),
});

export const createIntakeEventSchema = z.object({
  scheduleId: z.string().uuid(),
  compartmentId: z.string().uuid(),
  patientId: z.string().uuid(),
  scheduledForUtc: z.string().datetime(),
  idempotencyKey: z.string().trim().min(4).max(128),
  status: z.enum(INTAKE_EVENT_STATUSES).default("SCHEDULED"),
  deviceOpenedAt: z.string().datetime().optional(),
  massDeltaGrams: z.number().optional(),
  manualConfirmedAt: z.string().datetime().optional(),
  confirmationSource: z.enum(CONFIRMATION_SOURCES).default("NONE"),
});

export const updateIntakeEventSchema = z.object({
  status: z.enum(INTAKE_EVENT_STATUSES).optional(),
  deviceOpenedAt: z.string().datetime().optional(),
  massDeltaGrams: z.number().optional(),
  manualConfirmedAt: z.string().datetime().optional(),
  confirmationSource: z.enum(CONFIRMATION_SOURCES).optional(),
});

export const createCaregiverLinkSchema = z.object({
  patientId: z.string().uuid(),
  caregiverId: z.string().uuid(),
  canEditSchedule: z.boolean().default(false),
  canViewLogs: z.boolean().default(true),
});

export const createCertificateSchema = z
  .object({
    managedByUserId: z.string().uuid().optional(),
    commonName: z.string().trim().min(3).max(128),
    fingerprintSha256: z.string().trim().length(64),
    validFrom: z.string().datetime(),
    validTo: z.string().datetime(),
    status: z.enum(["ACTIVE", "REVOKED", "EXPIRED"]).default("ACTIVE"),
  })
  .refine((data) => new Date(data.validTo) > new Date(data.validFrom), {
    message: "validTo must be later than validFrom",
    path: ["validTo"],
  });
