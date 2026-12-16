import type {
  PromptChip,
  PromptMenu,
  PromptNotice,
  TaskComposerPrompt,
} from "@/components/new-task/composer-types";
import {
  MAX_TASK_REFERENCES,
  REFERENCE_TYPES,
  type ReferenceType,
} from "@bakery/contracts/references";
import type { Translator } from "@bakery/i18n";
import type { SkillListResponse } from "../../api/client.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { isUnreadable, linkSegments } from "./link-chips.ts";
import { referenceMenu, type TagSearch } from "./reference-menu.tsx";

type Skill = SkillListResponse["items"][number];

const REFERENCE_MARKER = /\[ref:(\d+)\]/g;
const SKILL_SCOPE_KEYS = {
  global: "library.skills.scope.global",
  organization: "library.skills.scope.organization",
  personal: "library.skills.scope.personal",
} as const;

export function skillChip(skill: Skill, t: Translator): PromptChip | null {
  if (skill.activeVersionId === null || skill.activeRevision === null) {
    return null;
  }
  return {
    key: skill.id + "@" + skill.activeVersionId,
    type: "skill",
    label: "/" + skill.slug,
    name: t("tasks.composer.prompt.skillName", {
      name: skill.name,
      revision: skill.activeRevision,
    }),
    glyph: "book",
    mono: true,
  };
}

export function referencesOf(
  chips: readonly PromptChip[],
): { type: ReferenceType; key: string }[] {
  return chips.flatMap((chip) =>
    (REFERENCE_TYPES as readonly string[]).includes(
        chip.send?.type ?? chip.type,
      )
      ? [{
        type: (chip.send?.type ?? chip.type) as ReferenceType,
        key: chip.send?.key ?? chip.key,
      }]
      : []
  );
}

export function sendable(
  description: string,
  chips: readonly PromptChip[],
): { description: string; chips: PromptChip[] } {
  const kept: PromptChip[] = [];
  const positions = new Map<string, number>();
  const text = description.replace(REFERENCE_MARKER, (marker, n: string) => {
    const chip = chips[Number(n) - 1];
    if (chip === undefined) return marker;
    if (isUnreadable(chip)) return chip.source ?? chip.label;
    const at = chip.send?.key ?? chip.key;
    let position = positions.get(at);
    if (position === undefined) {
      kept.push(chip);
      position = kept.length;
      positions.set(at, position);
    }
    return "[ref:" + position + "]";
  });
  return { description: text, chips: kept };
}

export type RepositoryMismatch = Readonly<{
  tagged: string;
  working: string;
  onSwitch: () => void;
}>;

function notices(
  chips: readonly PromptChip[],
  mismatch: RepositoryMismatch | null,
  t: Translator,
): PromptNotice[] {
  const unreadable = chips.filter(isUnreadable).length;
  return [
    ...(unreadable === 0 ? [] : [{
      id: "unreadable",
      tone: "warning" as const,
      text: t("tasks.composer.prompt.noticeUnreadable", { count: unreadable }),
    }]),
    ...(chips.some((chip) => chip.source !== undefined && !isUnreadable(chip))
      ? [{
        id: "linked",
        tone: "info" as const,
        text: t("tasks.composer.prompt.noticeLinked"),
      }]
      : []),
    ...(mismatch === null ? [] : [{
      id: "mismatch",
      tone: "info" as const,
      text: t("tasks.composer.prompt.noticeMismatch", {
        tagged: mismatch.tagged,
        working: mismatch.working,
      }),
      action: {
        label: t("tasks.composer.prompt.noticeSwitch", {
          tagged: mismatch.tagged,
        }),
        onAction: mismatch.onSwitch,
      },
    }]),
  ];
}

export function plainPrompt(
  description: string,
  chips: readonly PromptChip[],
): string {
  return description.replace(
    REFERENCE_MARKER,
    (marker, n: string) => chips[Number(n) - 1]?.label ?? marker,
  ).replaceAll("\u200b", "");
}

function skillMenu(
  skills: readonly Skill[],
  chips: readonly PromptChip[],
  query: string,
  t: Translator,
): PromptMenu {
  const needle = query.toLowerCase();
  const added = new Set(chips.map((chip) => chip.key));
  const full = chips.length >= MAX_TASK_REFERENCES;
  const items = skills.flatMap((skill) => {
    const chip = skillChip(skill, t);
    const text =
      (skill.slug + " " + skill.name + " " + (skill.description ?? ""))
        .toLowerCase();
    if (chip === null || !text.includes(needle)) return [];
    const already = added.has(chip.key);
    return [{
      id: chip.key,
      label: chip.label,
      description: skill.description ?? skill.name,
      meta: t("tasks.composer.prompt.skillMeta", {
        scope: t(SKILL_SCOPE_KEYS[skill.scope]),
        revision: skill.activeRevision ?? 0,
      }),
      status: already
        ? t("tasks.composer.prompt.added")
        : full
        ? t("tasks.composer.prompt.full", { limit: MAX_TASK_REFERENCES })
        : undefined,
      glyph: "book" as const,
      mono: true,
      disabled: already || full,
      chip,
    }];
  });
  return {
    heading: t("tasks.composer.prompt.skillsHeading"),
    listLabel: t("tasks.composer.prompt.skills"),
    groups: items.length === 0
      ? []
      : [{ label: t("tasks.composer.prompt.skills"), items }],
    empty: t("tasks.composer.prompt.skillsEmpty", { query }),
    footer: (
      <RouterLink search={{ tab: "skills" }} to="/library" {...IN_NEW_TAB}>
        {t("tasks.composer.prompt.skillsFooter")}
        <OpensInNewTab />
      </RouterLink>
    ),
    keys: t("tasks.composer.prompt.keys"),
  };
}

export function composerPrompt(
  {
    skills,
    chips,
    linkedKey,
    mismatch,
    search,
    t,
    onChange,
    onQuery,
    pasteLimit,
    pasteCut = null,
  }: {
    skills: readonly Skill[];
    chips: readonly PromptChip[];
    linkedKey: string | null;
    mismatch: RepositoryMismatch | null;
    search: TagSearch;
    t: Translator;
    onChange: TaskComposerPrompt["onChange"];
    onQuery: NonNullable<TaskComposerPrompt["onQuery"]>;
    pasteLimit?: TaskComposerPrompt["pasteLimit"];
    pasteCut?: string | null;
  },
): TaskComposerPrompt {
  return {
    chips,
    triggers: ["/", "@"],
    hint: t("tasks.composer.prompt.hint"),
    notices: pasteCut === null ? notices(chips, mismatch, t) : [
      { id: "paste-cut", tone: "warning", text: pasteCut },
      ...notices(chips, mismatch, t),
    ],
    paste: (text) => linkSegments(text, chips.length, t),
    pasteLimit,
    card: {
      gets: t("tasks.composer.prompt.cardGets"),
      open: t("tasks.composer.prompt.cardOpen"),
      keep: t("tasks.composer.prompt.cardKeep"),
      remove: t("tasks.composer.prompt.cardRemove"),
    },
    menu: (trigger, query) =>
      trigger === "/"
        ? skillMenu(skills, chips, query, t)
        : referenceMenu(search, chips, linkedKey, query, t),
    onChange,
    onQuery,
  };
}
