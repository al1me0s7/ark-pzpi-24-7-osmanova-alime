import { PrismaClient } from "@prisma/client";
import { HTTP_STATUS, SupportedLocale } from "../config/constants";
import { AppError } from "../middleware/errorHandler";
import { AdherenceService } from "./adherenceService";
import { I18nService } from "./i18nService";

const PROHIBITED_MEDICAL_PATTERNS = [
  /зміни(ти)?\s+доз/i,
  /підбер(и|іть)\s+(ліки|препарат)/i,
  /признач(и|ити)?\s+лікування/i,
  /change\s+dosage/i,
  /prescribe/i,
  /replace\s+medication/i,
  /diagnos(e|is)/i,
];

/**
 * Guardrailed LLM explanation service: summarizes schedules and intake journals
 * using validated reference templates while strictly prohibiting drug selection or dosage changes.
 */
export class LlmSummaryService {
  constructor(
    private readonly db: PrismaClient,
    private readonly adherenceService: AdherenceService,
    private readonly i18n: I18nService
  ) {}

  validatePromptSafety(userQuestion: string | undefined, locale: SupportedLocale): void {
    if (!userQuestion) {
      return;
    }
    for (const pattern of PROHIBITED_MEDICAL_PATTERNS) {
      if (pattern.test(userQuestion)) {
        throw new AppError(HTTP_STATUS.BAD_REQUEST, this.i18n.translate(locale, "llm_blocked"));
      }
    }
  }

  async generateScheduleAndJournalSummary(input: {
    patientId: string;
    locale: SupportedLocale;
    userQuestion?: string;
  }) {
    this.validatePromptSafety(input.userQuestion, input.locale);

    const schedules = await this.db.medicationSchedule.findMany({
      where: { patientId: input.patientId, isActive: true },
      include: { compartment: true },
      orderBy: { timeOfDay: "asc" },
    });
    const metrics = await this.adherenceService.computePatientAdherence(input.patientId);

    const levelKey =
      metrics.adherenceLevel === "HIGH"
        ? "adherence_high"
        : metrics.adherenceLevel === "MODERATE"
          ? "adherence_moderate"
          : "adherence_low";

    const scheduleLines = schedules.map((s) =>
      input.locale === "en"
        ? `Slot ${s.compartment.slotCode}: ${s.compartment.medicationName} (${s.compartment.dosageMg} mg) at ${s.timeOfDay}`
        : `Комірка ${s.compartment.slotCode}: ${s.compartment.medicationName} (${s.compartment.dosageMg} мг) о ${s.timeOfDay}`
    );

    const summaryText =
      input.locale === "en"
        ? `${this.i18n.translate("en", levelKey)} Confirmed on time: ${metrics.confirmedOnTimeCount}/${metrics.totalEvents} (${metrics.adherencePercent}%). Unconfirmed device events: ${metrics.unconfirmedDeviceCount}, missed: ${metrics.missedCount}.`
        : `${this.i18n.translate("uk", levelKey)} Вчасно підтверджено: ${metrics.confirmedOnTimeCount}/${metrics.totalEvents} (${metrics.adherencePercent}%). Непідтверджених дій пристрою: ${metrics.unconfirmedDeviceCount}, пропусків: ${metrics.missedCount}.`;

    return {
      locale: input.locale,
      direction: this.i18n.getTextDirection(input.locale),
      providerMode: process.env.LLM_API_URL ? "external-openai-compatible" : "deterministic-reference-fallback",
      scheduleOverview: scheduleLines,
      journalSummary: summaryText,
      metrics,
      disclaimer: this.i18n.translate(input.locale, "llm_disclaimer"),
    };
  }
}
