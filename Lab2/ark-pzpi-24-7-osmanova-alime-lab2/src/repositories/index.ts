import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import { DOMAIN_LIMITS } from "../config/constants";

const PASSWORD_SALT_BYTES = 16;
const PASSWORD_KEY_LENGTH = 64;

/**
 * Data access layer encapsulating all Prisma ORM operations for DoseGuard entities.
 */
export class DoseGuardRepository {
  constructor(private readonly db: PrismaClient) {}

  // ---------- Users ----------
  async createUser(input: {
    email: string;
    password: string;
    fullName: string;
    role: string;
    locale: string;
    timezone: string;
    unitSystem: string;
  }) {
    const salt = crypto.randomBytes(PASSWORD_SALT_BYTES).toString("hex");
    const derivedKey = crypto
      .scryptSync(input.password, salt, PASSWORD_KEY_LENGTH)
      .toString("hex");
    const passwordHash = `${salt}:${derivedKey}`;
    return this.db.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash,
        fullName: input.fullName,
        role: input.role,
        locale: input.locale,
        timezone: input.timezone,
        unitSystem: input.unitSystem,
      },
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
    });
  }

  async listUsers(limit = DOMAIN_LIMITS.DEFAULT_PAGE_SIZE) {
    const safeLimit = Math.min(Math.max(1, limit), DOMAIN_LIMITS.MAX_PAGE_SIZE);
    return this.db.user.findMany({
      take: safeLimit,
      orderBy: { createdAt: "desc" },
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
    });
  }

  async findUserById(id: string) {
    return this.db.user.findUnique({
      where: { id },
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
    });
  }

  async updateUser(
    id: string,
    data: { fullName?: string; locale?: string; timezone?: string; unitSystem?: string }
  ) {
    return this.db.user.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        locale: true,
        timezone: true,
        unitSystem: true,
        updatedAt: true,
      },
    });
  }

  async deleteUser(id: string) {
    return this.db.user.delete({ where: { id } });
  }

  // ---------- Devices & Compartments ----------
  async createDevice(data: {
    serialNumber: string;
    ownerId: string;
    firmwareVersion: string;
    rtcBatteryOk: boolean;
  }) {
    return this.db.pillboxDevice.create({
      data,
      include: { compartments: true },
    });
  }

  async listDevices(ownerId?: string) {
    return this.db.pillboxDevice.findMany({
      where: ownerId ? { ownerId } : undefined,
      include: { compartments: true },
      orderBy: { createdAt: "desc" },
    });
  }

  async createCompartment(data: {
    deviceId: string;
    slotCode: string;
    medicationName: string;
    dosageMg: number;
    tareMassGrams: number;
  }) {
    return this.db.compartment.create({ data });
  }

  async listCompartments(deviceId?: string) {
    return this.db.compartment.findMany({
      where: deviceId ? { deviceId } : undefined,
      orderBy: { slotCode: "asc" },
    });
  }

  // ---------- Medication Schedules ----------
  async createSchedule(data: {
    patientId: string;
    compartmentId: string;
    timeOfDay: string;
    daysOfWeek: string;
    gracePeriodMinutes: number;
  }) {
    return this.db.medicationSchedule.create({
      data,
      include: { compartment: true },
    });
  }

  async listSchedules(patientId?: string) {
    return this.db.medicationSchedule.findMany({
      where: patientId ? { patientId } : undefined,
      include: { compartment: true },
      orderBy: { timeOfDay: "asc" },
    });
  }

  async deleteSchedule(id: string) {
    return this.db.medicationSchedule.delete({ where: { id } });
  }

  // ---------- Intake Events (Separated Device / Mass / Confirmation) ----------
  async createIntakeEvent(data: {
    scheduleId: string;
    compartmentId: string;
    patientId: string;
    scheduledForUtc: Date;
    idempotencyKey: string;
    status: string;
    deviceOpenedAt?: Date;
    massDeltaGrams?: number;
    manualConfirmedAt?: Date;
    confirmationSource: string;
  }) {
    return this.db.intakeEvent.create({ data });
  }

  async listIntakeEvents(patientId?: string) {
    return this.db.intakeEvent.findMany({
      where: patientId ? { patientId } : undefined,
      orderBy: { scheduledForUtc: "desc" },
    });
  }

  async updateIntakeEvent(
    id: string,
    data: {
      status?: string;
      deviceOpenedAt?: Date;
      massDeltaGrams?: number;
      manualConfirmedAt?: Date;
      confirmationSource?: string;
    }
  ) {
    return this.db.intakeEvent.update({ where: { id }, data });
  }

  // ---------- Caregiver Links ----------
  async createCaregiverLink(data: {
    patientId: string;
    caregiverId: string;
    canEditSchedule: boolean;
    canViewLogs: boolean;
  }) {
    return this.db.caregiverLink.create({ data });
  }

  async listCaregiverLinks(patientId?: string) {
    return this.db.caregiverLink.findMany({
      where: patientId ? { patientId } : undefined,
      orderBy: { createdAt: "desc" },
    });
  }

  // ---------- Audit Trail & TLS Certificates ----------
  async writeAuditLog(data: {
    actorUserId?: string;
    action: string;
    entityType: string;
    entityId: string;
    details: Record<string, unknown>;
  }) {
    return this.db.auditLog.create({
      data: {
        actorUserId: data.actorUserId ?? null,
        action: data.action,
        entityType: data.entityType,
        entityId: data.entityId,
        detailsJson: JSON.stringify(data.details),
      },
    });
  }

  async listAuditLogs(limit = DOMAIN_LIMITS.DEFAULT_PAGE_SIZE) {
    const safeLimit = Math.min(Math.max(1, limit), DOMAIN_LIMITS.MAX_PAGE_SIZE);
    return this.db.auditLog.findMany({
      take: safeLimit,
      orderBy: { createdAt: "desc" },
    });
  }

  async createCertificate(data: {
    managedByUserId?: string;
    commonName: string;
    fingerprintSha256: string;
    validFrom: Date;
    validTo: Date;
    status: string;
  }) {
    return this.db.tlsCertificate.create({
      data: {
        managedByUserId: data.managedByUserId ?? null,
        commonName: data.commonName,
        fingerprintSha256: data.fingerprintSha256,
        validFrom: data.validFrom,
        validTo: data.validTo,
        status: data.status,
      },
    });
  }

  async listCertificates() {
    return this.db.tlsCertificate.findMany({
      orderBy: { createdAt: "desc" },
    });
  }
}
