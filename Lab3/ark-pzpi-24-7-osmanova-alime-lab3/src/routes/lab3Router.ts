import { PrismaClient } from "@prisma/client";
import { NextFunction, Response, Router } from "express";
import { DOMAIN_LIMITS, HTTP_STATUS, UserRole } from "../config/constants";
import {
  AuthenticatedRequest,
  hashPassword,
  requireAuth,
  requireRoles,
  signJwt,
  verifyPassword,
} from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { createLoginRateLimiter } from "../middleware/security";
import {
  adminUpdateUserSchema,
  confirmIntakeSchema,
  importSchedulesSchema,
  llmSummaryRequestSchema,
  loginSchema,
  registerCertSchema,
  registerSchema,
  restoreBackupSchema,
  scheduleEventSchema,
  telemetrySchema,
} from "../schemas/validation";
import { AdherenceService } from "../services/adherenceService";
import { AdminService } from "../services/adminService";
import { I18nService } from "../services/i18nService";
import { LlmSummaryService } from "../services/llmSummaryService";

export function createLab3Router(db: PrismaClient): Router {
  const router = Router();
  const i18n = new I18nService();
  const adherenceService = new AdherenceService(db);
  const llmService = new LlmSummaryService(db, adherenceService, i18n);
  const adminService = new AdminService(db, i18n);
  const loginRateLimiter = createLoginRateLimiter();

  async function assertPatientDataAccess(
    req: AuthenticatedRequest,
    patientId: string,
    mode: "read" | "write" = "read"
  ): Promise<void> {
    if (!req.user) {
      throw new AppError(HTTP_STATUS.UNAUTHORIZED, "Authentication required");
    }
    if (req.user.role === "ADMIN" || req.user.sub === patientId) {
      return;
    }
    if (req.user.role === "CAREGIVER") {
      const link = await db.caregiverLink.findUnique({
        where: { patientId_caregiverId: { patientId, caregiverId: req.user.sub } },
      });
      const permitted = mode === "write" ? link?.canEditSchedule : link?.canViewLogs;
      if (link && permitted && !link.revokedAt) {
        return;
      }
    }
    throw new AppError(HTTP_STATUS.FORBIDDEN, "Access to patient records denied");
  }

  function parseOptionalDate(raw: unknown, fieldName: string): Date | undefined {
    if (typeof raw !== "string" || raw.trim() === "") {
      return undefined;
    }
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(HTTP_STATUS.BAD_REQUEST, `Invalid ISO date for ${fieldName}`);
    }
    return parsed;
  }

  // ---------- Health & Auth ----------
  router.get("/health", (_req, res) => {
    res.status(HTTP_STATUS.OK).json({ status: "ok", service: "doseguard-lab3" });
  });

  // Public registration strictly permits PATIENT or CAREGIVER (never ADMIN)
  router.post("/auth/register", async (req, res: Response, next: NextFunction) => {
    try {
      const dto = registerSchema.parse(req.body);
      const user = await db.user.create({
        data: {
          email: dto.email.toLowerCase(),
          passwordHash: hashPassword(dto.password),
          fullName: dto.fullName,
          role: dto.role,
          locale: dto.locale,
          timezone: dto.timezone,
          unitSystem: dto.unitSystem,
        },
        select: { id: true, email: true, fullName: true, role: true, locale: true, timezone: true, unitSystem: true },
      });
      const token = signJwt(user.id, user.email, user.role as UserRole);
      await adminService.writeAudit(user.id, "USER_REGISTERED", "User", user.id, { role: user.role });
      res.status(HTTP_STATUS.CREATED).json({ user, token });
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/login", loginRateLimiter, async (req, res: Response, next: NextFunction) => {
    try {
      const dto = loginSchema.parse(req.body);
      const user = await db.user.findUnique({ where: { email: dto.email.toLowerCase() } });
      if (!user) {
        throw new AppError(HTTP_STATUS.UNAUTHORIZED, "Invalid email or password");
      }
      if (user.passwordHash === "REVOKED" || user.passwordHash.startsWith("BLOCKED:")) {
        throw new AppError(HTTP_STATUS.FORBIDDEN, "User account is disabled or anonymized");
      }
      if (!verifyPassword(dto.password, user.passwordHash)) {
        throw new AppError(HTTP_STATUS.UNAUTHORIZED, "Invalid email or password");
      }
      const token = signJwt(user.id, user.email, user.role as UserRole);
      res.status(HTTP_STATUS.OK).json({
        token,
        user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role },
      });
    } catch (err) {
      next(err);
    }
  });

  // ---------- Business Logic: Idempotent Events, Telemetry, Confirmation, Analytics, LLM ----------
  router.post("/intake-events/schedule", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const dto = scheduleEventSchema.parse(req.body);
      const schedule = await db.medicationSchedule.findUnique({
        where: { id: dto.scheduleId },
        select: { patientId: true },
      });
      if (!schedule) {
        throw new AppError(HTTP_STATUS.NOT_FOUND, "Medication schedule not found");
      }
      await assertPatientDataAccess(req, schedule.patientId, "write");

      const result = await adherenceService.scheduleIdempotentEvent({
        scheduleId: dto.scheduleId,
        compartmentId: dto.compartmentId,
        patientId: dto.patientId,
        slotCode: dto.slotCode,
        scheduledForUtc: new Date(dto.scheduledForUtc),
      });
      if (!result.deduplicated) {
        await adminService.writeAudit(req.user!.sub, "INTAKE_EVENT_SCHEDULED", "IntakeEvent", result.event.id, {
          scheduleId: dto.scheduleId,
        });
      }
      res.status(result.deduplicated ? HTTP_STATUS.OK : HTTP_STATUS.CREATED).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/intake-events/:id/telemetry", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const eventId = String(req.params.id);
      const existing = await db.intakeEvent.findUnique({
        where: { id: eventId },
        select: { patientId: true },
      });
      if (!existing) {
        throw new AppError(HTTP_STATUS.NOT_FOUND, "Intake event not found");
      }
      await assertPatientDataAccess(req, existing.patientId, "write");

      const dto = telemetrySchema.parse(req.body);
      const updated = await adherenceService.recordDeviceTelemetry(eventId, {
        deviceOpenedAt: new Date(dto.deviceOpenedAt),
        massDeltaGrams: dto.massDeltaGrams,
      });
      await adminService.writeAudit(req.user!.sub, "INTAKE_TELEMETRY_RECORDED", "IntakeEvent", updated.id, {
        status: updated.status,
        massDeltaGrams: dto.massDeltaGrams ?? null,
      });
      res.status(HTTP_STATUS.OK).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/intake-events/:id/confirm", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const eventId = String(req.params.id);
      const existing = await db.intakeEvent.findUnique({
        where: { id: eventId },
        select: { patientId: true },
      });
      if (!existing) {
        throw new AppError(HTTP_STATUS.NOT_FOUND, "Intake event not found");
      }
      await assertPatientDataAccess(req, existing.patientId, "write");

      const dto = confirmIntakeSchema.parse(req.body);
      const updated = await adherenceService.confirmManualIntake(eventId, {
        confirmedAt: dto.confirmedAt ? new Date(dto.confirmedAt) : undefined,
        source: dto.source,
      });
      await adminService.writeAudit(req.user!.sub, "INTAKE_EVENT_CONFIRMED", "IntakeEvent", updated.id, {
        source: dto.source,
      });
      res.status(HTTP_STATUS.OK).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.get("/patients/:patientId/adherence", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const patientId = String(req.params.patientId);
      await assertPatientDataAccess(req, patientId, "read");
      const from = parseOptionalDate(req.query.from, "from");
      const to = parseOptionalDate(req.query.to, "to");
      const metrics = await adherenceService.computePatientAdherence(patientId, { from, to });
      res.status(HTTP_STATUS.OK).json(metrics);
    } catch (err) {
      next(err);
    }
  });

  router.post("/patients/:patientId/llm-summary", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const patientId = String(req.params.patientId);
      await assertPatientDataAccess(req, patientId, "read");
      const dto = llmSummaryRequestSchema.parse(req.body);
      const summary = await llmService.generateScheduleAndJournalSummary({
        patientId,
        locale: dto.locale,
        userQuestion: dto.userQuestion,
      });
      res.status(HTTP_STATUS.OK).json(summary);
    } catch (err) {
      next(err);
    }
  });

  // ---------- i18n Utility Endpoint ----------
  router.get("/i18n/preview", (req, res) => {
    const locale = i18n.normalizeLocale(typeof req.query.locale === "string" ? req.query.locale : undefined);
    const timezone = typeof req.query.timezone === "string" ? req.query.timezone : "Europe/Kyiv";
    const unitSystem = i18n.normalizeUnitSystem(
      typeof req.query.unitSystem === "string" ? req.query.unitSystem : undefined
    );
    res.status(HTTP_STATUS.OK).json({
      locale,
      unitSystem,
      direction: i18n.getTextDirection(locale),
      time: i18n.formatDateTime(new Date("2026-12-14T08:30:00.000Z"), locale, timezone),
      sampleMass: i18n.convertMass(10, unitSystem),
      sampleVolume: i18n.convertVolume(15, unitSystem),
      sortedMedications: i18n.sortLocalized(["Ібупрофен", "Аспірин", "Магній B6", "Євро-Віт"], locale),
    });
  });

  // ---------- GDPR (Authenticated User Self-Service) ----------
  router.get("/gdpr/export", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await adminService.exportUserPersonalData(req.user!.sub);
      res.status(HTTP_STATUS.OK).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/gdpr/forget", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const locale = i18n.normalizeLocale(typeof req.query.locale === "string" ? req.query.locale : undefined);
      const result = await adminService.anonymizeUserGdpr(req.user!.sub, locale);
      res.status(HTTP_STATUS.OK).json(result);
    } catch (err) {
      next(err);
    }
  });

  // ---------- System Administration (RBAC: ADMIN only -> 403 for others) ----------
  router.get("/admin/users", requireAuth, requireRoles("ADMIN"), async (_req, res, next) => {
    try {
      const users = await adminService.listUsers();
      res.status(HTTP_STATUS.OK).json(users);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/admin/users/:id", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const dto = adminUpdateUserSchema.parse(req.body);
      const updated = await adminService.updateUserAdmin(req.user!.sub, String(req.params.id), dto);
      res.status(HTTP_STATUS.OK).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/backup", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const backup = await adminService.createHmacBackup(req.user!.sub);
      res.status(HTTP_STATUS.CREATED).json(backup);
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/restore", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const dto = restoreBackupSchema.parse(req.body);
      const restored = await adminService.restoreFromBackup(req.user!.sub, dto);
      res.status(HTTP_STATUS.OK).json(restored);
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/export", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const format = req.query.format === "csv" ? "csv" : "json";
      const patientId = typeof req.query.patientId === "string" ? req.query.patientId : undefined;
      const from = parseOptionalDate(req.query.from, "from");
      const to = parseOptionalDate(req.query.to, "to");
      const exported = await adminService.exportIntakeEvents(format, { patientId, from, to });
      res.setHeader("Content-Type", exported.contentType);
      res.status(HTTP_STATUS.OK).send(exported.body);
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/import", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const dto = importSchedulesSchema.parse(req.body);
      const result = await adminService.importSchedulesJson(req.user!.sub, dto.items);
      res.status(HTTP_STATUS.CREATED).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/certificates", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const dto = registerCertSchema.parse(req.body);
      const cert = await adminService.registerCertificate(req.user!.sub, {
        commonName: dto.commonName,
        fingerprintSha256: dto.fingerprintSha256,
        validFrom: new Date(dto.validFrom),
        validTo: new Date(dto.validTo),
      });
      res.status(HTTP_STATUS.CREATED).json(cert);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/admin/certificates/:id/revoke", requireAuth, requireRoles("ADMIN"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const revoked = await adminService.revokeCertificate(req.user!.sub, String(req.params.id));
      res.status(HTTP_STATUS.OK).json(revoked);
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/certificates", requireAuth, requireRoles("ADMIN"), async (_req, res, next) => {
    try {
      const certs = await adminService.listCertificates();
      res.status(HTTP_STATUS.OK).json(certs);
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/certificates/expiring", requireAuth, requireRoles("ADMIN"), async (req, res, next) => {
    try {
      const rawDays = Number(req.query.days ?? DOMAIN_LIMITS.DEFAULT_CERT_EXPIRY_DAYS);
      const days = Number.isFinite(rawDays) && rawDays > 0 ? rawDays : DOMAIN_LIMITS.DEFAULT_CERT_EXPIRY_DAYS;
      const certs = await adminService.listExpiringCertificates(days);
      res.status(HTTP_STATUS.OK).json(certs);
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/audit-logs", requireAuth, requireRoles("ADMIN"), async (_req, res, next) => {
    try {
      const logs = await adminService.listAuditLogs();
      res.status(HTTP_STATUS.OK).json(logs);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
