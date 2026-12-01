import type { MessageKey } from "@bakery/i18n";
import type { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type ChannelState,
  isRuleKind,
  limitOf,
  type RuleKind,
  type RuleRow,
  type Span,
} from "./alerts-display.ts";

type Translate = ReturnType<typeof useI18n>["translate"];

const NAME_KEYS = {
  service_down: "installation.monitoring.alerts.name.service_down",
  worker_lost: "installation.monitoring.alerts.name.worker_lost",
  queue_age: "installation.monitoring.alerts.name.queue_age",
  route_incident: "installation.monitoring.alerts.name.route_incident",
  export_loss: "installation.monitoring.alerts.name.export_loss",
} as const satisfies Record<RuleKind, MessageKey>;

const SENTENCE_KEYS = {
  service_down: "installation.monitoring.alerts.sentence.service_down",
  worker_lost: "installation.monitoring.alerts.sentence.worker_lost",
  queue_age: "installation.monitoring.alerts.sentence.queue_age",
  route_incident: "installation.monitoring.alerts.sentence.route_incident",
  export_loss: "installation.monitoring.alerts.sentence.export_loss",
} as const satisfies Record<RuleKind, MessageKey>;

export function ruleName(
  rule: string,
  fallback: string,
  translate: Translate,
): string {
  return isRuleKind(rule) ? translate(NAME_KEYS[rule]) : fallback || rule;
}

export function ruleSentence(rule: RuleRow, translate: Translate): string {
  if (!isRuleKind(rule.rule)) return rule.help;
  const n = limitOf(rule) ?? 0;
  return translate(SENTENCE_KEYS[rule.rule], { n });
}

export function spanWords(span: Span, translate: Translate): string {
  if (span.kind === "under") {
    return translate("installation.monitoring.alerts.duration.under");
  }
  return translate(
    `installation.monitoring.alerts.duration.${span.kind}` as const,
    { n: span.n },
  );
}

export const CHANNEL_STATE_WORDS = {
  working: {
    key: "installation.monitoring.alerts.channels.state.working",
    tone: "success",
  },
  not_tested_yet: {
    key: "installation.monitoring.alerts.channels.state.notTested",
    tone: "neutral",
  },
  failing: {
    key: "installation.monitoring.alerts.channels.state.failing",
    tone: "danger",
  },
  off: {
    key: "installation.monitoring.alerts.channels.state.off",
    tone: "neutral",
  },
} as const satisfies Record<
  ChannelState,
  {
    readonly key: MessageKey;
    readonly tone: "success" | "neutral" | "danger";
  }
>;
