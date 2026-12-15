import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import {
  DOMAIN_LIMITS,
  HTTP_STATUS,
  SERVER_CONFIG,
  SupportedLocale,
  UserRole,
} from "../config/constants";
import { AppError } from "../middleware/errorHandler";
import { I18nService } from "./i18nService";

export interface BackupEnvelope {
  generatedAtUtc: string;
  hmacSha256: string;
  counts: Record<string, number>;
  payload: Record<string, unknown[]>;
}

function getBackupHmacSecret(): string {
  return process.env.BACKUP_HMAC_SECRET ?? SERVER_CONFIG.DEFAULT_BACKUP_HMAC_SECRET;
}

/**
 * Escapes a single CSV field per RFC 4180 and neutralizes spreadsheet formula injection (=, +, -, @).
 */
export function escapeCsvField(raw: unknown): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  let s = String(raw);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * System administration and compliance service: GDPR portability/erasure,
 * HMAC-SHA256 verified backups & restore, user management, CSV/JSON export & import,
 * TLS certificate lifecycle, and audit trail.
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

  // ---------- User Management (Admin) ----------
  async listUsers() {
    return this.db.user.findMany({
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        locale: true,
        timezone: true,
        unitSystem: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async updateUserAdmin(
    adminUserId: string,
    targetUserId: string,
    input: { role?: UserRole; isBlocked?: boolean }
  ) {
    const existing = await this.db.user.findUnique({ where: { id: targetUserId } });
    if (!existing) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "User not found");
    }

    let nextPasswordHash: string | undefined;
    if (input.isBlocked === true && !existing.passwordHash.startsWith("BLOCKED:")) {
      nextPasswordHash = `BLOCKED:${existing.passwordHash}`;
    } else if (input.isBlocked === false && existing.passwordHash.startsWith("BLOCKED:")) {
      nextPasswordHash = existing.passwordHash.slice("BLOCKED:".length);
    }

    const updated = await this.db.user.update({
      where: { id: targetUserId },
      data: {
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(nextPasswordHash !== undefined ? { passwordHash: nextPasswordHash } : {}),
      },
      select: { id: true, email: true, fullName: true, role: true, locale: true, timezone: true },
    });

    await this.writeAudit(adminUserId, "ADMIN_USER_UPDATED", "User", targetUserId, {
      role: input.role,
      isBlocked: input.isBlocked,
    });
    return updated;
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
        caregiverLinks: true,
      },
    });
    if (!user) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "User not found");
    }
    await this.writeAudit(userId, "GDPR_DATA_EXPORTED", "User", userId, { exportedAt: new Date().toISOString() });
    return { exportedAtUtc: new Date().toISOString(), user };
  }

  async anonymizeUserGdpr(userId: string, locale: SupportedLocale) {
    const existing = await this.db.user.findUnique({
      where: { id: userId },
      include: { devices: true },
    });
    if (!existing) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "User not found");
    }

    const now = new Date();
    const anonEmail = `deleted-${userId.slice(0, 8)}@anonymized.local`;
    const deviceIds = existing.devices.map((d) => d.id);

    await this.db.$transaction(async (tx) => {
      await tx.caregiverLink.updateMany({
        where: { OR: [{ patientId: userId }, { caregiverId: userId }], revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.intakeEvent.deleteMany({ where: { patientId: userId } });
      await tx.medicationSchedule.deleteMany({ where: { patientId: userId } });
      if (deviceIds.length > 0) {
        await tx.compartment.updateMany({
          where: { deviceId: { in: deviceIds } },
          data: { medicationName: "ANONYMIZED" },
        });
      }
      await tx.user.update({
        where: { id: userId },
        data: {
          email: anonEmail,
          fullName: "Anonymized User",
          passwordHash: "REVOKED",
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: "GDPR_USER_ANONYMIZED",
          entityType: "User",
          entityId: userId,
          detailsJson: JSON.stringify({ reason: "Right to erasure", anonymizedAt: now.toISOString() }),
        },
      });
    });

    return { status: "ANONYMIZED", message: this.i18n.translate(locale, "gdpr_deleted") };
  }

  // ---------- HMAC-SHA256 Backup, Verification & Restore ----------
  async createHmacBackup(adminUserId: string): Promise<BackupEnvelope> {
    const [
      users,
      devices,
      compartments,
      schedules,
      intakeEvents,
      caregiverLinks,
      certificates,
      auditLogs,
    ] = await Promise.all([
      this.db.user.findMany({
        select: { id: true, email: true, fullName: true, role: true, locale: true, timezone: true, unitSystem: true },
      }),
      this.db.pillboxDevice.findMany(),
      this.db.compartment.findMany(),
      this.db.medicationSchedule.findMany(),
      this.db.intakeEvent.findMany(),
      this.db.caregiverLink.findMany(),
      this.db.tlsCertificate.findMany(),
      this.db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: DOMAIN_LIMITS.AUDIT_LOG_DEFAULT_LIMIT }),
    ]);

    const payload = {
      users,
      devices,
      compartments,
      schedules,
      intakeEvents,
      caregiverLinks,
      certificates,
      auditLogs,
    };
    const canonicalJson = JSON.stringify(payload);
    const hmacSha256 = crypto
      .createHmac("sha256", getBackupHmacSecret())
      .update(canonicalJson)
      .digest("hex");

    const totalRecords =
      users.length +
      devices.length +
      compartments.length +
      schedules.length +
      intakeEvents.length +
      caregiverLinks.length +
      certificates.length +
      auditLogs.length;

    await this.writeAudit(adminUserId, "SYSTEM_BACKUP_CREATED", "System", adminUserId, {
      hmacSha256,
      totalRecords,
    });

    return {
      generatedAtUtc: new Date().toISOString(),
      hmacSha256,
      counts: {
        users: users.length,
        devices: devices.length,
        compartments: compartments.length,
        schedules: schedules.length,
        intakeEvents: intakeEvents.length,
        caregiverLinks: caregiverLinks.length,
        certificates: certificates.length,
        auditLogs: auditLogs.length,
      },
      payload,
    };
  }

  verifyBackupIntegrity(envelope: BackupEnvelope): boolean {
    const recalculated = crypto
      .createHmac("sha256", getBackupHmacSecret())
      .update(JSON.stringify(envelope.payload))
      .digest("hex");
    const a = Buffer.from(recalculated, "hex");
    const b = Buffer.from(envelope.hmacSha256, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async restoreFromBackup(adminUserId: string, envelope: BackupEnvelope) {
    if (!this.verifyBackupIntegrity(envelope)) {
      throw new AppError(HTTP_STATUS.BAD_REQUEST, "Backup HMAC-SHA256 integrity verification failed");
    }

    const certificates = (envelope.payload.certificates ?? []) as Array<{
      id: string;
      managedByUserId?: string | null;
      commonName: string;
      fingerprintSha256: string;
      validFrom: string;
      validTo: string;
      status: string;
    }>;
    const schedules = (envelope.payload.schedules ?? []) as Array<{
      id: string;
      patientId: string;
      compartmentId: string;
      timeOfDay: string;
      daysOfWeek: string;
      gracePeriodMinutes: number;
      isActive: boolean;
    }>;
    const caregiverLinks = (envelope.payload.caregiverLinks ?? []) as Array<{
      id: string;
      patientId: string;
      caregiverId: string;
      canEditSchedule: boolean;
      canViewLogs: boolean;
      revokedAt?: string | null;
    }>;

    let restoredCertificates = 0;
    let restoredSchedules = 0;
    let restoredCaregiverLinks = 0;

    await this.db.$transaction(async (tx) => {
      for (const cert of certificates) {
        await tx.tlsCertificate.upsert({
          where: { fingerprintSha256: cert.fingerprintSha256 },
          update: {
            commonName: cert.commonName,
            validFrom: new Date(cert.validFrom),
            validTo: new Date(cert.validTo),
            status: cert.status,
          },
          create: {
            id: cert.id,
            managedByUserId: cert.managedByUserId ?? adminUserId,
            commonName: cert.commonName,
            fingerprintSha256: cert.fingerprintSha256,
            validFrom: new Date(cert.validFrom),
            validTo: new Date(cert.validTo),
            status: cert.status,
          },
        });
        restoredCertificates++;
      }
      for (const sc of schedules) {
        await tx.medicationSchedule.upsert({
          where: { id: sc.id },
          update: {
            timeOfDay: sc.timeOfDay,
            daysOfWeek: sc.daysOfWeek,
            gracePeriodMinutes: sc.gracePeriodMinutes,
            isActive: sc.isActive,
          },
          create: {
            id: sc.id,
            patientId: sc.patientId,
            compartmentId: sc.compartmentId,
            timeOfDay: sc.timeOfDay,
            daysOfWeek: sc.daysOfWeek,
            gracePeriodMinutes: sc.gracePeriodMinutes,
            isActive: sc.isActive,
          },
        });
        restoredSchedules++;
      }
      for (const link of caregiverLinks) {
        await tx.caregiverLink.upsert({
          where: { patientId_caregiverId: { patientId: link.patientId, caregiverId: link.caregiverId } },
          update: {
            canEditSchedule: link.canEditSchedule,
            canViewLogs: link.canViewLogs,
            revokedAt: link.revokedAt ? new Date(link.revokedAt) : null,
          },
          create: {
            id: link.id,
            patientId: link.patientId,
            caregiverId: link.caregiverId,
            canEditSchedule: link.canEditSchedule,
            canViewLogs: link.canViewLogs,
            revokedAt: link.revokedAt ? new Date(link.revokedAt) : null,
          },
        });
        restoredCaregiverLinks++;
      }
      await tx.auditLog.create({
        data: {
          actorUserId: adminUserId,
          action: "SYSTEM_BACKUP_RESTORED",
          entityType: "System",
          entityId: adminUserId,
          detailsJson: JSON.stringify({
            restoredCertificates,
            restoredSchedules,
            restoredCaregiverLinks,
            backupTimestamp: envelope.generatedAtUtc,
          }),
        },
      });
    });

    return { status: "RESTORED", restoredCertificates, restoredSchedules, restoredCaregiverLinks };
  }

  // ---------- CSV & JSON Export / Import ----------
  async exportIntakeEvents(
    format: "csv" | "json",
    filters?: { patientId?: string; from?: Date; to?: Date }
  ) {
    const events = await this.db.intakeEvent.findMany({
      where: {
        ...(filters?.patientId ? { patientId: filters.patientId } : {}),
        ...(filters?.from || filters?.to
          ? {
              scheduledForUtc: {
                ...(filters.from ? { gte: filters.from } : {}),
                ...(filters.to ? { lte: filters.to } : {}),
              },
            }
          : {}),
      },
      orderBy: { scheduledForUtc: "asc" },
    });
    if (format === "json") {
      return { contentType: "application/json", body: JSON.stringify(events, null, 2) };
    }
    const header = "id,patientId,compartmentId,scheduledForUtc,status,massDeltaGrams,confirmationSource";
    const rows = events.map((e) =>
      [
        escapeCsvField(e.id),
        escapeCsvField(e.patientId),
        escapeCsvField(e.compartmentId),
        escapeCsvField(e.scheduledForUtc.toISOString()),
        escapeCsvField(e.status),
        escapeCsvField(e.massDeltaGrams ?? ""),
        escapeCsvField(e.confirmationSource),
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
    const created = await this.db.$transaction(
      items.map((item) => this.db.medicationSchedule.create({ data: item }))
    );
    await this.writeAudit(adminUserId, "SCHEDULES_IMPORTED", "MedicationSchedule", adminUserId, {
      importedCount: created.length,
    });
    return { importedCount: created.length };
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
        fingerprintSha256: input.fingerprintSha256.toLowerCase(),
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

  async listExpiringCertificates(days: number = DOMAIN_LIMITS.DEFAULT_CERT_EXPIRY_DAYS) {
    const cutoff = new Date(Date.now() + days * DOMAIN_LIMITS.MILLISECONDS_PER_DAY);
    return this.db.tlsCertificate.findMany({
      where: {
        status: "ACTIVE",
        validTo: { lte: cutoff },
      },
      orderBy: { validTo: "asc" },
    });
  }

  async listAuditLogs() {
    return this.db.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: DOMAIN_LIMITS.AUDIT_LOG_DEFAULT_LIMIT,
    });
  }
}
