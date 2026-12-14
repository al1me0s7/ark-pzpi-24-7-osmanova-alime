import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import { HTTP_STATUS, SupportedLocale } from "../config/constants";
import { AppError } from "../middleware/errorHandler";
import { I18nService } from "./i18nService";

export interface BackupEnvelope {
  generatedAtUtc: string;
  sha256: string;
  counts: Record<string, number>;
  payload: Record<string, unknown[]>;
}

/**
 * System administration and compliance service: GDPR portability/erasure,
 * SHA-256 verified backups, CSV/JSON export & import, TLS certificate lifecycle, and audit trail.
 */
export class AdminService {
  constructor(
    private readonly db: PrismaClient,
    private readonly i18n: I18nService
  ) {}

  async writeAudit(
    actorUserId: string | null,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>
  ) {
    return this.db.auditLog.create({
      data: {
        actorUserId,
        action,
        entityType,
        entityId,
        detailsJson: JSON.stringify(details),
      },
    });
  }

  // ---------- GDPR ----------
  async exportUserPersonalData(userId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        locale: true,
        timezone: true,
        unitSystem: true,
        createdAt: true,
        devices: { include: { compartments: true } },
        schedules: true,
        intakeEvents: true,
        patientLinks: true,
      },
    });
    if (!user) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "User not found");
    }
    await this.writeAudit(userId, "GDPR_DATA_EXPORTED", "User", userId, { exportedAt: new Date().toISOString() });
    return { exportedAtUtc: new Date().toISOString(), user };
  }

  async anonymizeUserGdpr(userId: string, locale: SupportedLocale) {
    const existing = await this.db.user.findUnique({ where: { id: userId } });
    if (!existing) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "User not found");
    }
    const anonEmail = `deleted-${userId.slice(0, 8)}@anonymized.local`;
    await this.db.user.update({
      where: { id: userId },
      data: {
        email: anonEmail,
        fullName: "Anonymized User",
        passwordHash: "REVOKED",
      },
    });
    await this.writeAudit(userId, "GDPR_USER_ANONYMIZED", "User", userId, { reason: "Right to erasure" });
    return { status: "ANONYMIZED", message: this.i18n.translate(locale, "gdpr_deleted") };
  }

  // ---------- SHA-256 Backup & Integrity Verification ----------
  async createSha256Backup(adminUserId: string): Promise<BackupEnvelope> {
    const [users, devices, compartments, schedules, intakeEvents, certificates] = await Promise.all([
      this.db.user.findMany({
        select: { id: true, email: true, fullName: true, role: true, locale: true, timezone: true, unitSystem: true },
      }),
      this.db.pillboxDevice.findMany(),
      this.db.compartment.findMany(),
      this.db.medicationSchedule.findMany(),
      this.db.intakeEvent.findMany(),
      this.db.tlsCertificate.findMany(),
    ]);

    const payload = { users, devices, compartments, schedules, intakeEvents, certificates };
    const canonicalJson = JSON.stringify(payload);
    const sha256 = crypto.createHash("sha256").update(canonicalJson).digest("hex");

    await this.writeAudit(adminUserId, "SYSTEM_BACKUP_CREATED", "System", adminUserId, {
      sha256,
      totalRecords: users.length + devices.length + compartments.length + schedules.length + intakeEvents.length,
    });

    return {
      generatedAtUtc: new Date().toISOString(),
      sha256,
      counts: {
        users: users.length,
        devices: devices.length,
        compartments: compartments.length,
        schedules: schedules.length,
        intakeEvents: intakeEvents.length,
        certificates: certificates.length,
      },
      payload,
    };
  }

  verifyBackupIntegrity(envelope: BackupEnvelope): boolean {
    const recalculated = crypto
      .createHash("sha256")
      .update(JSON.stringify(envelope.payload))
      .digest("hex");
    return recalculated === envelope.sha256;
  }

  // ---------- CSV & JSON Export / Import ----------
  async exportIntakeEvents(format: "csv" | "json") {
    const events = await this.db.intakeEvent.findMany({
      orderBy: { scheduledForUtc: "asc" },
    });
    if (format === "json") {
      return { contentType: "application/json", body: JSON.stringify(events, null, 2) };
    }
    const header = "id,patientId,compartmentId,scheduledForUtc,status,massDeltaGrams,confirmationSource";
    const rows = events.map((e) =>
      [
        e.id,
        e.patientId,
        e.compartmentId,
        e.scheduledForUtc.toISOString(),
        e.status,
        e.massDeltaGrams ?? "",
        e.confirmationSource,
      ].join(",")
    );
    return { contentType: "text/csv; charset=utf-8", body: [header, ...rows].join("\n") };
  }

  async importSchedulesJson(
    adminUserId: string,
    items: Array<{
      patientId: string;
      compartmentId: string;
      timeOfDay: string;
      daysOfWeek: string;
      gracePeriodMinutes: number;
    }>
  ) {
    let importedCount = 0;
    for (const item of items) {
      await this.db.medicationSchedule.create({ data: item });
      importedCount++;
    }
    await this.writeAudit(adminUserId, "SCHEDULES_IMPORTED", "MedicationSchedule", adminUserId, {
      importedCount,
    });
    return { importedCount };
  }

  // ---------- TLS Certificates ----------
  async registerCertificate(
    adminUserId: string,
    input: { commonName: string; fingerprintSha256: string; validFrom: Date; validTo: Date }
  ) {
    const cert = await this.db.tlsCertificate.create({
      data: {
        managedByUserId: adminUserId,
        commonName: input.commonName,
        fingerprintSha256: input.fingerprintSha256,
        validFrom: input.validFrom,
        validTo: input.validTo,
        status: "ACTIVE",
      },
    });
    await this.writeAudit(adminUserId, "TLS_CERTIFICATE_REGISTERED", "TlsCertificate", cert.id, {
      commonName: cert.commonName,
    });
    return cert;
  }

  async revokeCertificate(adminUserId: string, certId: string) {
    const updated = await this.db.tlsCertificate.update({
      where: { id: certId },
      data: { status: "REVOKED" },
    });
    await this.writeAudit(adminUserId, "TLS_CERTIFICATE_REVOKED", "TlsCertificate", certId, {
      commonName: updated.commonName,
    });
    return updated;
  }

  async listCertificates() {
    return this.db.tlsCertificate.findMany({ orderBy: { createdAt: "desc" } });
  }

  async listAuditLogs() {
    return this.db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  }
}
