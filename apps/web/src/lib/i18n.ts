/**
 * Translations (FC-P9-004 §7, D135). Messages are keyed by their English text,
 * so code stays readable and an untranslated message falls back to English.
 * `{name}` placeholders are filled from the values passed to t(). Catalogs other
 * than English load on demand (one small chunk per language). Right-to-left
 * languages set dir="rtl" on <html>; the stylesheet uses logical properties.
 */
export interface LocaleInfo { code: string; name: string; rtl?: boolean }

export const LOCALES: readonly LocaleInfo[] = [
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
  { code: 'sw', name: 'Kiswahili' },
  { code: 'ar', name: 'العربية', rtl: true },
];

type Catalog = Record<string, string>;
const LOADERS: Record<string, () => Promise<{ default: Catalog }>> = {
  fr: () => import('../i18n/fr.ts'),
  sw: () => import('../i18n/sw.ts'),
  ar: () => import('../i18n/ar.ts'),
};

let catalog: Catalog = {};
let current = 'en';

/** The active language code. */
export const locale = () => current;

/** Translate an English message; values replace {placeholders}. */
export function t(msg: string, values?: Record<string, string | number>): string {
  const out = catalog[msg] ?? msg;
  return values ? fill(out, values) : out;
}

/** Marks a message for translation where it is defined (constants); translate it with t() where it is shown. */
export const tk = (msg: string) => msg;

export function fill(s: string, values: Record<string, string | number>): string {
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));
}

/** Pick a supported language: the user's saved choice, then the browser's languages, then English. */
export function resolveLocale(saved: string | null | undefined, browser: readonly string[] = []): string {
  for (const want of [saved, ...browser]) {
    if (!want) continue;
    const base = want.toLowerCase().split('-')[0]!;
    if (LOCALES.some((l) => l.code === base)) return base;
  }
  return 'en';
}

export const isRtl = (code: string) => !!LOCALES.find((l) => l.code === code)?.rtl;

/** Load a language and apply it to the document. Resolves once t() answers in it. */
export async function setLocale(code: string): Promise<void> {
  const next = LOCALES.some((l) => l.code === code) ? code : 'en';
  catalog = next === 'en' ? {} : (await LOADERS[next]!()).default;
  current = next;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next;
    document.documentElement.dir = isRtl(next) ? 'rtl' : 'ltr';
  }
}

/** Keys and placeholders used by a message, for the catalog check in the tests. */
export const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
