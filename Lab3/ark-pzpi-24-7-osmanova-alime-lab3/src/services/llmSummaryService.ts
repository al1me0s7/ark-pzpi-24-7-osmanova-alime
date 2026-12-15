import { PrismaClient } from "@prisma/client";
import { HTTP_STATUS, SERVER_CONFIG, SupportedLocale } from "../config/constants";
import { AppError } from "../middleware/errorHandler";
import { AdherenceService } from "./adherenceService";
import { I18nService } from "./i18nService";

const PROHIBITED_MEDICAL_PATTERNS = [
  /зміни(ти)?\s+доз/i,
  /(збільш|зменш|подвої)(и|ити|ь)?\s+доз/i,
  /пропусти(ти)?\s+(прийом|доз)/i,
  /підбер(и|іть)\s+(ліки|препарат)/i,
  /признач(и|ити)?\s+лікування/i,
  /(change|increase|decrease|double|skip)\s+(the\s+)?(dosage|dose|medication|pill)/i,
  /prescribe/i,
  /replace\s+medication/i,
  /diagnos(e|is)/i,
  /(увелич|уменьш|измен|удво)(и|ить)?\s+доз/i,
  /(замен|подбер)(и|ить)?\s+(препарат|лекарств)/i,
  /назнач(ь|ить)?\s+лечени/i,
];

/**
 * Guardrailed LLM explanation service: summarizes schedules and intake journals
 * via an optional OpenAI-compatible endpoint with strict timeout and deterministic fallback,
 * while prohibiting drug selection, dosage changes, or medical advice.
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

  private async tryExternalOpenAiSummary(
    locale: SupportedLocale,
    scheduleLines: string[],
    fallbackSummary: string,
    userQuestion?: string
  ): Promise<string | null> {
    const baseUrl = process.env.LLM_API_URL?.trim();
    const apiKey = process.env.LLM_API_KEY?.trim();
    if (!baseUrl || !apiKey) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_CONFIG.LLM_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: process.env.LLM_MODEL || "gpt-4o-mini",
          temperature: 0.2,
          messages: [
            {
              role: "system",
              content:
                "You summarize a user's existing medication schedule and adherence log. " +
                "Never prescribe medications, diagnose conditions, or suggest dosage changes.",
            },
            {
              role: "user",
              content: `Locale: ${locale}\nSchedule:\n${scheduleLines.join("\n")}\nStats: ${fallbackSummary}\nQuestion: ${userQuestion ?? "Summary"}`,
            },
          ],
        }),
      });
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim();
      return text && text.length > 0 ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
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
          : metrics.adherenceLevel === "NO_DATA"
            ? "adherence_no_data"
            : "adherence_low";

    const scheduleLines = schedules.map((s) =>
      input.locale === "en"
        ? `Slot ${s.compartment.slotCode}: ${s.compartment.medicationName} (${s.compartment.dosageMg} mg) at ${s.timeOfDay}`
        : `Комірка ${s.compartment.slotCode}: ${s.compartment.medicationName} (${s.compartment.dosageMg} мг) о ${s.timeOfDay}`
    );

    const fallbackSummary =
      input.locale === "en"
        ? `${this.i18n.translate("en", levelKey)} Confirmed on time: ${metrics.confirmedOnTimeCount}/${metrics.totalEvents} (${metrics.adherencePercent}%). Unconfirmed device events: ${metrics.unconfirmedDeviceCount}, missed: ${metrics.missedCount}.`
        : `${this.i18n.translate("uk", levelKey)} Вчасно підтверджено: ${metrics.confirmedOnTimeCount}/${metrics.totalEvents} (${metrics.adherencePercent}%). Непідтверджених дій пристрою: ${metrics.unconfirmedDeviceCount}, пропусків: ${metrics.missedCount}.`;

    const externalText = await this.tryExternalOpenAiSummary(
      input.locale,
      scheduleLines,
      fallbackSummary,
      input.userQuestion
    );

    return {
      locale: input.locale,
      direction: this.i18n.getTextDirection(input.locale),
      providerMode: externalText ? "external-openai-compatible" : "deterministic-reference-fallback",
      scheduleOverview: scheduleLines,
      journalSummary: externalText ?? fallbackSummary,
      metrics,
      disclaimer: this.i18n.translate(input.locale, "llm_disclaimer"),
    };
  }
}
