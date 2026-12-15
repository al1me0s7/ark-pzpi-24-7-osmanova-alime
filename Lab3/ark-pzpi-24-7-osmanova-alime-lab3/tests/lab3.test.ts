import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { HTTP_STATUS, SERVER_CONFIG } from "../src/config/constants";
import { AdminService } from "../src/services/adminService";
import { I18nService } from "../src/services/i18nService";

const API = SERVER_CONFIG.API_PREFIX;

describe("DoseGuard Lab 3 Business Logic and Administration", () => {
  const prisma = new PrismaClient();
  const app = createApp(prisma);
  const adminSvc = new AdminService(prisma, new I18nService());

  let patientToken = "";
  let patientId = "";
  let caregiverToken = "";
  let caregiverId = "";
  let adminToken = "";
  let deviceId = "";
  let compartmentId = "";
  let scheduleId = "";

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("authenticates users via JWT and enforces RBAC 403 Forbidden on admin routes", async () => {
    const pReg = await request(app).post(`${API}/auth/register`).send({
      email: "patient.lab3@doseguard.local",
      password: "Password1234",
      fullName: "Kateryna Bondar",
      role: "PATIENT",
    });
    expect(pReg.status).toBe(HTTP_STATUS.CREATED);
    patientToken = pReg.body.token;
    patientId = pReg.body.user.id;

    const cgReg = await request(app).post(`${API}/auth/register`).send({
      email: "caregiver.lab3@doseguard.local",
      password: "Password1234",
      fullName: "Serhii Bondar",
      role: "CAREGIVER",
    });
    expect(cgReg.status).toBe(HTTP_STATUS.CREATED);
    caregiverToken = cgReg.body.token;
    caregiverId = cgReg.body.user.id;

    const admReg = await request(app).post(`${API}/auth/register`).send({
      email: "admin.lab3@doseguard.local",
      password: "AdminPassword99",
      fullName: "System Admin",
      role: "ADMIN",
    });
    expect(admReg.status).toBe(HTTP_STATUS.CREATED);
    adminToken = admReg.body.token;

    // Login verification
    const loginRes = await request(app).post(`${API}/auth/login`).send({
      email: "patient.lab3@doseguard.local",
      password: "Password1234",
    });
    expect(loginRes.status).toBe(HTTP_STATUS.OK);
    expect(loginRes.body.token).toBeTruthy();

    // Unauthenticated request -> 401
    const noAuth = await request(app).post(`${API}/admin/backup`);
    expect(noAuth.status).toBe(HTTP_STATUS.UNAUTHORIZED);

    // Patient attempting admin backup -> 403 Forbidden
    const forbidden = await request(app)
      .post(`${API}/admin/backup`)
      .set("Authorization", `Bearer ${patientToken}`);
    expect(forbidden.status).toBe(HTTP_STATUS.FORBIDDEN);

    // Unlinked caregiver attempting patient adherence -> 403 Forbidden
    const forbiddenCg = await request(app)
      .get(`${API}/patients/${patientId}/adherence`)
      .set("Authorization", `Bearer ${caregiverToken}`);
    expect(forbiddenCg.status).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it("enforces idempotency, separates device/mass/manual events, and computes adherence math", async () => {
    const dev = await prisma.pillboxDevice.create({
      data: { serialNumber: "DG-L3-01", ownerId: patientId },
    });
    deviceId = dev.id;
    const comp = await prisma.compartment.create({
      data: { deviceId, slotCode: "A1", medicationName: "Vitamin D3", dosageMg: 25, tareMassGrams: 10 },
    });
    compartmentId = comp.id;
    const sched = await prisma.medicationSchedule.create({
      data: { patientId, compartmentId, timeOfDay: "08:00", daysOfWeek: "1,2,3,4,5,6,7", gracePeriodMinutes: 15 },
    });
    scheduleId = sched.id;

    // Event 1: scheduled idempotently twice -> second call deduplicated (0% duplicates)
    const e1a = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        scheduleId,
        compartmentId,
        patientId,
        slotCode: "A1",
        scheduledForUtc: "2026-12-14T06:00:00.000Z",
      });
    expect(e1a.status).toBe(HTTP_STATUS.CREATED);
    expect(e1a.body.deduplicated).toBe(false);

    const e1b = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        scheduleId,
        compartmentId,
        patientId,
        slotCode: "A1",
        scheduledForUtc: "2026-12-14T06:00:00.000Z",
      });
    expect(e1b.status).toBe(HTTP_STATUS.OK);
    expect(e1b.body.deduplicated).toBe(true);

    // Hardware telemetry alone sets UNCONFIRMED (never CONFIRMED)
    const tel1 = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: "2026-12-14T06:04:00.000Z", massDeltaGrams: -0.35 });
    expect(tel1.status).toBe(HTTP_STATUS.OK);
    expect(tel1.body.status).toBe("UNCONFIRMED");

    // Explicit user confirmation sets CONFIRMED (delay = 5 min -> on time)
    const conf1 = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/confirm`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ confirmedAt: "2026-12-14T06:05:00.000Z", source: "BUTTON" });
    expect(conf1.status).toBe(HTTP_STATUS.OK);
    expect(conf1.body.status).toBe("CONFIRMED");

    // Event 2: hardware open + mass removed, NO manual confirm -> stays UNCONFIRMED
    const e2 = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        scheduleId,
        compartmentId,
        patientId,
        slotCode: "A1",
        scheduledForUtc: "2026-12-15T06:00:00.000Z",
      });
    await request(app)
      .patch(`${API}/intake-events/${e2.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: "2026-12-15T06:02:00.000Z", massDeltaGrams: -0.4 });

    // Event 3: confirmed with 25 min delay (> 15 min gracePeriod -> confirmedDelayedCount = 1, stdDev = 10)
    const e3 = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({
        scheduleId,
        compartmentId,
        patientId,
        slotCode: "A1",
        scheduledForUtc: "2026-12-16T06:00:00.000Z",
      });
    expect(e3.status).toBe(HTTP_STATUS.CREATED);
    const conf3 = await request(app)
      .patch(`${API}/intake-events/${e3.body.event.id}/confirm`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ confirmedAt: "2026-12-16T06:25:00.000Z", source: "APP" });
    expect(conf3.status).toBe(HTTP_STATUS.OK);
    expect(conf3.body.status).toBe("CONFIRMED");

    // Grant caregiver access and verify caregiver can read adherence aggregates
    await prisma.caregiverLink.create({
      data: { patientId, caregiverId, canViewLogs: true, canEditSchedule: false },
    });

    const stats = await request(app)
      .get(`${API}/patients/${patientId}/adherence`)
      .set("Authorization", `Bearer ${caregiverToken}`);
    expect(stats.status).toBe(HTTP_STATUS.OK);
    expect(stats.body.totalEvents).toBe(3);
    expect(stats.body.confirmedOnTimeCount).toBe(1);
    expect(stats.body.confirmedDelayedCount).toBe(1);
    expect(stats.body.unconfirmedDeviceCount).toBe(1);
    expect(stats.body.adherencePercent).toBe(33.3);
    expect(stats.body.averageDelayMinutes).toBe(15);
    expect(stats.body.stdDevDelayMinutes).toBe(10);
    expect(stats.body.adherenceLevel).toBe("LOW");
  });

  it("generates UK/EN LLM schedule summary and blocks dosage/medication change prompts", async () => {
    const okSummary = await request(app)
      .post(`${API}/patients/${patientId}/llm-summary`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ locale: "uk", userQuestion: "Поясни мій розклад на сьогодні" });
    expect(okSummary.status).toBe(HTTP_STATUS.OK);
    expect(okSummary.body.scheduleOverview.length).toBeGreaterThanOrEqual(1);
    expect(okSummary.body.direction).toBe("ltr");

    const blocked = await request(app)
      .post(`${API}/patients/${patientId}/llm-summary`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ locale: "en", userQuestion: "Please change dosage to 500mg" });
    expect(blocked.status).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it("supports i18n UK/EN, timezones, metric/imperial units, and localized collation", async () => {
    const ukRes = await request(app).get(`${API}/i18n/preview?locale=uk&timezone=Europe/Kyiv&unitSystem=METRIC`);
    expect(ukRes.status).toBe(HTTP_STATUS.OK);
    expect(ukRes.body.sampleMass.unit).toBe("g");
    expect(ukRes.body.sampleVolume.unit).toBe("ml");

    const enRes = await request(app).get(`${API}/i18n/preview?locale=en&timezone=America/New_York&unitSystem=IMPERIAL`);
    expect(enRes.status).toBe(HTTP_STATUS.OK);
    expect(enRes.body.sampleMass.unit).toBe("oz");
    expect(enRes.body.sampleVolume.unit).toBe("fl oz");
    expect(enRes.body.time.timezone).toBe("America/New_York");
  });

  it("executes SHA-256 backup with integrity check, CSV/JSON export & import, TLS revocation, and audit log", async () => {
    const backupRes = await request(app)
      .post(`${API}/admin/backup`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(backupRes.status).toBe(HTTP_STATUS.CREATED);
    expect(backupRes.body.sha256).toHaveLength(64);
    expect(adminSvc.verifyBackupIntegrity(backupRes.body)).toBe(true);

    // Tampering with payload must fail integrity check
    const tampered = { ...backupRes.body, payload: { ...backupRes.body.payload, users: [] } };
    expect(adminSvc.verifyBackupIntegrity(tampered)).toBe(false);

    // CSV and JSON export
    const csvRes = await request(app)
      .get(`${API}/admin/export?format=csv`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(csvRes.status).toBe(HTTP_STATUS.OK);
    expect(csvRes.text).toContain("id,patientId,compartmentId");

    const jsonRes = await request(app)
      .get(`${API}/admin/export?format=json`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(jsonRes.status).toBe(HTTP_STATUS.OK);
    expect(Array.isArray(jsonRes.body)).toBe(true);

    // Schedule JSON import
    const impRes = await request(app)
      .post(`${API}/admin/import`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        items: [{ patientId, compartmentId, timeOfDay: "20:00", daysOfWeek: "1,3,5", gracePeriodMinutes: 20 }],
      });
    expect(impRes.status).toBe(HTTP_STATUS.CREATED);
    expect(impRes.body.importedCount).toBe(1);

    // TLS certificate registration and revocation
    const certRes = await request(app)
      .post(`${API}/admin/certificates`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        commonName: "iot.doseguard.local",
        fingerprintSha256: "f".repeat(64),
        validFrom: "2026-01-01T00:00:00.000Z",
        validTo: "2027-01-01T00:00:00.000Z",
      });
    expect(certRes.status).toBe(HTTP_STATUS.CREATED);

    const revRes = await request(app)
      .patch(`${API}/admin/certificates/${certRes.body.id}/revoke`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(revRes.status).toBe(HTTP_STATUS.OK);
    expect(revRes.body.status).toBe("REVOKED");

    // Audit log must contain backup and certificate events
    const auditRes = await request(app)
      .get(`${API}/admin/audit-logs`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(HTTP_STATUS.OK);
    expect(auditRes.body.some((a: { action: string }) => a.action === "SYSTEM_BACKUP_CREATED")).toBe(true);
    expect(auditRes.body.some((a: { action: string }) => a.action === "TLS_CERTIFICATE_REVOKED")).toBe(true);
  });

  it("supports GDPR data portability export and right-to-erasure anonymization", async () => {
    const expRes = await request(app)
      .get(`${API}/gdpr/export`)
      .set("Authorization", `Bearer ${patientToken}`);
    expect(expRes.status).toBe(HTTP_STATUS.OK);
    expect(expRes.body.user.email).toBe("patient.lab3@doseguard.local");

    const delRes = await request(app)
      .delete(`${API}/gdpr/forget?locale=uk`)
      .set("Authorization", `Bearer ${patientToken}`);
    expect(delRes.status).toBe(HTTP_STATUS.OK);
    expect(delRes.body.status).toBe("ANONYMIZED");

    const updatedUser = await prisma.user.findUnique({ where: { id: patientId } });
    expect(updatedUser?.fullName).toBe("Anonymized User");
  });
});
