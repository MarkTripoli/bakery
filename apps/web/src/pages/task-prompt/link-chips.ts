import type {
  PromptChip,
  PromptSegment,
} from "@/components/new-task/composer-types";
import {
  matchReferenceUrl,
  MAX_TASK_REFERENCES,
  referenceHref,
  referenceLabel,
  type ReferenceType,
} from "@bakery/contracts/references";
import type { Translator } from "@bakery/i18n";
import type { ResolvedReference } from "../../api/client.ts";
import {
  glyphOf,
  nameOf,
  NOUN_KEYS,
  providerNameOf,
} from "./reference-menu.tsx";

const URL_START = /^https?:\/\//i;
const LOOKUP_BATCH = 20;

const GETS_KEYS = {
  "github.issue": "tasks.composer.prompt.getsIssue",
  "github.pull_request": "tasks.composer.prompt.getsIssue",
  "github.repository": "tasks.composer.prompt.getsRepository",
  "linear.issue": "tasks.composer.prompt.getsIssue",
  "jira.issue": "tasks.composer.prompt.getsIssue",
} as const;

const STATE_KEYS = {
  open: "tasks.composer.prompt.stateOpen",
  closed: "tasks.composer.prompt.stateClosed",
  merged: "tasks.composer.prompt.stateMerged",
} as const;

const REASON_KEYS = {
  not_connected: "tasks.composer.prompt.reasonNotConnected",
  repository_not_shared: "tasks.composer.prompt.reasonNotShared",
} as const;

function pick<T extends Readonly<Record<string, string>>>(
  keys: T,
  name: string | null,
): T[keyof T] | undefined {
  return name !== null && name in keys ? keys[name] as T[keyof T] : undefined;
}

const isKnown = (type: string): type is keyof typeof NOUN_KEYS =>
  type in NOUN_KEYS;

export function isUnreadable(chip: PromptChip): boolean {
  return chip.state === "no_access" || chip.state === "not_found";
}

function address(url: string): string {
  return url.replace(URL_START, "").replace(/^www\./, "");
}

function lookingChip(
  target: Readonly<{ type: keyof typeof NOUN_KEYS; key: string }>,
  source: string,
  t: Translator,
): PromptChip {
  return {
    key: target.key,
    type: target.type,
    label: address(source),
    name: t("tasks.composer.prompt.lookingName", { address: address(source) }),
    glyph: glyphOf(target.type),
    state: "looking",
    source,
    detail: {
      kind: t(NOUN_KEYS[target.type], {
        provider: providerNameOf(target.type),
      }),
      gets: t("tasks.composer.prompt.getsLooking", {
        provider: providerNameOf(target.type),
      }),
    },
  };
}

export function linkSegments(
  text: string,
  taken: number,
  t: Translator,
): readonly PromptSegment[] | null {
  let room = Math.max(0, MAX_TASK_REFERENCES - taken);
  let found = false;
  const segments = text.split(/(\s+)/).map((part) => {
    const target = room > 0 && URL_START.test(part)
      ? matchReferenceUrl(part)
      : null;
    if (target === null) return part;
    room -= 1;
    found = true;
    return lookingChip(target, part, t);
  });
  return found ? segments : null;
}

export function lookupBatches(chips: readonly PromptChip[]): string[][] {
  const urls = [
    ...new Set(
      chips.flatMap((chip) =>
        chip.state === "looking" && chip.source !== undefined
          ? [chip.source]
          : []
      ),
    ),
  ];
  const batches: string[][] = [];
  for (let at = 0; at < urls.length; at += LOOKUP_BATCH) {
    batches.push(urls.slice(at, at + LOOKUP_BATCH));
  }
  return batches;
}

export function answeredChip(
  chip: PromptChip,
  answer: ResolvedReference | null,
  t: Translator,
): PromptChip {
  const type = chip.type as ReferenceType;
  if (!isKnown(type)) return { ...chip, state: "resolved" };
  const target = { type, key: chip.key };
  const noun = t(NOUN_KEYS[type], { provider: providerNameOf(type) });
  const provider = providerNameOf(type);
  const href = answer?.href ?? referenceHref(target) ?? undefined;
  const base = { ...chip, source: chip.source };
  if (answer?.status === "no_access" || answer?.status === "not_found") {
    const denied = answer.status === "no_access";
    const word = t(
      denied
        ? "tasks.composer.prompt.noAccess"
        : "tasks.composer.prompt.notFound",
    );
    const reason = pick(REASON_KEYS, answer.reason ?? null);
    return {
      ...base,
      label: referenceLabel(target) + " · " + word,
      name: t(
        denied
          ? "tasks.composer.prompt.nameNoAccess"
          : "tasks.composer.prompt.nameNotFound",
        { noun, key: chip.key },
      ),
      glyph: denied ? "lock" : "warning",
      state: answer.status,
      detail: {
        kind: noun,
        title: referenceLabel(target),
        facts: denied
          ? t(reason ?? "tasks.composer.prompt.reasonNotConnected", {
            provider,
          })
          : t("tasks.composer.prompt.factNotFound", { provider }),
        gets: t("tasks.composer.prompt.getsLink"),
        href,
        open: t("tasks.composer.prompt.cardOpenIn", { provider }),
      },
    };
  }
  if (
    answer?.status === "resolved" && answer.type !== null && answer.key !== null
  ) {
    const sent = isKnown(answer.type) ? answer.type : type;
    const title = answer.title;
    const stateKey = pick(STATE_KEYS, answer.state ?? null);
    return {
      ...base,
      label: title === null
        ? (answer.label ?? referenceLabel(target))
        : (answer.label ?? referenceLabel(target)) + " · " + title,
      name: nameOf(sent, answer.key, title, t),
      glyph: glyphOf(sent),
      state: "resolved",
      send: { type: answer.type, key: answer.key },
      detail: {
        kind: t(NOUN_KEYS[sent], { provider: providerNameOf(sent) }),
        title: title ?? undefined,
        facts: [
          stateKey === undefined ? answer.state : t(stateKey),
          sent === "linear.issue" || sent === "jira.issue"
            ? null
            : answer.key.split(/[#!]/)[0],
        ].filter((part) => part !== null && part !== "").join(" · "),
        gets: t(GETS_KEYS[sent]),
        href: answer.href ?? href,
        open: t("tasks.composer.prompt.cardOpenIn", { provider }),
      },
    };
  }
  return {
    ...base,
    label: referenceLabel(target),
    name: nameOf(type, chip.key, null, t),
    state: "resolved",
    detail: {
      kind: noun,
      gets: t("tasks.composer.prompt.getsUnavailable", { provider }),
      href,
      open: t("tasks.composer.prompt.cardOpenIn", { provider }),
    },
  };
}
