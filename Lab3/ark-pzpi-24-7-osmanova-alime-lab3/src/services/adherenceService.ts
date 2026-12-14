import { PrismaClient } from "@prisma/client";
import { DOMAIN_LIMITS, HTTP_STATUS } from "../config/constants";
import { AppError } from "../middleware/errorHandler";

export interface AdherenceMetrics {
  totalEvents: number;
  confirmedOnTimeCount: number;
  confirmedDelayedCount: number;
  unconfirmedDeviceCount: number;
  missedCount: number;
  adherencePercent: number;
  averageDelayMinutes: number;
  stdDevDelayMinutes: number;
  adherenceLevel: "HIGH" | "MODERATE" | "LOW";
}

/**
 * Core domain business logic for medication schedule idempotency,
 * separated device/mass/confirmation state handling, and mathematical adherence analytics.
 */
export class AdherenceService {
  constructor(private readonly db: PrismaClient) {}

  buildIdempotencyKey(scheduleId: string, scheduledForUtc: Date, slotCode: string): string {
    const dateKey = scheduledForUtc.toISOString().slice(0, 16);
    return `${scheduleId}:${slotCode}:${dateKey}`;
  }

  /**
   * Idempotently schedules an intake event (prevents duplicate reminders for the same slot/time).
   */
  async scheduleIdempotentEvent(input: {
    scheduleId: string;
    compartmentId: string;
    patientId: string;
    slotCode: string;
    scheduledForUtc: Date;
  }) {
    const idempotencyKey = this.buildIdempotencyKey(
      input.scheduleId,
      input.scheduledForUtc,
      input.slotCode
    );
    const existing = await this.db.intakeEvent.findUnique({ where: { idempotencyKey } });
    if (existing) {
      return { event: existing, deduplicated: true };
    }
    const created = await this.db.intakeEvent.create({
      data: {
        scheduleId: input.scheduleId,
        compartmentId: input.compartmentId,
        patientId: input.patientId,
        scheduledForUtc: input.scheduledForUtc,
        idempotencyKey,
        status: "SCHEDULED",
        confirmationSource: "NONE",
      },
    });
    return { event: created, deduplicated: false };
  }

  /**
   * Records hardware telemetry (reed switch open + stabilized HX711 mass delta)
   * separately from explicit user confirmation.
   */
  async recordDeviceTelemetry(
    eventId: string,
    input: { deviceOpenedAt: Date; massDeltaGrams?: number }
  ) {
    const current = await this.db.intakeEvent.findUnique({ where: { id: eventId } });
    if (!current) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "Intake event not found");
    }

    const massRemoved =
      typeof input.massDeltaGrams === "number" &&
      Math.abs(input.massDeltaGrams) >= DOMAIN_LIMITS.MASS_DETECTION_THRESHOLD_GRAMS;

    // Hardware action alone never sets CONFIRMED; it marks DEVICE_OPENED or UNCONFIRMED (mass removed without manual confirm)
    const nextStatus =
      current.status === "CONFIRMED"
        ? "CONFIRMED"
        : massRemoved
          ? "UNCONFIRMED"
          : "DEVICE_OPENED";

    return this.db.intakeEvent.update({
      where: { id: eventId },
      data: {
        deviceOpenedAt: input.deviceOpenedAt,
        massDeltaGrams: input.massDeltaGrams ?? current.massDeltaGrams,
        status: nextStatus,
      },
    });
  }

  /**
   * Records explicit user confirmation (button, mobile app, or web) separately from hardware opening.
   */
  async confirmManualIntake(
    eventId: string,
    input: { confirmedAt: Date; source: "BUTTON" | "APP" | "WEB" }
  ) {
    const current = await this.db.intakeEvent.findUnique({ where: { id: eventId } });
    if (!current) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "Intake event not found");
    }

    return this.db.intakeEvent.update({
      where: { id: eventId },
      data: {
        manualConfirmedAt: input.confirmedAt,
        confirmationSource: input.source,
        status: "CONFIRMED",
      },
    });
  }

  /**
   * Computes adherence percentage, missed/unconfirmed aggregates, mean delay, and standard deviation.
   */
  async computePatientAdherence(patientId: string): Promise<AdherenceMetrics> {
    const events = await this.db.intakeEvent.findMany({
      where: { patientId },
      include: { schedule: true },
    });

    if (events.length === 0) {
      return {
        totalEvents: 0,
        confirmedOnTimeCount: 0,
        confirmedDelayedCount: 0,
        unconfirmedDeviceCount: 0,
        missedCount: 0,
        adherencePercent: 0,
        averageDelayMinutes: 0,
        stdDevDelayMinutes: 0,
        adherenceLevel: "LOW",
      };
    }

    let confirmedOnTimeCount = 0;
    let confirmedDelayedCount = 0;
    let unconfirmedDeviceCount = 0;
    let missedCount = 0;
    const delays: number[] = [];

    for (const evt of events) {
      if (evt.status === "CONFIRMED" && evt.manualConfirmedAt) {
        const delayMin = Math.max(
          0,
          (evt.manualConfirmedAt.getTime() - evt.scheduledForUtc.getTime()) /
            DOMAIN_LIMITS.MILLISECONDS_PER_MINUTE
        );
        delays.push(delayMin);
        const grace = evt.schedule.gracePeriodMinutes ?? DOMAIN_LIMITS.DEFAULT_GRACE_PERIOD_MINUTES;
        if (delayMin <= grace) {
          confirmedOnTimeCount++;
        } else {
          confirmedDelayedCount++;
        }
      } else if (
        evt.status === "UNCONFIRMED" ||
        evt.status === "DEVICE_OPENED" ||
        evt.status === "MASS_REMOVED"
      ) {
        unconfirmedDeviceCount++;
      } else if (evt.status === "MISSED") {
        missedCount++;
      }
    }

    const adherencePercent = Number(
      ((confirmedOnTimeCount * DOMAIN_LIMITS.PERCENT_MULTIPLIER) / events.length).toFixed(1)
    );
    const averageDelayMinutes =
      delays.length > 0
        ? Number((delays.reduce((acc, v) => acc + v, 0) / delays.length).toFixed(2))
        : 0;
    const variance =
      delays.length > 0
        ? delays.reduce((acc, v) => acc + Math.pow(v - averageDelayMinutes, 2), 0) / delays.length
        : 0;
    const stdDevDelayMinutes = Number(Math.sqrt(variance).toFixed(2));

    const adherenceLevel =
      adherencePercent >= DOMAIN_LIMITS.HIGH_ADHERENCE_THRESHOLD_PERCENT
        ? "HIGH"
        : adherencePercent >= DOMAIN_LIMITS.MODERATE_ADHERENCE_THRESHOLD_PERCENT
          ? "MODERATE"
          : "LOW";

    return {
      totalEvents: events.length,
      confirmedOnTimeCount,
      confirmedDelayedCount,
      unconfirmedDeviceCount,
      missedCount,
      adherencePercent,
      averageDelayMinutes,
      stdDevDelayMinutes,
      adherenceLevel,
    };
  }
}
