import { DOMAIN_LIMITS, SupportedLocale, UnitSystem } from "../config/constants";

const MESSAGES: Record<SupportedLocale, Record<string, string>> = {
  uk: {
    adherence_high: "Високий рівень дотримання розкладу прийому ліків.",
    adherence_moderate: "Помірний рівень дотримання розкладу; зверніть увагу на пропуски.",
    adherence_low: "Низький рівень дотримання розкладу; рекомендується переглянути графік.",
    adherence_no_data: "Недостатньо завершених подій для оцінки дотримання розкладу.",
    llm_blocked: "Запит відхилено: система не підбирає препарати та не змінює дозування.",
    llm_disclaimer: "Довідковий підсумок журналу; не є медичною рекомендацією.",
    gdpr_deleted: "Персональні дані успішно анонімізовано відповідно до GDPR.",
  },
  en: {
    adherence_high: "High medication schedule adherence level.",
    adherence_moderate: "Moderate schedule adherence; please review missed or unconfirmed events.",
    adherence_low: "Low medication schedule adherence; consider reviewing reminder times.",
    adherence_no_data: "No completed intake events available for adherence evaluation.",
    llm_blocked: "Request rejected: system does not select medications or modify dosages.",
    llm_disclaimer: "Reference journal summary only; not medical advice.",
    gdpr_deleted: "Personal data successfully anonymized in compliance with GDPR.",
  },
};

const RTL_LOCALES: ReadonlySet<string> = new Set(["ar", "he", "fa"]);

/**
 * Internationalization and localization service supporting UK/EN dictionaries,
 * UTC/IANA date formatting, METRIC/IMPERIAL/US conversions, collation, and text direction metadata.
 */
export class I18nService {
  normalizeLocale(raw?: string): SupportedLocale {
    return raw === "en" ? "en" : "uk";
  }

  normalizeUnitSystem(raw?: string): UnitSystem {
    if (raw === "IMPERIAL") return "IMPERIAL";
    if (raw === "US") return "US";
    return "METRIC";
  }

  getTextDirection(locale: string): "ltr" | "rtl" {
    return RTL_LOCALES.has(locale.toLowerCase()) ? "rtl" : "ltr";
  }

  translate(locale: SupportedLocale, key: string): string {
    return MESSAGES[locale][key] ?? MESSAGES.uk[key] ?? key;
  }

  formatDateTime(
    utcDate: Date,
    locale: SupportedLocale,
    timezone: string
  ): { utcIso: string; localFormatted: string; timezone: string } {
    const tag = locale === "en" ? "en-US" : "uk-UA";
    const formatter = new Intl.DateTimeFormat(tag, {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: locale === "en",
    });
    return {
      utcIso: utcDate.toISOString(),
      localFormatted: formatter.format(utcDate),
      timezone,
    };
  }

  convertMass(grams: number, unitSystem: UnitSystem): { value: number; unit: string } {
    if (unitSystem === "IMPERIAL" || unitSystem === "US") {
      const ounces = grams / DOMAIN_LIMITS.GRAMS_PER_OUNCE;
      return { value: Number(ounces.toFixed(4)), unit: "oz" };
    }
    return { value: Number(grams.toFixed(3)), unit: "g" };
  }

  convertVolume(milliliters: number, unitSystem: UnitSystem): { value: number; unit: string } {
    if (unitSystem === "IMPERIAL") {
      const flOz = milliliters / DOMAIN_LIMITS.MILLILITERS_PER_IMPERIAL_FL_OZ;
      return { value: Number(flOz.toFixed(3)), unit: "imp fl oz" };
    }
    if (unitSystem === "US") {
      const flOz = milliliters / DOMAIN_LIMITS.MILLILITERS_PER_US_FL_OZ;
      return { value: Number(flOz.toFixed(3)), unit: "us fl oz" };
    }
    return { value: Number(milliliters.toFixed(2)), unit: "ml" };
  }

  sortLocalized(values: string[], locale: SupportedLocale): string[] {
    const tag = locale === "en" ? "en-US" : "uk-UA";
    const collator = new Intl.Collator(tag, { sensitivity: "base" });
    return [...values].sort((a, b) => collator.compare(a, b));
  }
}
