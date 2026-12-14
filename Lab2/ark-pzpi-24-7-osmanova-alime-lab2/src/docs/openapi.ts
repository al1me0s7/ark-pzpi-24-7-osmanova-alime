/**
 * Complete OpenAPI 3.0.3 specification with request schemas and parameters for DoseGuard REST API.
 */
export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "DoseGuard Medication Intake Control API",
    version: "1.0.0",
    description:
      "REST API for managing users, ESP32 pillbox devices, compartments, medication schedules, separated intake events, caregiver access links, audit logs, and TLS certificates.",
  },
  servers: [{ url: "/api/v1" }],
  components: {
    schemas: {
      CreateUserRequest: {
        type: "object",
        required: ["email", "password", "fullName"],
        properties: {
          email: { type: "string", format: "email" },
          password: { type: "string", minLength: 8 },
          fullName: { type: "string", minLength: 2, maxLength: 120 },
          role: { type: "string", enum: ["PATIENT", "CAREGIVER", "ADMIN"], default: "PATIENT" },
          locale: { type: "string", enum: ["uk", "en"], default: "uk" },
          timezone: { type: "string", default: "Europe/Kyiv" },
          unitSystem: { type: "string", enum: ["METRIC", "IMPERIAL"], default: "METRIC" },
        },
      },
      UpdateUserRequest: {
        type: "object",
        properties: {
          fullName: { type: "string" },
          locale: { type: "string", enum: ["uk", "en"] },
          timezone: { type: "string" },
          unitSystem: { type: "string", enum: ["METRIC", "IMPERIAL"] },
        },
      },
      CreateDeviceRequest: {
        type: "object",
        required: ["serialNumber", "ownerId"],
        properties: {
          serialNumber: { type: "string" },
          ownerId: { type: "string", format: "uuid" },
          firmwareVersion: { type: "string", default: "1.0.0" },
          rtcBatteryOk: { type: "boolean", default: true },
        },
      },
      CreateCompartmentRequest: {
        type: "object",
        required: ["deviceId", "slotCode", "medicationName", "dosageMg"],
        properties: {
          deviceId: { type: "string", format: "uuid" },
          slotCode: { type: "string" },
          medicationName: { type: "string" },
          dosageMg: { type: "number", minimum: 0.1 },
          tareMassGrams: { type: "number", minimum: 0, default: 0 },
        },
      },
      CreateScheduleRequest: {
        type: "object",
        required: ["patientId", "compartmentId", "timeOfDay", "daysOfWeek"],
        properties: {
          patientId: { type: "string", format: "uuid" },
          compartmentId: { type: "string", format: "uuid" },
          timeOfDay: { type: "string", example: "08:30" },
          daysOfWeek: { type: "string", example: "1,2,3,4,5,6,7" },
          gracePeriodMinutes: { type: "integer", minimum: 1, maximum: 180, default: 15 },
        },
      },
      CreateIntakeEventRequest: {
        type: "object",
        required: ["scheduleId", "compartmentId", "patientId", "scheduledForUtc", "idempotencyKey"],
        properties: {
          scheduleId: { type: "string", format: "uuid" },
          compartmentId: { type: "string", format: "uuid" },
          patientId: { type: "string", format: "uuid" },
          scheduledForUtc: { type: "string", format: "date-time" },
          idempotencyKey: { type: "string" },
          status: {
            type: "string",
            enum: ["SCHEDULED", "DEVICE_OPENED", "MASS_REMOVED", "CONFIRMED", "MISSED", "UNCONFIRMED"],
          },
          deviceOpenedAt: { type: "string", format: "date-time" },
          massDeltaGrams: { type: "number" },
          manualConfirmedAt: { type: "string", format: "date-time" },
          confirmationSource: { type: "string", enum: ["NONE", "BUTTON", "APP", "WEB"] },
        },
      },
      CreateCaregiverLinkRequest: {
        type: "object",
        required: ["patientId", "caregiverId"],
        properties: {
          patientId: { type: "string", format: "uuid" },
          caregiverId: { type: "string", format: "uuid" },
          canEditSchedule: { type: "boolean", default: false },
          canViewLogs: { type: "boolean", default: true },
        },
      },
      CreateCertificateRequest: {
        type: "object",
        required: ["commonName", "fingerprintSha256", "validFrom", "validTo"],
        properties: {
          managedByUserId: { type: "string", format: "uuid" },
          commonName: { type: "string" },
          fingerprintSha256: { type: "string", minLength: 64, maxLength: 64 },
          validFrom: { type: "string", format: "date-time" },
          validTo: { type: "string", format: "date-time" },
          status: { type: "string", enum: ["ACTIVE", "REVOKED", "EXPIRED"], default: "ACTIVE" },
        },
      },
    },
  },
  paths: {
    "/health": {
      get: { summary: "Service health check", responses: { "200": { description: "Service is healthy" } } },
    },
    "/users": {
      get: { summary: "List registered users", responses: { "200": { description: "Array of users" } } },
      post: {
        summary: "Register a new user",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateUserRequest" } } } },
        responses: { "201": { description: "User created" }, "400": { description: "Validation failed" }, "409": { description: "Duplicate email" } },
      },
    },
    "/users/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      get: { summary: "Get user by ID", responses: { "200": { description: "User object" }, "404": { description: "Not found" } } },
      patch: {
        summary: "Update user profile and locale settings",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateUserRequest" } } } },
        responses: { "200": { description: "Updated user" }, "404": { description: "Not found" } },
      },
      delete: { summary: "Delete user account", responses: { "204": { description: "Deleted" }, "404": { description: "Not found" } } },
    },
    "/devices": {
      get: {
        summary: "List pillbox devices",
        parameters: [{ name: "ownerId", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Array of devices" } },
      },
      post: {
        summary: "Register an ESP32 pillbox device",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateDeviceRequest" } } } },
        responses: { "201": { description: "Device registered" }, "409": { description: "Duplicate serial number" } },
      },
    },
    "/compartments": {
      get: {
        summary: "List pillbox compartments",
        parameters: [{ name: "deviceId", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Array of compartments" } },
      },
      post: {
        summary: "Bind a compartment slot to a medication",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateCompartmentRequest" } } } },
        responses: { "201": { description: "Compartment created" }, "409": { description: "Duplicate slot on device" } },
      },
    },
    "/schedules": {
      get: {
        summary: "List medication schedules",
        parameters: [{ name: "patientId", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Array of schedules" } },
      },
      post: {
        summary: "Create a medication schedule",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateScheduleRequest" } } } },
        responses: { "201": { description: "Schedule created" }, "400": { description: "Validation failed" } },
      },
    },
    "/schedules/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      delete: { summary: "Delete a medication schedule", responses: { "204": { description: "Deleted" }, "404": { description: "Not found" } } },
    },
    "/intake-events": {
      get: {
        summary: "List intake events with separated device, mass, and confirmation fields",
        parameters: [{ name: "patientId", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Array of intake events" } },
      },
      post: {
        summary: "Record a scheduled or telemetry intake event (idempotent)",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateIntakeEventRequest" } } } },
        responses: { "201": { description: "Event recorded" }, "409": { description: "Duplicate idempotency key" } },
      },
    },
    "/intake-events/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      patch: {
        summary: "Update intake event with device open, mass delta, or manual confirmation",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateIntakeEventRequest" } } } },
        responses: { "200": { description: "Updated event" }, "404": { description: "Not found" } },
      },
    },
    "/caregiver-links": {
      get: {
        summary: "List caregiver access links",
        parameters: [{ name: "patientId", in: "query", required: false, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Array of caregiver links" } },
      },
      post: {
        summary: "Grant caregiver access to a patient",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateCaregiverLinkRequest" } } } },
        responses: { "201": { description: "Caregiver link created" }, "400": { description: "Self-link forbidden" } },
      },
    },
    "/audit-logs": {
      get: { summary: "List system audit log records", responses: { "200": { description: "Array of audit entries" } } },
    },
    "/certificates": {
      get: { summary: "List registered TLS certificates", responses: { "200": { description: "Array of certificates" } } },
      post: {
        summary: "Register a TLS certificate metadata record",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateCertificateRequest" } } } },
        responses: { "201": { description: "Certificate created" }, "400": { description: "Invalid validity range" }, "409": { description: "Duplicate certificate" } },
      },
    },
  },
} as const;
