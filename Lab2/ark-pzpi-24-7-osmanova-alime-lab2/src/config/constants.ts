/**
 * Application-wide named constants for DoseGuard server.
 * Eliminates magic numbers across controllers, repositories, and validators.
 */
export const SERVER_CONFIG = {
  DEFAULT_PORT: 3000,
  API_PREFIX: "/api/v1",
  JSON_BODY_LIMIT: "1mb",
} as const;

export const DOMAIN_LIMITS = {
  DEFAULT_GRACE_PERIOD_MINUTES: 15,
  MIN_GRACE_PERIOD_MINUTES: 1,
  MAX_GRACE_PERIOD_MINUTES: 180,
  MIN_DOSAGE_MG: 0.1,
  MAX_DOSAGE_MG: 10000,
  MIN_PASSWORD_LENGTH: 8,
  MAX_FULL_NAME_LENGTH: 120,
  MAX_MEDICATION_NAME_LENGTH: 120,
  MAX_SLOT_CODE_LENGTH: 16,
  DEFAULT_PAGE_SIZE: 50,
  MAX_PAGE_SIZE: 200,
  MASS_DETECTION_THRESHOLD_GRAMS: 0.1,
} as const;

export const USER_ROLES = ["PATIENT", "CAREGIVER", "ADMIN"] as const;
export const SUPPORTED_LOCALES = ["uk", "en"] as const;
export const UNIT_SYSTEMS = ["METRIC", "IMPERIAL"] as const;

export const INTAKE_EVENT_STATUSES = [
  "SCHEDULED",
  "DEVICE_OPENED",
  "MASS_REMOVED",
  "CONFIRMED",
  "MISSED",
  "UNCONFIRMED",
] as const;

export const CONFIRMATION_SOURCES = ["NONE", "BUTTON", "APP", "WEB"] as const;

export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INTERNAL_SERVER_ERROR: 500,
} as const;

export const PRISMA_ERROR_CODES = {
  UNIQUE_CONSTRAINT_VIOLATION: "P2002",
  FOREIGN_KEY_VIOLATION: "P2003",
  RECORD_NOT_FOUND: "P2025",
} as const;
