import type { PromptChip } from "@bakery/ui";
import type { Translator } from "@bakery/i18n";
import type { TaskReferenceItem } from "../../api/client.ts";
import {
  glyphOf,
  nameOf,
  NOUN_KEYS,
  providerNameOf,
} from "../task-prompt/reference-menu.tsx";

const MARKER = /\[ref:(\d+)\]/g;

const STATE_KEYS = {
  open: "tasks.composer.prompt.stateOpen",
  closed: "tasks.composer.prompt.stateClosed",
  merged: "tasks.composer.prompt.stateMerged",
} as const;

const GOT_KEYS = {
  "github.issue": "tasks.conversation.brief.gotIssue",
  "github.pull_request": "tasks.conversation.brief.gotIssue",
  "github.repository": "tasks.conversation.brief.gotRepository",
  "linear.issue": "tasks.conversation.brief.gotIssue",
  "jira.issue": "tasks.conversation.brief.gotIssue",
} as const;

const UNREADABLE = {
  no_access: {
    word: "tasks.composer.prompt.noAccess",
    name: "tasks.composer.prompt.nameNoAccess",
    fact: "tasks.conversation.brief.reasonNoAccess",
    glyph: "lock",
  },
  not_found: {
    word: "tasks.composer.prompt.notFound",
    name: "tasks.composer.prompt.nameNotFound",
    fact: "tasks.conversation.brief.reasonNotFound",
    glyph: "warning",
  },
  unavailable: {
    word: "tasks.conversation.brief.unavailable",
    name: "tasks.conversation.brief.nameUnavailable",
    fact: "tasks.conversation.brief.reasonUnavailable",
    glyph: "warning",
  },
} as const;

type Linked = keyof typeof GOT_KEYS;

const isLinked = (type: string): type is Linked => type in GOT_KEYS;

export function hasMarkers(description: string): boolean {
  return /\[ref:\d+\]/.test(description);
}

export function ordered(
  items: readonly TaskReferenceItem[],
): readonly TaskReferenceItem[] {
  return [...items].sort((a, b) => a.position - b.position);
}

export function briefText(
  description: string,
  items: readonly TaskReferenceItem[],
  missing: string,
): string {
  const at = new Map(
    ordered(items).map((item, index) => [item.position, index + 1]),
  );
  return description.replace(MARKER, (_, n: string) => {
    const index = at.get(Number(n));
    return index === undefined ? missing : "[ref:" + index + "]";
  });
}

export function plainBrief(
  description: string,
  items: readonly TaskReferenceItem[],
): string {
  const byPosition = new Map(items.map((item) => [item.position, item]));
  return description.replace(
    MARKER,
    (_, n: string) => byPosition.get(Number(n))?.label ?? "",
  );
}

export function storedText(
  text: string,
  chips: readonly PromptChip[],
): string {
  return text.replace(MARKER, (marker, n: string) => {
    const chip = chips[Number(n) - 1];
    return chip === undefined ? marker : "[ref:" + chip.key + "]";
  });
}

function ago(from: Date, now: number, locale: string): string {
  const seconds = Math.round((from.getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (
    const [unit, size] of [["day", 86400], ["hour", 3600], [
      "minute",
      60,
    ]] as const
  ) {
    if (Math.abs(seconds) >= size) {
      return format.format(Math.round(seconds / size), unit);
    }
  }
  return format.format(0, "minute");
}

function readNote(
  item: TaskReferenceItem,
  now: number,
  locale: string,
  t: Translator,
): NonNullable<NonNullable<PromptChip["detail"]>["read"]> {
  const fetched = new Date(item.fetchedAt);
  return {
    text: t("tasks.conversation.brief.readAt", {
      when: ago(fetched, now, locale),
    }),
    title: new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(fetched),
  };
}

function neutralChip(
  item: TaskReferenceItem,
  now: number,
  locale: string,
  t: Translator,
): PromptChip {
  const key = String(item.position);
  if (item.type === "skill") {
    const version = (item.state ?? "").replace(/^v/, "");
    return {
      key,
      type: item.type,
      label: item.label,
      name: t("tasks.composer.prompt.skillName", {
        name: item.label,
        revision: version,
      }),
      glyph: "book",
      mono: true,
      state: "resolved",
      detail: {
        kind: t("tasks.conversation.brief.kindSkill", {
          version: item.state ?? "",
        }),
        gets: t("tasks.conversation.brief.gotSkill", { version }),
        read: readNote(item, now, locale, t),
      },
    };
  }
  return {
    key,
    type: item.type,
    label: item.label,
    name: nameOf("mcp.connection", item.key, item.label, t),
    glyph: "plug",
    state: "resolved",
    detail: {
      kind: t("tasks.composer.prompt.nounMcpServer"),
      gets: t("tasks.composer.prompt.getsMcpServer"),
      read: readNote(item, now, locale, t),
    },
  };
}

export function briefChip(
  item: TaskReferenceItem,
  now: number,
  locale: string,
  t: Translator,
): PromptChip {
  if (!isLinked(item.type)) return neutralChip(item, now, locale, t);
  const key = String(item.position);
  const provider = providerNameOf(item.type);
  const noun = t(NOUN_KEYS[item.type], { provider });
  const open = t("tasks.composer.prompt.cardOpenIn", { provider });
  const href = item.href ?? undefined;
  const read = readNote(item, now, locale, t);
  if (item.status !== "read") {
    const how = UNREADABLE[item.status];
    return {
      key,
      type: item.type,
      label: item.label + " · " + t(how.word),
      name: t(how.name, { noun, key: item.key }),
      glyph: how.glyph,
      state: item.status,
      detail: {
        kind: noun,
        title: item.label,
        facts: t(how.fact, { provider }),
        gets: t("tasks.conversation.brief.gotLink"),
        href,
        open,
        read,
      },
    };
  }
  const stateKey = item.state !== null && item.state in STATE_KEYS
    ? STATE_KEYS[item.state as keyof typeof STATE_KEYS]
    : undefined;
  return {
    key,
    type: item.type,
    label: item.title === null ? item.label : item.label + " · " + item.title,
    name: nameOf(item.type, item.key, item.title, t),
    glyph: glyphOf(item.type),
    state: "resolved",
    detail: {
      kind: noun,
      title: item.title ?? undefined,
      facts: [
        stateKey === undefined ? item.state : t(stateKey),
        item.type === "linear.issue" || item.type === "jira.issue"
          ? null
          : item.key.split(/[#!]/)[0],
      ].filter((part) => part !== null && part !== "").join(" · "),
      gets: t(GOT_KEYS[item.type]),
      href,
      open,
      read,
    },
  };
}

export function briefChips(
  items: readonly TaskReferenceItem[],
  now: number,
  locale: string,
  t: Translator,
): PromptChip[] {
  return ordered(items).map((item) => briefChip(item, now, locale, t));
}
