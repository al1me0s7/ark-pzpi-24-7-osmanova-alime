import { NextFunction, Request, Response } from "express";
import { HTTP_STATUS } from "../config/constants";
import { AppError } from "../middleware/errorHandler";
import { DoseGuardRepository } from "../repositories";
import {
  createCaregiverLinkSchema,
  createCertificateSchema,
  createCompartmentSchema,
  createDeviceSchema,
  createIntakeEventSchema,
  createScheduleSchema,
  createUserSchema,
  updateIntakeEventSchema,
  updateUserSchema,
} from "../schemas/validation";

/**
 * REST API controllers validating client payloads and delegating persistence to Prisma repository.
 */
export class DoseGuardController {
  constructor(private readonly repo: DoseGuardRepository) {}

  health = (_req: Request, res: Response): void => {
    res.status(HTTP_STATUS.OK).json({ status: "ok", service: "doseguard-api", version: "1.0.0" });
  };

  // ---------- Users ----------
  createUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createUserSchema.parse(req.body);
      const user = await this.repo.createUser(dto);
      await this.repo.writeAuditLog({
        actorUserId: user.id,
        action: "USER_CREATED",
        entityType: "User",
        entityId: user.id,
        details: { role: user.role, timezone: user.timezone },
      });
      res.status(HTTP_STATUS.CREATED).json(user);
    } catch (err) {
      next(err);
    }
  };

  listUsers = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const users = await this.repo.listUsers();
      res.status(HTTP_STATUS.OK).json(users);
    } catch (err) {
      next(err);
    }
  };

  getUserById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = await this.repo.findUserById(String(req.params.id));
      if (!user) {
        throw new AppError(HTTP_STATUS.NOT_FOUND, "User not found");
      }
      res.status(HTTP_STATUS.OK).json(user);
    } catch (err) {
      next(err);
    }
  };

  updateUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = updateUserSchema.parse(req.body);
      const updated = await this.repo.updateUser(String(req.params.id), dto);
      res.status(HTTP_STATUS.OK).json(updated);
    } catch (err) {
      next(err);
    }
  };

  deleteUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const targetId = String(req.params.id);
      await this.repo.deleteUser(targetId);
      await this.repo.writeAuditLog({
        action: "USER_DELETED",
        entityType: "User",
        entityId: targetId,
        details: { deletedUserId: targetId },
      });
      res.status(HTTP_STATUS.NO_CONTENT).send();
    } catch (err) {
      next(err);
    }
  };

  // ---------- Devices & Compartments ----------
  createDevice = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createDeviceSchema.parse(req.body);
      const device = await this.repo.createDevice(dto);
      res.status(HTTP_STATUS.CREATED).json(device);
    } catch (err) {
      next(err);
    }
  };

  listDevices = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ownerId = typeof req.query.ownerId === "string" ? req.query.ownerId : undefined;
      const devices = await this.repo.listDevices(ownerId);
      res.status(HTTP_STATUS.OK).json(devices);
    } catch (err) {
      next(err);
    }
  };

  createCompartment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createCompartmentSchema.parse(req.body);
      const compartment = await this.repo.createCompartment(dto);
      res.status(HTTP_STATUS.CREATED).json(compartment);
    } catch (err) {
      next(err);
    }
  };

  listCompartments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const deviceId = typeof req.query.deviceId === "string" ? req.query.deviceId : undefined;
      const compartments = await this.repo.listCompartments(deviceId);
      res.status(HTTP_STATUS.OK).json(compartments);
    } catch (err) {
      next(err);
    }
  };

  // ---------- Schedules ----------
  createSchedule = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createScheduleSchema.parse(req.body);
      const schedule = await this.repo.createSchedule(dto);
      res.status(HTTP_STATUS.CREATED).json(schedule);
    } catch (err) {
      next(err);
    }
  };

  listSchedules = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = typeof req.query.patientId === "string" ? req.query.patientId : undefined;
      const schedules = await this.repo.listSchedules(patientId);
      res.status(HTTP_STATUS.OK).json(schedules);
    } catch (err) {
      next(err);
    }
  };

  deleteSchedule = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.repo.deleteSchedule(String(req.params.id));
      res.status(HTTP_STATUS.NO_CONTENT).send();
    } catch (err) {
      next(err);
    }
  };

  // ---------- Intake Events ----------
  createIntakeEvent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createIntakeEventSchema.parse(req.body);
      const event = await this.repo.createIntakeEvent({
        scheduleId: dto.scheduleId,
        compartmentId: dto.compartmentId,
        patientId: dto.patientId,
        scheduledForUtc: new Date(dto.scheduledForUtc),
        idempotencyKey: dto.idempotencyKey,
        status: dto.status,
        deviceOpenedAt: dto.deviceOpenedAt ? new Date(dto.deviceOpenedAt) : undefined,
        massDeltaGrams: dto.massDeltaGrams,
        manualConfirmedAt: dto.manualConfirmedAt ? new Date(dto.manualConfirmedAt) : undefined,
        confirmationSource: dto.confirmationSource,
      });
      res.status(HTTP_STATUS.CREATED).json(event);
    } catch (err) {
      next(err);
    }
  };

  listIntakeEvents = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = typeof req.query.patientId === "string" ? req.query.patientId : undefined;
      const events = await this.repo.listIntakeEvents(patientId);
      res.status(HTTP_STATUS.OK).json(events);
    } catch (err) {
      next(err);
    }
  };

  updateIntakeEvent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = updateIntakeEventSchema.parse(req.body);
      const updated = await this.repo.updateIntakeEvent(String(req.params.id), {
        status: dto.status,
        deviceOpenedAt: dto.deviceOpenedAt ? new Date(dto.deviceOpenedAt) : undefined,
        massDeltaGrams: dto.massDeltaGrams,
        manualConfirmedAt: dto.manualConfirmedAt ? new Date(dto.manualConfirmedAt) : undefined,
        confirmationSource: dto.confirmationSource,
      });
      res.status(HTTP_STATUS.OK).json(updated);
    } catch (err) {
      next(err);
    }
  };

  // ---------- Caregiver Links ----------
  createCaregiverLink = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createCaregiverLinkSchema.parse(req.body);
      if (dto.patientId === dto.caregiverId) {
        throw new AppError(HTTP_STATUS.BAD_REQUEST, "Patient and caregiver must be distinct users");
      }
      const link = await this.repo.createCaregiverLink(dto);
      await this.repo.writeAuditLog({
        actorUserId: dto.patientId,
        action: "CAREGIVER_LINK_CREATED",
        entityType: "CaregiverLink",
        entityId: link.id,
        details: { caregiverId: dto.caregiverId, canEditSchedule: dto.canEditSchedule },
      });
      res.status(HTTP_STATUS.CREATED).json(link);
    } catch (err) {
      next(err);
    }
  };

  listCaregiverLinks = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = typeof req.query.patientId === "string" ? req.query.patientId : undefined;
      const links = await this.repo.listCaregiverLinks(patientId);
      res.status(HTTP_STATUS.OK).json(links);
    } catch (err) {
      next(err);
    }
  };

  // ---------- Audit Logs & TLS Certificates ----------
  listAuditLogs = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const logs = await this.repo.listAuditLogs();
      res.status(HTTP_STATUS.OK).json(logs);
    } catch (err) {
      next(err);
    }
  };

  createCertificate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = createCertificateSchema.parse(req.body);
      const cert = await this.repo.createCertificate({
        managedByUserId: dto.managedByUserId,
        commonName: dto.commonName,
        fingerprintSha256: dto.fingerprintSha256,
        validFrom: new Date(dto.validFrom),
        validTo: new Date(dto.validTo),
        status: dto.status,
      });
      await this.repo.writeAuditLog({
        actorUserId: dto.managedByUserId,
        action: "TLS_CERTIFICATE_REGISTERED",
        entityType: "TlsCertificate",
        entityId: cert.id,
        details: { commonName: cert.commonName, status: cert.status },
      });
      res.status(HTTP_STATUS.CREATED).json(cert);
    } catch (err) {
      next(err);
    }
  };

  listCertificates = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const certs = await this.repo.listCertificates();
      res.status(HTTP_STATUS.OK).json(certs);
    } catch (err) {
      next(err);
    }
  };
}
