import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { HTTP_STATUS, SERVER_CONFIG } from "../src/config/constants";

const API = SERVER_CONFIG.API_PREFIX;

describe("DoseGuard Lab 2 Database and REST API", () => {
  const prisma = new PrismaClient();
  const app = createApp(prisma);

  let patientId = "";
  let caregiverId = "";
  let deviceId = "";
  let compartmentId = "";
  let scheduleId = "";
  let intakeEventId = "";

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("GET /health returns service metadata and OpenAPI spec is served", async () => {
    const healthRes = await request(app).get(`${API}/health`);
    expect(healthRes.status).toBe(HTTP_STATUS.OK);
    expect(healthRes.body.status).toBe("ok");

    const specRes = await request(app).get(`${API}/openapi.json`);
    expect(specRes.status).toBe(HTTP_STATUS.OK);
    expect(specRes.body.openapi).toBe("3.0.3");
  });

  it("creates, reads, and updates users while enforcing unique email", async () => {
    const createRes = await request(app).post(`${API}/users`).send({
      email: "patient.test@doseguard.local",
      password: "StrongPassword123",
      fullName: "Iryna Kovalenko",
      role: "PATIENT",
      locale: "uk",
      timezone: "Europe/Kyiv",
      unitSystem: "METRIC",
    });
    expect(createRes.status).toBe(HTTP_STATUS.CREATED);
    expect(createRes.body.id).toBeTruthy();
    expect(createRes.body.passwordHash).toBeUndefined();
    patientId = createRes.body.id;

    // Duplicate email must return 409 Conflict
    const dupRes = await request(app).post(`${API}/users`).send({
      email: "patient.test@doseguard.local",
      password: "StrongPassword123",
      fullName: "Duplicate User",
    });
    expect(dupRes.status).toBe(HTTP_STATUS.CONFLICT);

    // Update locale and timezone
    const patchRes = await request(app).patch(`${API}/users/${patientId}`).send({
      locale: "en",
      unitSystem: "IMPERIAL",
    });
    expect(patchRes.status).toBe(HTTP_STATUS.OK);
    expect(patchRes.body.locale).toBe("en");
    expect(patchRes.body.unitSystem).toBe("IMPERIAL");

    // Register caregiver user
    const cgRes = await request(app).post(`${API}/users`).send({
      email: "caregiver.test@doseguard.local",
      password: "StrongPassword456",
      fullName: "Olena Kovalenko",
      role: "CAREGIVER",
    });
    expect(cgRes.status).toBe(HTTP_STATUS.CREATED);
    caregiverId = cgRes.body.id;
  });

  it("registers an ESP32 pillbox device and binds a compartment slot", async () => {
    const devRes = await request(app).post(`${API}/devices`).send({
      serialNumber: "DG-ESP32-0001",
      ownerId: patientId,
      firmwareVersion: "1.0.0",
      rtcBatteryOk: true,
    });
    expect(devRes.status).toBe(HTTP_STATUS.CREATED);
    deviceId = devRes.body.id;

    const compRes = await request(app).post(`${API}/compartments`).send({
      deviceId,
      slotCode: "A1",
      medicationName: "Magnesium B6",
      dosageMg: 500,
      tareMassGrams: 12.4,
    });
    expect(compRes.status).toBe(HTTP_STATUS.CREATED);
    compartmentId = compRes.body.id;

    // Duplicate slot code on same device must fail with 409
    const dupComp = await request(app).post(`${API}/compartments`).send({
      deviceId,
      slotCode: "A1",
      medicationName: "Duplicate Slot",
      dosageMg: 100,
    });
    expect(dupComp.status).toBe(HTTP_STATUS.CONFLICT);
  });

  it("creates a medication schedule and validates time format", async () => {
    const badRes = await request(app).post(`${API}/schedules`).send({
      patientId,
      compartmentId,
      timeOfDay: "25:99",
      daysOfWeek: "1,2,3",
    });
    expect(badRes.status).toBe(HTTP_STATUS.BAD_REQUEST);

    const schedRes = await request(app).post(`${API}/schedules`).send({
      patientId,
      compartmentId,
      timeOfDay: "08:30",
      daysOfWeek: "1,2,3,4,5,6,7",
      gracePeriodMinutes: 15,
    });
    expect(schedRes.status).toBe(HTTP_STATUS.CREATED);
    scheduleId = schedRes.body.id;
  });

  it("records separated intake events (scheduled -> device open -> mass delta -> manual confirmation) with idempotency", async () => {
    const scheduledIso = "2026-12-14T06:30:00.000Z";
    const key = `${scheduleId}:2026-12-14`;

    const createEvt = await request(app).post(`${API}/intake-events`).send({
      scheduleId,
      compartmentId,
      patientId,
      scheduledForUtc: scheduledIso,
      idempotencyKey: key,
      status: "SCHEDULED",
    });
    expect(createEvt.status).toBe(HTTP_STATUS.CREATED);
    intakeEventId = createEvt.body.id;

    // Duplicate idempotencyKey must be rejected (0% duplicate reminders)
    const dupEvt = await request(app).post(`${API}/intake-events`).send({
      scheduleId,
      compartmentId,
      patientId,
      scheduledForUtc: scheduledIso,
      idempotencyKey: key,
      status: "SCHEDULED",
    });
    expect(dupEvt.status).toBe(HTTP_STATUS.CONFLICT);

    // Separate hardware detection (reed switch + HX711 mass delta) and manual confirmation
    const updateEvt = await request(app).patch(`${API}/intake-events/${intakeEventId}`).send({
      status: "CONFIRMED",
      deviceOpenedAt: "2026-12-14T06:32:10.000Z",
      massDeltaGrams: -0.52,
      manualConfirmedAt: "2026-12-14T06:32:45.000Z",
      confirmationSource: "BUTTON",
    });
    expect(updateEvt.status).toBe(HTTP_STATUS.OK);
    expect(updateEvt.body.status).toBe("CONFIRMED");
    expect(updateEvt.body.massDeltaGrams).toBeCloseTo(-0.52);
    expect(updateEvt.body.confirmationSource).toBe("BUTTON");
  });

  it("links caregiver to patient and rejects self-linking", async () => {
    const selfRes = await request(app).post(`${API}/caregiver-links`).send({
      patientId,
      caregiverId: patientId,
    });
    expect(selfRes.status).toBe(HTTP_STATUS.BAD_REQUEST);

    const linkRes = await request(app).post(`${API}/caregiver-links`).send({
      patientId,
      caregiverId,
      canEditSchedule: false,
      canViewLogs: true,
    });
    expect(linkRes.status).toBe(HTTP_STATUS.CREATED);
    expect(linkRes.body.canViewLogs).toBe(true);
  });

  it("verifies audit logs via API and registers TLS certificates linked to a user", async () => {
    const auditRes = await request(app).get(`${API}/audit-logs`);
    expect(auditRes.status).toBe(HTTP_STATUS.OK);
    expect(auditRes.body.some((r: { entityId: string; action: string }) => r.entityId === patientId && r.action === "USER_CREATED")).toBe(true);

    const badCert = await request(app).post(`${API}/certificates`).send({
      managedByUserId: patientId,
      commonName: "bad.doseguard.local",
      fingerprintSha256: "b".repeat(64),
      validFrom: "2027-01-01T00:00:00.000Z",
      validTo: "2026-01-01T00:00:00.000Z",
    });
    expect(badCert.status).toBe(HTTP_STATUS.BAD_REQUEST);

    const certRes = await request(app).post(`${API}/certificates`).send({
      managedByUserId: patientId,
      commonName: "api.doseguard.local",
      fingerprintSha256: "a".repeat(64),
      validFrom: "2026-01-01T00:00:00.000Z",
      validTo: "2027-01-01T00:00:00.000Z",
      status: "ACTIVE",
    });
    expect(certRes.status).toBe(HTTP_STATUS.CREATED);
    expect(certRes.body.managedByUserId).toBe(patientId);

    const listCerts = await request(app).get(`${API}/certificates`);
    expect(listCerts.status).toBe(HTTP_STATUS.OK);
    expect(listCerts.body.length).toBeGreaterThanOrEqual(1);
  });

  it("returns 404 for unknown user ID and supports schedule deletion", async () => {
    const missingRes = await request(app).get(`${API}/users/non-existent-user-id`);
    expect(missingRes.status).toBe(HTTP_STATUS.NOT_FOUND);

    const tempSched = await request(app).post(`${API}/schedules`).send({
      patientId,
      compartmentId,
      timeOfDay: "21:15",
      daysOfWeek: "1,3,5",
      gracePeriodMinutes: 10,
    });
    expect(tempSched.status).toBe(HTTP_STATUS.CREATED);
    const tempId = tempSched.body.id as string;

    const delRes = await request(app).delete(`${API}/schedules/${tempId}`);
    expect(delRes.status).toBe(HTTP_STATUS.NO_CONTENT);

    const listAfter = await request(app).get(`${API}/schedules?patientId=${patientId}`);
    expect(listAfter.status).toBe(HTTP_STATUS.OK);
    expect(listAfter.body.some((s: { id: string }) => s.id === tempId)).toBe(false);
  });
});
