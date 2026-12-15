import { z } from "zod";
import {
  DOMAIN_LIMITS,
  PUBLIC_REGISTER_ROLES,
  SUPPORTED_LOCALES,
  UNIT_SYSTEMS,
  USER_ROLES,
} from "../config/constants";

const TIME_OF_DAY_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS_OF_WEEK_REGEX = /^[1-7](,[1-7])*$/;
const SHA256_HEX_REGEX = /^[a-fA-F0-9]{64}$/;

export const registerSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(DOMAIN_LIMITS.MIN_PASSWORD_LENGTH),
  fullName: z.string().trim().min(2).max(DOMAIN_LIMITS.MAX_FULL_NAME_LENGTH),
  role: z.enum(PUBLIC_REGISTER_ROLES).default("PATIENT"),
  locale: z.enum(SUPPORTED_LOCALES).default("uk"),
  timezone: z.string().trim().min(2).default("Europe/Kyiv"),
  unitSystem: z.enum(UNIT_SYSTEMS).default("METRIC"),
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const scheduleEventSchema = z.object({
  scheduleId: z.string().uuid(),
  compartmentId: z.string().uuid().optional(),
  patientId: z.string().uuid().optional(),
  slotCode: z.string().trim().min(1).max(16).optional(),
  scheduledForUtc: z.string().datetime(),
});

export const telemetrySchema = z.object({
  deviceOpenedAt: z.string().datetime(),
  massDeltaGrams: z.number().optional(),
});

export const confirmIntakeSchema = z.object({
  confirmedAt: z.string().datetime().optional(),
  source: z.enum(["BUTTON", "APP", "WEB"]),
});

export const llmSummaryRequestSchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES).default("uk"),
  userQuestion: z.string().max(400).optional(),
});

export const importSchedulesSchema = z.object({
  items: z
    .array(
      z.object({
        patientId: z.string().uuid(),
        compartmentId: z.string().uuid(),
        timeOfDay: z.string().regex(TIME_OF_DAY_REGEX),
        daysOfWeek: z.string().regex(DAYS_OF_WEEK_REGEX),
        gracePeriodMinutes: z
          .number()
          .int()
          .min(DOMAIN_LIMITS.MIN_GRACE_PERIOD_MINUTES)
          .max(DOMAIN_LIMITS.MAX_GRACE_PERIOD_MINUTES)
          .default(DOMAIN_LIMITS.DEFAULT_GRACE_PERIOD_MINUTES),
      })
    )
    .min(1),
});

export const registerCertSchema = z
  .object({
    commonName: z.string().trim().min(3).max(128),
    fingerprintSha256: z.string().trim().regex(SHA256_HEX_REGEX, "fingerprintSha256 must be 64 hex characters"),
    validFrom: z.string().datetime(),
    validTo: z.string().datetime(),
  })
  .refine((d) => new Date(d.validTo) > new Date(d.validFrom), {
    message: "validTo must be later than validFrom",
    path: ["validTo"],
  });

export const adminUpdateUserSchema = z
  .object({
    role: z.enum(USER_ROLES).optional(),
    isBlocked: z.boolean().optional(),
  })
  .refine((d) => d.role !== undefined || d.isBlocked !== undefined, {
    message: "At least one field (role or isBlocked) must be provided",
  });

export const restoreBackupSchema = z.object({
  generatedAtUtc: z.string().datetime(),
  hmacSha256: z.string().trim().regex(SHA256_HEX_REGEX),
  counts: z.record(z.number()),
  payload: z.record(z.array(z.unknown())),
});
