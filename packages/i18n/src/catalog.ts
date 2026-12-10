import arabicPseudoOverrides from "../locales/ar-XB.json" with { type: "json" };
import englishPseudoOverrides from "../locales/en-XA.json" with {
  type: "json",
};
import english from "../locales/en.json" with { type: "json" };
import { completePseudoRows, pseudoAccented, pseudoBidi } from "./pseudo.ts";
import type { MessageKey } from "./keys.ts";
import type { SupportedLocale } from "./locale.ts";

/**
 * Bumped whenever the key set changes, so a client that caches or prefetches
 * catalogs by version can tell it moved. Issue 44 adds the artifact retrieval
 * namespace after GHI-35's problems/auth keys and issue 39's worker problem.
 * Version 11 adds the installation object storage rows (`settings.storage.*`).
 * Version 12 adds the artifact preview handoff rows (`artifact.handoff.*`).
 * Version 13 adds the session thread rows (`session.thread.*`) and the four
 * kept connection rows under `session.feed.*`.
 * Version 14 adds the desktop app's browser sign-in pages
 * (`auth.desktopSignIn.*`).
 */
export const catalogVersion = "20";
export const englishCatalog: Readonly<Record<MessageKey, string>> = english;

type Catalog = Readonly<Partial<Record<MessageKey, string>>>;

export const catalogs: Readonly<Record<SupportedLocale, Catalog>> = Object
  .freeze({
    en: english,
    "en-XA": completePseudoRows(
      english,
      englishPseudoOverrides,
      pseudoAccented,
    ),
    "ar-XB": completePseudoRows(english, arabicPseudoOverrides, pseudoBidi),
  });
