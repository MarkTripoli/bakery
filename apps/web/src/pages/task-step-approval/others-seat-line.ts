import {
  formatList,
  type SupportedLocale,
  type Translator,
} from "@bakery/i18n";

export function othersSeatLine(
  t: Translator,
  locale: SupportedLocale,
  seat: string,
  deciders: readonly { readonly displayName: string }[],
): string {
  return deciders.length > 0
    ? t("tasks.seatHandover.waitingFor", {
      step: seat,
      person: formatList(
        deciders.map((person) => person.displayName),
        locale,
        { type: "disjunction" },
      ),
    })
    : t("tasks.seatHandover.waitingOthers", { step: seat });
}
