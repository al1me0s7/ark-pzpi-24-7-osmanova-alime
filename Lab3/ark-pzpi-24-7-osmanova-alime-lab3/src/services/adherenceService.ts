import { Prisma, PrismaClient } from "@prisma/client";
import { DOMAIN_LIMITS, HTTP_STATUS, PRISMA_ERROR_CODES } from "../config/constants";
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
  adherenceLevel: "HIGH" | "MODERATE" | "LOW" | "NO_DATA";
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
   * Idempotently schedules an intake event, deriving authoritative patientId,
   * compartmentId, and slotCode from the persisted MedicationSchedule record.
   * Handles concurrent duplicate inserts (Prisma P2002) by returning deduplicated=true.
   */
  async scheduleIdempotentEvent(input: {
    scheduleId: string;
    scheduledForUtc: Date;
    compartmentId?: string;
    patientId?: string;
    slotCode?: string;
  }) {
    const schedule = await this.db.medicationSchedule.findUnique({
      where: { id: input.scheduleId },
      include: { compartment: true },
    });
    if (!schedule) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "Medication schedule not found");
    }

    const authoritativePatientId = schedule.patientId;
    const authoritativeCompartmentId = schedule.compartmentId;
    const authoritativeSlotCode = schedule.compartment.slotCode;

    if (input.patientId && input.patientId !== authoritativePatientId) {
      throw new AppError(HTTP_STATUS.BAD_REQUEST, "patientId does not match the referenced schedule");
    }
    if (input.compartmentId && input.compartmentId !== authoritativeCompartmentId) {
      throw new AppError(HTTP_STATUS.BAD_REQUEST, "compartmentId does not match the referenced schedule");
    }

    const idempotencyKey = this.buildIdempotencyKey(
      schedule.id,
      input.scheduledForUtc,
      authoritativeSlotCode
    );

    const existing = await this.db.intakeEvent.findUnique({ where: { idempotencyKey } });
    if (existing) {
      return { event: existing, deduplicated: true };
    }

    try {
      const created = await this.db.intakeEvent.create({
        data: {
          scheduleId: schedule.id,
          compartmentId: authoritativeCompartmentId,
          patientId: authoritativePatientId,
          scheduledForUtc: input.scheduledForUtc,
          idempotencyKey,
          status: "SCHEDULED",
          confirmationSource: "NONE",
        },
      });
      return { event: created, deduplicated: false };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === PRISMA_ERROR_CODES.UNIQUE_CONSTRAINT_VIOLATION
      ) {
        const raced = await this.db.intakeEvent.findUnique({ where: { idempotencyKey } });
        if (raced) {
          return { event: raced, deduplicated: true };
        }
      }
      throw err;
    }
  }

  /**
   * Records hardware telemetry (reed switch open + stabilized HX711 mass delta)
   * separately from explicit user confirmation.
   * Only negative mass delta (<= -threshold) indicates tablet removal;
   * refills (positive delta) never trigger UNCONFIRMED, and finalized events cannot be overwritten.
   */
  async recordDeviceTelemetry(
    eventId: string,
    input: { deviceOpenedAt: Date; massDeltaGrams?: number }
  ) {
    const current = await this.db.intakeEvent.findUnique({ where: { id: eventId } });
    if (!current) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "Intake event not found");
    }
    if (current.status === "CONFIRMED" || current.status === "MISSED") {
      throw new AppError(
        HTTP_STATUS.CONFLICT,
        `Cannot apply telemetry to finalized intake event (${current.status})`
      );
    }

    const massRemoved =
      typeof input.massDeltaGrams === "number" &&
      input.massDeltaGrams <= -DOMAIN_LIMITS.MASS_DETECTION_THRESHOLD_GRAMS;

    // Never downgrade UNCONFIRMED back to DEVICE_OPENED on subsequent telemetry without mass delta
    const nextStatus =
      current.status === "UNCONFIRMED" || massRemoved ? "UNCONFIRMED" : "DEVICE_OPENED";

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
   * Defaults to server UTC time and rejects excessive client clock drift (> +-5 min) or re-confirmation.
   */
  async confirmManualIntake(
    eventId: string,
    input: { confirmedAt?: Date; source: "BUTTON" | "APP" | "WEB"; now?: Date }
  ) {
    const current = await this.db.intakeEvent.findUnique({ where: { id: eventId } });
    if (!current) {
      throw new AppError(HTTP_STATUS.NOT_FOUND, "Intake event not found");
    }
    if (current.status === "CONFIRMED") {
      throw new AppError(HTTP_STATUS.CONFLICT, "Intake event is already confirmed");
    }

    const serverNow = input.now ?? new Date();
    const effectiveConfirmedAt = input.confirmedAt ?? serverNow;
    const driftMinutes =
      Math.abs(effectiveConfirmedAt.getTime() - serverNow.getTime()) /
      DOMAIN_LIMITS.MILLISECONDS_PER_MINUTE;

    if (driftMinutes > DOMAIN_LIMITS.MAX_CONFIRMATION_DRIFT_MINUTES) {
      throw new AppError(
        HTTP_STATUS.BAD_REQUEST,
        `confirmedAt diverges from server UTC time by more than ${DOMAIN_LIMITS.MAX_CONFIRMATION_DRIFT_MINUTES} minutes`
      );
    }

    return this.db.intakeEvent.update({
      where: { id: eventId },
      data: {
        manualConfirmedAt: effectiveConfirmedAt,
        confirmationSource: input.source,
        status: "CONFIRMED",
      },
    });
  }

  /**
   * Computes adherence percentage, overdue MISSED events, unconfirmed aggregates,
   * mean delay, and standard deviation over an optional [from, to] time range.
   * Excludes future scheduled events (> now) from the denominator.
   */
  async computePatientAdherence(
    patientId: string,
    options?: { from?: Date; to?: Date; now?: Date }
  ): Promise<AdherenceMetrics> {
    const now = options?.now ?? new Date();
    const upperBound = options?.to && options.to < now ? options.to : now;

    const events = await this.db.intakeEvent.findMany({
      where: {
        patientId,
        scheduledForUtc: {
          ...(options?.from ? { gte: options.from } : {}),
          lte: upperBound,
        },
      },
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
        adherenceLevel: "NO_DATA",
      };
    }

    let confirmedOnTimeCount = 0;
    let confirmedDelayedCount = 0;
    let unconfirmedDeviceCount = 0;
    let missedCount = 0;
    const delays: number[] = [];

    for (const evt of events) {
      const grace = evt.schedule.gracePeriodMinutes ?? DOMAIN_LIMITS.DEFAULT_GRACE_PERIOD_MINUTES;

      if (evt.status === "CONFIRMED" && evt.manualConfirmedAt) {
        const signedDeltaMin =
          (evt.manualConfirmedAt.getTime() - evt.scheduledForUtc.getTime()) /
          DOMAIN_LIMITS.MILLISECONDS_PER_MINUTE;
        const absDelayForStats = Math.max(0, signedDeltaMin);
        delays.push(absDelayForStats);

        // Enforce both lower bound (-EARLY_CONFIRMATION_WINDOW_MINUTES) and upper bound (+grace)
        if (
          signedDeltaMin >= -DOMAIN_LIMITS.EARLY_CONFIRMATION_WINDOW_MINUTES &&
          signedDeltaMin <= grace
        ) {
          confirmedOnTimeCount++;
        } else {
          confirmedDelayedCount++;
        }
      } else if (evt.status === "UNCONFIRMED" || evt.status === "DEVICE_OPENED") {
        unconfirmedDeviceCount++;
      } else if (evt.status === "MISSED") {
        missedCount++;
      } else if (evt.status === "SCHEDULED") {
        const deadlineMs =
          evt.scheduledForUtc.getTime() + grace * DOMAIN_LIMITS.MILLISECONDS_PER_MINUTE;
        if (now.getTime() > deadlineMs) {
          missedCount++;
        }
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
