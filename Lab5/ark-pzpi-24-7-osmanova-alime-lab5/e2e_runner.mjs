import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto, { randomUUID } from "node:crypto";

const API = process.env.API_BASE_URL || "http://backend:3000/api/v1";
const PG_CONN =
  process.env.DATABASE_URL ||
  "postgresql://doseguard:doseguard@postgres:5432/doseguard_prod";
const IOT_BIN = "/app/iot_contract_cli";

function runIotCli(...args) {
  return execFileSync(IOT_BIN, args, { encoding: "utf-8" }).trim();
}

function runPsql(sql) {
  return execFileSync("psql", [PG_CONN, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], {
    encoding: "utf-8",
  }).trim();
}

function makeScryptHash(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${key}`;
}

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, raw: text };
}

async function main() {
  console.log("=== DoseGuard Lab 5 End-to-End Deployment Verification ===");

  // 1. Live Health & i18n check (METRIC / IMPERIAL / US)
  const health = await api("GET", "/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.status, "ok");

  const i18nUs = await api("GET", "/i18n/preview?locale=en&timezone=America/New_York&unitSystem=US");
  assert.equal(i18nUs.status, 200);
  assert.equal(i18nUs.body.sampleMass.unit, "oz");
  assert.equal(i18nUs.body.sampleVolume.unit, "us fl oz");

  const i18nImp = await api("GET", "/i18n/preview?locale=en&timezone=Europe/London&unitSystem=IMPERIAL");
  assert.equal(i18nImp.status, 200);
  assert.equal(i18nImp.body.sampleVolume.unit, "imp fl oz");
  console.log("[PASS] 1. Healthcheck & i18n (UK/EN, METRIC/IMPERIAL/US, IANA timezone)");

  // 2. Public ADMIN self-registration blocked (400); register Patient & Caregiver; bootstrap Admin
  const badAdmin = await api("POST", "/auth/register", {
    body: {
      email: "bad.admin@doseguard.local",
      password: "StrongPassword123",
      fullName: "Blocked Admin",
      role: "ADMIN",
    },
  });
  assert.equal(badAdmin.status, 400);

  const pReg = await api("POST", "/auth/register", {
    body: {
      email: "e2e.patient@doseguard.local",
      password: "StrongPassword123",
      fullName: "Oksana Melnyk",
      role: "PATIENT",
    },
  });
  assert.equal(pReg.status, 201);
  const patientToken = pReg.body.token;
  const patientId = pReg.body.user.id;

  const cgReg = await api("POST", "/auth/register", {
    body: {
      email: "e2e.caregiver@doseguard.local",
      password: "StrongPassword123",
      fullName: "Taras Melnyk",
      role: "CAREGIVER",
    },
  });
  assert.equal(cgReg.status, 201);
  const caregiverToken = cgReg.body.token;
  const caregiverId = cgReg.body.user.id;

  const adminId = randomUUID();
  const adminHash = makeScryptHash("AdminPassword123");
  runPsql(`
    INSERT INTO users (id, email, password_hash, full_name, role, locale, timezone, unit_system, created_at, updated_at)
    VALUES ('${adminId}', 'e2e.admin@doseguard.local', '${adminHash}', 'DoseGuard Admin', 'ADMIN', 'uk', 'Europe/Kyiv', 'METRIC', NOW(), NOW());
  `);
  const admLogin = await api("POST", "/auth/login", {
    body: { email: "e2e.admin@doseguard.local", password: "AdminPassword123" },
  });
  assert.equal(admLogin.status, 200);
  const adminToken = admLogin.body.token;

  const noAuth = await api("POST", "/admin/backup");
  assert.equal(noAuth.status, 401);
  const forbidden = await api("POST", "/admin/backup", { token: patientToken });
  assert.equal(forbidden.status, 403);
  console.log("[PASS] 2. JWT Authentication, blocked ADMIN self-register & RBAC (401/403)");

  // 3. Provision ESP32 device, compartment A1, schedule, and caregiver link in PostgreSQL
  const deviceId = randomUUID();
  const compartmentId = randomUUID();
  const scheduleId = randomUUID();
  const linkId = randomUUID();

  runPsql(`
    INSERT INTO pillbox_devices (id, serial_number, owner_id, firmware_version, rtc_battery_ok, created_at)
    VALUES ('${deviceId}', 'DG-ESP32-E2E-01', '${patientId}', '1.0.0', true, NOW());
    INSERT INTO compartments (id, device_id, slot_code, medication_name, dosage_mg, tare_mass_grams)
    VALUES ('${compartmentId}', '${deviceId}', 'A1', 'Vitamin D3', 25, 10.0);
    INSERT INTO medication_schedules (id, patient_id, compartment_id, time_of_day, days_of_week, grace_period_minutes, is_active, created_at)
    VALUES ('${scheduleId}', '${patientId}', '${compartmentId}', '08:00', '1,2,3,4,5,6,7', 15, true, NOW());
    INSERT INTO caregiver_links (id, patient_id, caregiver_id, can_edit_schedule, can_view_logs, created_at)
    VALUES ('${linkId}', '${patientId}', '${caregiverId}', false, true, NOW());
  `);

  // 4. Live Native C++17 IoT Bridge <-> Deployed Server E2E workflow
  const nowMs = Date.now();
  const scheduledIso = new Date(nowMs - 4 * 60_000).toISOString();
  const openedIso = new Date(nowMs - 1 * 60_000).toISOString();
  const confirmedIso = new Date(nowMs).toISOString();

  const schedJson = runIotCli("schedule", scheduleId, compartmentId, patientId, "A1", scheduledIso);
  const schedRes1 = await api("POST", "/intake-events/schedule", {
    token: patientToken,
    body: schedJson,
  });
  assert.equal(schedRes1.status, 201);
  assert.equal(schedRes1.body.deduplicated, false);

  const eventId = runIotCli("extract-id", schedRes1.raw);
  assert.equal(eventId, schedRes1.body.event.id);

  // Idempotency: duplicate schedule payload -> 200 OK deduplicated=true (0% duplicates)
  const schedRes2 = await api("POST", "/intake-events/schedule", {
    token: patientToken,
    body: schedJson,
  });
  assert.equal(schedRes2.status, 200);
  assert.equal(schedRes2.body.deduplicated, true);

  // Hardware telemetry via C++17 WeightStabilizer (50.00 g -> 49.48 g = -0.52 g) -> UNCONFIRMED
  const telJson = runIotCli("telemetry", openedIso, "49.48");
  const telRes = await api("PATCH", `/intake-events/${eventId}/telemetry`, {
    token: patientToken,
    body: telJson,
  });
  assert.equal(telRes.status, 200);
  assert.equal(telRes.body.status, "UNCONFIRMED");

  // Physical button confirmation via C++17 FallingEdgeButton -> CONFIRMED
  const confJson = runIotCli("confirm", confirmedIso);
  const confRes = await api("PATCH", `/intake-events/${eventId}/confirm`, {
    token: patientToken,
    body: confJson,
  });
  assert.equal(confRes.status, 200);
  assert.equal(confRes.body.status, "CONFIRMED");
  console.log("[PASS] 3. Live C++17 IoT Bridge <-> Deployed REST API (idempotency, HX711 telemetry, button confirm)");

  // 5. Caregiver adherence analytics & LLM guardrails
  const stats = await api("GET", `/patients/${patientId}/adherence`, { token: caregiverToken });
  assert.equal(stats.status, 200);
  assert.equal(stats.body.totalEvents, 1);
  assert.equal(stats.body.confirmedOnTimeCount, 1);
  assert.equal(stats.body.adherencePercent, 100);
  assert.equal(stats.body.adherenceLevel, "HIGH");

  const llmOk = await api("POST", `/patients/${patientId}/llm-summary`, {
    token: patientToken,
    body: { locale: "uk", userQuestion: "Поясни мій розклад на сьогодні" },
  });
  assert.equal(llmOk.status, 200);

  const llmBlocked = await api("POST", `/patients/${patientId}/llm-summary`, {
    token: patientToken,
    body: { locale: "en", userQuestion: "Increase dose to 500mg" },
  });
  assert.equal(llmBlocked.status, 400);
  console.log("[PASS] 4. Adherence analytics & LLM safety guardrails");

  // 6. Administration (HMAC-SHA256 backup/restore, CSV, TLS revoke, audit) & GDPR
  const backup = await api("POST", "/admin/backup", { token: adminToken });
  assert.equal(backup.status, 201);
  assert.equal(backup.body.hmacSha256.length, 64);

  const restore = await api("POST", "/admin/restore", { token: adminToken, body: backup.body });
  assert.equal(restore.status, 200);
  assert.equal(restore.body.status, "RESTORED");

  const csv = await api("GET", "/admin/export?format=csv", { token: adminToken });
  assert.equal(csv.status, 200);
  assert.ok(csv.raw.includes("id,patientId,compartmentId"));

  const cert = await api("POST", "/admin/certificates", {
    token: adminToken,
    body: {
      commonName: "e2e.doseguard.local",
      fingerprintSha256: "c".repeat(64),
      validFrom: "2026-01-01T00:00:00.000Z",
      validTo: "2027-01-01T00:00:00.000Z",
    },
  });
  assert.equal(cert.status, 201);
  const rev = await api("PATCH", `/admin/certificates/${cert.body.id}/revoke`, { token: adminToken });
  assert.equal(rev.status, 200);
  assert.equal(rev.body.status, "REVOKED");

  const audit = await api("GET", "/admin/audit-logs", { token: adminToken });
  assert.equal(audit.status, 200);
  assert.ok(audit.body.some((a) => a.action === "SYSTEM_BACKUP_RESTORED"));

  const gdprExp = await api("GET", "/gdpr/export", { token: patientToken });
  assert.equal(gdprExp.status, 200);
  const gdprDel = await api("DELETE", "/gdpr/forget?locale=uk", { token: patientToken });
  assert.equal(gdprDel.status, 200);
  assert.equal(gdprDel.body.status, "ANONYMIZED");
  console.log("[PASS] 5. Admin (HMAC-SHA256 backup/restore, CSV, TLS revoke, audit) & GDPR");

  console.log("=== ALL LAB 5 E2E DEPLOYMENT CHECKS PASSED ===");
}

main().catch((err) => {
  console.error("E2E FAILURE:", err);
  process.exit(1);
});
