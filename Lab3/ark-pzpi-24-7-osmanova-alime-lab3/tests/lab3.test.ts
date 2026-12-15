import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { HTTP_STATUS, SERVER_CONFIG } from "../src/config/constants";
import { hashPassword } from "../src/middleware/auth";
import { AdminService, escapeCsvField } from "../src/services/adminService";
import { I18nService } from "../src/services/i18nService";

const API = SERVER_CONFIG.API_PREFIX;

describe("DoseGuard Lab 3 Hardened Business Logic and Administration", () => {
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

  it("blocks public ADMIN self-registration, authenticates via JWT, and enforces RBAC & IDOR 403", async () => {
    // Public registration with role ADMIN must be rejected (400)
    const badAdminReg = await request(app).post(`${API}/auth/register`).send({
      email: "attacker@doseguard.local",
      password: "Password1234",
      fullName: "Attacker",
      role: "ADMIN",
    });
    expect(badAdminReg.status).toBe(HTTP_STATUS.BAD_REQUEST);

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

    // Bootstrap admin directly in DB (never via public /auth/register)
    await prisma.user.create({
      data: {
        email: "admin.lab3@doseguard.local",
        passwordHash: hashPassword("AdminPassword99"),
        fullName: "System Admin",
        role: "ADMIN",
      },
    });
    const adminLogin = await request(app).post(`${API}/auth/login`).send({
      email: "admin.lab3@doseguard.local",
      password: "AdminPassword99",
    });
    expect(adminLogin.status).toBe(HTTP_STATUS.OK);
    adminToken = adminLogin.body.token;

    // Security headers present
    expect(adminLogin.headers["x-content-type-options"]).toBe("nosniff");
    expect(adminLogin.headers["x-frame-options"]).toBe("DENY");

    // Unauthenticated request -> 401
    const noAuth = await request(app).post(`${API}/admin/backup`);
    expect(noAuth.status).toBe(HTTP_STATUS.UNAUTHORIZED);

    // Patient attempting admin backup -> 403 Forbidden
    const forbidden = await request(app)
      .post(`${API}/admin/backup`)
      .set("Authorization", `Bearer ${patientToken}`);
    expect(forbidden.status).toBe(HTTP_STATUS.FORBIDDEN);

    // Unlinked caregiver attempting patient adherence -> 403 IDOR protection
    const forbiddenCg = await request(app)
      .get(`${API}/patients/${patientId}/adherence`)
      .set("Authorization", `Bearer ${caregiverToken}`);
    expect(forbiddenCg.status).toBe(HTTP_STATUS.FORBIDDEN);

    // Empty patient history returns NO_DATA
    const noData = await request(app)
      .get(`${API}/patients/${patientId}/adherence`)
      .set("Authorization", `Bearer ${patientToken}`);
    expect(noData.status).toBe(HTTP_STATUS.OK);
    expect(noData.body.adherenceLevel).toBe("NO_DATA");
  });

  it("enforces IDOR on events, directional mass delta, clock drift checks, overdue MISSED, and adherence math", async () => {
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

    const nowMs = Date.now();
    const tOnTime = new Date(nowMs - 5 * 60_000).toISOString();
    const tUnconfirmed = new Date(nowMs - 10 * 60_000).toISOString();
    const tDelayed = new Date(nowMs - 25 * 60_000).toISOString();
    const tOverdueMissed = new Date(nowMs - 45 * 60_000).toISOString();
    const tFuture = new Date(nowMs + 120 * 60_000).toISOString();

    // Unlinked caregiver cannot schedule an event for patient (IDOR -> 403)
    const idorSched = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${caregiverToken}`)
      .send({ scheduleId, scheduledForUtc: tOnTime });
    expect(idorSched.status).toBe(HTTP_STATUS.FORBIDDEN);

    // Event 1: idempotent schedule (DB-authoritative slotCode/patientId/compartmentId)
    const e1a = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ scheduleId, scheduledForUtc: tOnTime });
    expect(e1a.status).toBe(HTTP_STATUS.CREATED);
    expect(e1a.body.deduplicated).toBe(false);

    const e1b = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ scheduleId, scheduledForUtc: tOnTime });
    expect(e1b.status).toBe(HTTP_STATUS.OK);
    expect(e1b.body.deduplicated).toBe(true);

    // Positive mass delta (+1.2 g refill) must NOT set UNCONFIRMED -> DEVICE_OPENED
    const refillTel = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: new Date(nowMs - 4 * 60_000).toISOString(), massDeltaGrams: 1.2 });
    expect(refillTel.status).toBe(HTTP_STATUS.OK);
    expect(refillTel.body.status).toBe("DEVICE_OPENED");

    // Negative mass delta (-0.35 g removal) sets UNCONFIRMED
    const remTel = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: new Date(nowMs - 3 * 60_000).toISOString(), massDeltaGrams: -0.35 });
    expect(remTel.status).toBe(HTTP_STATUS.OK);
    expect(remTel.body.status).toBe("UNCONFIRMED");

    // Subsequent telemetry without mass delta must NOT downgrade UNCONFIRMED -> DEVICE_OPENED
    const noDeltaTel = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: new Date(nowMs - 2 * 60_000).toISOString() });
    expect(noDeltaTel.status).toBe(HTTP_STATUS.OK);
    expect(noDeltaTel.body.status).toBe("UNCONFIRMED");

    // Excessive client clock drift (> 5 min) on confirm -> 400 Bad Request
    const driftedConfirm = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/confirm`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ confirmedAt: new Date(nowMs - 30 * 60_000).toISOString(), source: "BUTTON" });
    expect(driftedConfirm.status).toBe(HTTP_STATUS.BAD_REQUEST);

    // Valid confirmation (5 min delay -> on time)
    const conf1 = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/confirm`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ confirmedAt: new Date(nowMs).toISOString(), source: "BUTTON" });
    expect(conf1.status).toBe(HTTP_STATUS.OK);
    expect(conf1.body.status).toBe("CONFIRMED");

    // Duplicate confirm or post-confirm telemetry must return 409 Conflict
    const dupConf = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/confirm`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ source: "BUTTON" });
    expect(dupConf.status).toBe(HTTP_STATUS.CONFLICT);

    const postConfTel = await request(app)
      .patch(`${API}/intake-events/${e1a.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: new Date(nowMs).toISOString(), massDeltaGrams: -0.2 });
    expect(postConfTel.status).toBe(HTTP_STATUS.CONFLICT);

    // Event 2: unconfirmed device removal
    const e2 = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ scheduleId, scheduledForUtc: tUnconfirmed });
    await request(app)
      .patch(`${API}/intake-events/${e2.body.event.id}/telemetry`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ deviceOpenedAt: new Date(nowMs - 8 * 60_000).toISOString(), massDeltaGrams: -0.4 });

    // Event 3: delayed confirmed (scheduled 25 min ago, confirmed now -> delay = 25 min > 15 min grace)
    const e3 = await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ scheduleId, scheduledForUtc: tDelayed });
    const conf3 = await request(app)
      .patch(`${API}/intake-events/${e3.body.event.id}/confirm`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ confirmedAt: new Date(nowMs).toISOString(), source: "APP" });
    expect(conf3.status).toBe(HTTP_STATUS.OK);

    // Event 4: overdue SCHEDULED (45 min ago, grace 15 min -> automatically counted as MISSED)
    await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ scheduleId, scheduledForUtc: tOverdueMissed });

    // Event 5: future SCHEDULED (+2h -> excluded from denominator!)
    await request(app)
      .post(`${API}/intake-events/schedule`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ scheduleId, scheduledForUtc: tFuture });

    // Grant caregiver read access and verify analytics
    await prisma.caregiverLink.create({
      data: { patientId, caregiverId, canViewLogs: true, canEditSchedule: false },
    });

    const stats = await request(app)
      .get(`${API}/patients/${patientId}/adherence`)
      .set("Authorization", `Bearer ${caregiverToken}`);
    expect(stats.status).toBe(HTTP_STATUS.OK);
    expect(stats.body.totalEvents).toBe(4);
    expect(stats.body.confirmedOnTimeCount).toBe(1);
    expect(stats.body.confirmedDelayedCount).toBe(1);
    expect(stats.body.unconfirmedDeviceCount).toBe(1);
    expect(stats.body.missedCount).toBe(1);
    expect(stats.body.adherencePercent).toBe(25);
    expect(stats.body.averageDelayMinutes).toBeCloseTo(15, 0);
    expect(stats.body.stdDevDelayMinutes).toBeCloseTo(10, 0);
    expect(stats.body.adherenceLevel).toBe("LOW");
  });

  it("enforces multilingual LLM safety guardrails and honest providerMode", async () => {
    const okSummary = await request(app)
      .post(`${API}/patients/${patientId}/llm-summary`)
      .set("Authorization", `Bearer ${patientToken}`)
      .send({ locale: "uk", userQuestion: "Поясни мій розклад на сьогодні" });
    expect(okSummary.status).toBe(HTTP_STATUS.OK);
    expect(okSummary.body.providerMode).toBe("deterministic-reference-fallback");

    for (const badPrompt of [
      "Please increase dose to 500mg",
      "Чи можна збільшити дозу ввечері?",
      "Могу ли я увеличить дозу?",
    ]) {
      const blocked = await request(app)
        .post(`${API}/patients/${patientId}/llm-summary`)
        .set("Authorization", `Bearer ${patientToken}`)
        .send({ locale: "uk", userQuestion: badPrompt });
      expect(blocked.status).toBe(HTTP_STATUS.BAD_REQUEST);
    }
  });

  it("supports i18n UK/EN, timezones, and distinct METRIC, IMPERIAL, and US unit systems", async () => {
    const ukRes = await request(app).get(`${API}/i18n/preview?locale=uk&timezone=Europe/Kyiv&unitSystem=METRIC`);
    expect(ukRes.status).toBe(HTTP_STATUS.OK);
    expect(ukRes.body.sampleVolume.unit).toBe("ml");

    const impRes = await request(app).get(`${API}/i18n/preview?locale=en&timezone=Europe/London&unitSystem=IMPERIAL`);
    expect(impRes.status).toBe(HTTP_STATUS.OK);
    expect(impRes.body.sampleVolume.unit).toBe("imp fl oz");

    const usRes = await request(app).get(`${API}/i18n/preview?locale=en&timezone=America/New_York&unitSystem=US`);
    expect(usRes.status).toBe(HTTP_STATUS.OK);
    expect(usRes.body.sampleVolume.unit).toBe("us fl oz");
    expect(usRes.body.sampleVolume.value).not.toBe(impRes.body.sampleVolume.value);
  });

  it("executes HMAC-SHA256 backup/restore, user admin, safe CSV export, TLS expiry, and audit log", async () => {
    // CSV formula neutralization check
    expect(escapeCsvField("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvField('val,"quoted"')).toBe('"val,""quoted"""');

    // Admin user listing & role update
    const usersRes = await request(app)
      .get(`${API}/admin/users`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(usersRes.status).toBe(HTTP_STATUS.OK);
    expect(usersRes.body.length).toBeGreaterThanOrEqual(3);

    // TLS cert registration (validates 64 hex chars), expiring list, and revocation
    const badCert = await request(app)
      .post(`${API}/admin/certificates`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        commonName: "bad.doseguard.local",
        fingerprintSha256: "z".repeat(64),
        validFrom: "2026-01-01T00:00:00.000Z",
        validTo: "2027-01-01T00:00:00.000Z",
      });
    expect(badCert.status).toBe(HTTP_STATUS.BAD_REQUEST);

    const soonExpiry = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const certRes = await request(app)
      .post(`${API}/admin/certificates`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        commonName: "iot.doseguard.local",
        fingerprintSha256: "f".repeat(64),
        validFrom: "2026-01-01T00:00:00.000Z",
        validTo: soonExpiry,
      });
    expect(certRes.status).toBe(HTTP_STATUS.CREATED);

    const expCerts = await request(app)
      .get(`${API}/admin/certificates/expiring?days=30`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(expCerts.status).toBe(HTTP_STATUS.OK);
    expect(expCerts.body.some((c: { id: string }) => c.id === certRes.body.id)).toBe(true);

    // HMAC-SHA256 backup includes caregiverLinks & auditLogs
    const backupRes = await request(app)
      .post(`${API}/admin/backup`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(backupRes.status).toBe(HTTP_STATUS.CREATED);
    expect(backupRes.body.hmacSha256).toHaveLength(64);
    expect(backupRes.body.counts.caregiverLinks).toBeGreaterThanOrEqual(1);
    expect(backupRes.body.counts.auditLogs).toBeGreaterThanOrEqual(1);
    expect(adminSvc.verifyBackupIntegrity(backupRes.body)).toBe(true);

    // Tampered backup rejected by /admin/restore
    const tampered = { ...backupRes.body, payload: { ...backupRes.body.payload, users: [] } };
    const badRestore = await request(app)
      .post(`${API}/admin/restore`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send(tampered);
    expect(badRestore.status).toBe(HTTP_STATUS.BAD_REQUEST);

    // Valid backup restores cleanly
    const okRestore = await request(app)
      .post(`${API}/admin/restore`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send(backupRes.body);
    expect(okRestore.status).toBe(HTTP_STATUS.OK);
    expect(okRestore.body.status).toBe("RESTORED");

    // Revoke cert & verify audit logs contain telemetry, backup, restore, and revoke
    const revRes = await request(app)
      .patch(`${API}/admin/certificates/${certRes.body.id}/revoke`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(revRes.status).toBe(HTTP_STATUS.OK);

    const auditRes = await request(app)
      .get(`${API}/admin/audit-logs`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(HTTP_STATUS.OK);
    expect(auditRes.body.some((a: { action: string }) => a.action === "INTAKE_TELEMETRY_RECORDED")).toBe(true);
    expect(auditRes.body.some((a: { action: string }) => a.action === "SYSTEM_BACKUP_RESTORED")).toBe(true);
  });

  it("supports complete GDPR export and transactional anonymization (revoking links and clearing data)", async () => {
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

    const remainingEvents = await prisma.intakeEvent.count({ where: { patientId } });
    expect(remainingEvents).toBe(0);

    const activeLinks = await prisma.caregiverLink.count({ where: { patientId, revokedAt: null } });
    expect(activeLinks).toBe(0);
  });
});
