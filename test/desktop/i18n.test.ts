import { expect, test } from "bun:test";
import {
  SUPPORTED_LOCALES,
  TRANSLATIONS,
  resolveLocale,
  t,
  type LocaleCode,
  type TranslationKey,
} from "../../desktop/renderer/lib/i18n.ts";

const EXPECTED_LOCALES: LocaleCode[] = ["en", "ja", "ko", "de", "fr", "es", "it", "pl"];

test("SUPPORTED_LOCALES exposes all 8 locales with code, label, and nativeLabel", () => {
  expect(SUPPORTED_LOCALES.map((l) => l.code)).toEqual(EXPECTED_LOCALES);
  for (const loc of SUPPORTED_LOCALES) {
    expect(loc.label.trim().length).toBeGreaterThan(0);
    expect(loc.nativeLabel.trim().length).toBeGreaterThan(0);
  }
});

test("every key in en exists in all 7 other locales (ja, ko, de, fr, es, it, pl) with non-empty values and matching placeholders", () => {
  const enKeys = Object.keys(TRANSLATIONS.en) as TranslationKey[];
  expect(enKeys.length).toBeGreaterThan(50);

  const extractPlaceholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  for (const locale of EXPECTED_LOCALES) {
    const dict = TRANSLATIONS[locale];
    expect(dict).toBeDefined();
    const localeKeys = Object.keys(dict);
    expect(localeKeys.sort()).toEqual([...enKeys].sort());

    for (const key of enKeys) {
      const value = dict[key];
      expect(typeof value).toBe("string");
      expect(value.trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(value)).toEqual(extractPlaceholders(TRANSLATIONS.en[key]));
    }
  }
});

test("non-English locales actually translate core labels", () => {
  for (const locale of EXPECTED_LOCALES.filter((l) => l !== "en")) {
    expect(t(locale, "settings.title")).not.toBe(t("en", "settings.title"));
    expect(t(locale, "settings.general.language")).not.toBe(t("en", "settings.general.language"));
    expect(t(locale, "common.save")).not.toBe(t("en", "common.save"));
    expect(t(locale, "common.cancel")).not.toBe(t("en", "common.cancel"));
  }
});

test("resolveLocale handles exact codes, BCP-47 tags, underscores, case, and unknown fallbacks", () => {
  expect(resolveLocale("en")).toBe("en");
  expect(resolveLocale("ja")).toBe("ja");
  expect(resolveLocale("ko")).toBe("ko");
  expect(resolveLocale("de")).toBe("de");
  expect(resolveLocale("fr")).toBe("fr");
  expect(resolveLocale("es")).toBe("es");
  expect(resolveLocale("it")).toBe("it");
  expect(resolveLocale("pl")).toBe("pl");

  expect(resolveLocale("en-US")).toBe("en");
  expect(resolveLocale("ja-JP")).toBe("ja");
  expect(resolveLocale("ko_KR")).toBe("ko");
  expect(resolveLocale("DE-AT")).toBe("de");
  expect(resolveLocale("fr-CA")).toBe("fr");
  expect(resolveLocale("es-MX")).toBe("es");
  expect(resolveLocale("it_IT")).toBe("it");
  expect(resolveLocale("pl-PL")).toBe("pl");

  expect(resolveLocale("  ja-JP  ")).toBe("ja");
  expect(resolveLocale("pt-BR")).toBe("en");
  expect(resolveLocale("zh-CN")).toBe("en");
  expect(resolveLocale("")).toBe("en");
  expect(resolveLocale(null)).toBe("en");
  expect(resolveLocale(undefined)).toBe("en");
});

test("t() supports interpolation, locale fallback, and unknown key fallback", () => {
  expect(t("en", "settings.noMatches", { query: "theme" })).toBe('No settings match "theme".');
  expect(t("ja", "settings.noMatches", { query: "テーマ" })).toBe('「テーマ」に一致する設定はありません。');
  expect(t("de", "session.count", { count: 3 })).toBe("3 aktive Sitzungen");
  expect(t("pl", "session.count", { count: 5 })).toBe("5 aktywnych sesji");

  // Unknown locale falls back to English
  expect(t("sv-SE", "settings.general.language")).toBe("Language");
  expect(t(undefined, "nav.workstreams")).toBe("Workstreams");

  // Missing param leaves placeholder intact
  expect(t("en", "session.count", {})).toBe("{count} active sessions");

  // Unknown key returns key itself
  expect(t("fr", "nonexistent.key.example")).toBe("nonexistent.key.example");
});
