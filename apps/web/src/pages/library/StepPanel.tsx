import { SearchIcon, XIcon } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { FormField } from "@/components/form-field";
import { SkillNotice } from "@/components/skills/skill-layout";
import { useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import type { Translator } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { ACTION_LINES } from "./workflow-state.ts";

import {
  ApprovalPanelBody,
  type ApprovalPanelProps,
} from "./ApprovalPanel.tsx";
import { NotifyPanelBody, type NotifyPanelProps } from "./NotifyPanel.tsx";
import { StartPanelBody, type StartPanelProps } from "./StartPanel.tsx";
import { TaskPanelBody, type TaskPanelProps } from "./TaskPanel.tsx";
import { EditorPanel, useEditorPanelPlacement } from "./EditorPanel.tsx";
import { SeatEditor } from "./SeatEditor.tsx";
import type { SeatCatalog } from "./seat-catalog.ts";
import type { SeatFill, SeatProblem } from "./seat-call.ts";
import type { TeamExitRow, TeamSeatRow } from "./team-route.ts";

/**
 * The panel beside the diagram (#67, slice 1): what the person selected, and
 * the actions the design puts in the panel footer. Three things can be
 * selected, and each gets one treatment (design-ux's ruling, comment
 * 6917906748):
 *
 * - the start card, which says how a workflow starts and offers nothing;
 * - a part written in code (a group, or a step only changeable in code), which
 *   says so and offers "View as code" and no Move or Remove;
 * - a step, with its name as the step type's own name (the definition has no
 *   place to store a person's name yet) and move up, move down and remove.
 *
 * The reducer behind the actions is the same one the list editor used, so undo
 * and redo still decide what actually happens.
 */

/**
 * One skill a step names, as the reader may see it (#431, design-ux). Someone
 * else's private skill is a placeholder: its name, its owner and its version,
 * never a link, a file or a description.
 */
export type StepSkillRow = {
  readonly key: string;
  readonly name: string | null;
  readonly revision: number | null;
  readonly scope: "global" | "organization" | "personal" | null;
  readonly owner: string | null;
  /** The reader owns this private skill. */
  readonly mine: boolean;
  /** Whether the skill can be used at this step now, or why it cannot. */
  readonly status: "available" | "stopped" | "unavailable" | "missing";
  /** Where the row sits and which skill version it names (null for a slot with no skill at all). */
  readonly stepPath?: string;
  readonly versionId?: string | null;
  /** Takes the skill (or the placeholder for one) off the step; absent when the page cannot edit. */
  readonly onRemove?: () => void;
};

/** The place a chosen skill takes over from: a slot's step and the skill it named, if any. */
export type SlotReplaces = {
  readonly stepPath: string;
  readonly versionId: string | null;
};

/** One skill the picker offers: the active version people attach (#431). */
export type SkillChoice = {
  /** The skill's active version id: what the step names. */
  readonly value: string;
  readonly name: string;
  readonly slug: string;
  readonly revision: number;
  /** Your organization's skills come first; the caller's own private ones after. */
  readonly group: "organization" | "private";
};

/** What the picker shows: while it reads, when it failed, or the skills to choose from. */
export type StepAttach = {
  readonly state: "loading" | "failed" | "ready";
  readonly choices: readonly SkillChoice[];
  /** How many skills fit this step before the attached ones are taken out of the choices. */
  readonly offered: number;
  readonly onRetry: () => void;
  readonly onChoose: (value: string, replaces?: SlotReplaces) => void;
  readonly canChoose: (value: string) => boolean;
};

/** What the Skills list of a step shows: not at all, while it reads, when it failed, or the rows. */
export type StepSkills =
  | { readonly kind: "hidden" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly onRetry: () => void }
  | { readonly kind: "ready"; readonly rows: readonly StepSkillRow[] };

export type LoopValues = {
  readonly min: number | null;
  readonly max: number;
  readonly allow: number | null;
};

/** What the panel is showing. */
export type PanelTarget =
  | { readonly kind: "start"; readonly starts: StartPanelProps }
  | {
    readonly kind: "loop";
    readonly at: string;
    readonly name: string;
    readonly fix: boolean;
    readonly values: LoopValues;
    readonly cap: number;
    readonly help?: string | undefined;
    readonly onCommit: (values: LoopValues) => void;
    readonly onPending: (pending: boolean) => void;
  }
  | {
    readonly kind: "team";
    readonly name: string;
    readonly seats: readonly TeamSeatRow[];
    readonly exits: readonly TeamExitRow[];
    readonly limits: readonly string[];
    readonly edit?: TeamSeatEdit | undefined;
  }
  | {
    readonly kind: "codeOnly";
    readonly name: string;
    /** The problem's sentence, shown above the code-only sentence. */
    readonly problem: string | undefined;
    readonly agentFromSetup?: boolean;
    /** The Skills section of an agent step written in code: a skill is not part of that code (#431). */
    readonly skills?: StepSkills;
    readonly attach?: StepAttach | null;
    /** What a "Fix until it passes" block does (#62). The limit is said once, on the block. */
    readonly help?: string;
  }
  | {
    readonly kind: "step";
    /** The card's name: the step type's own name, or "Unreadable step". */
    readonly name: string;
    /** Whether this page may delete the step, which is every editable page. */
    readonly deletable: boolean;
    readonly uses: string;
    /** What the definition states, when the step could not be drawn as an action. */
    readonly code: string | undefined;
    readonly problem: string | undefined;
    readonly agentFromSetup?: boolean;
    readonly approval?: ApprovalPanelProps | undefined;
    readonly notify?: NotifyPanelProps | undefined;
    readonly task?: TaskPanelProps | undefined;
    /** The skills the step names (#431). */
    readonly skills: StepSkills;
    /** The picker that attaches a skill; null when the page cannot edit. */
    readonly attach: StepAttach | null;
    readonly canMoveUp: boolean;
    readonly canMoveDown: boolean;
    readonly disabled: boolean;
    readonly onMoveUp: () => void;
    readonly onMoveDown: () => void;
    readonly onRemove: () => void;
  };

function MoveButton(
  { atEnd, label, locked, onMove, reason }: {
    readonly atEnd: boolean;
    readonly label: string;
    readonly locked: boolean;
    readonly onMove: () => void;
    readonly reason: string;
  },
) {
  const blocked = atEnd && !locked;
  const reasonId = useId();
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const shown = blocked && (focused || hovered) && !dismissed;
  const placement = useEditorPanelPlacement();
  useEffect(() => {
    if (!shown) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      flushSync(() => setDismissed(true));
    };
    globalThis.addEventListener("keydown", dismissOnEscape, true);
    return () =>
      globalThis.removeEventListener("keydown", dismissOnEscape, true);
  }, [shown]);
  return (
    <TooltipProvider>
      <Tooltip
        onOpenChange={(open) => {
          if (!open) setDismissed(true);
        }}
        open={shown}
      >
        <span
          className="relative inline-flex"
          data-escape-owner={shown || undefined}
          onPointerEnter={() => {
            setDismissed(false);
            setHovered(true);
          }}
          onPointerLeave={() => setHovered(false)}
          ref={setAnchor}
        >
          <TooltipTrigger asChild>
            <Button
              aria-describedby={blocked ? reasonId : undefined}
              aria-disabled={blocked || undefined}
              disabled={locked}
              onBlur={() => setFocused(false)}
              onClick={blocked ? undefined : onMove}
              onFocus={() => {
                setDismissed(false);
                setFocused(true);
              }}
              variant="outline"
            >
              {label}
            </Button>
          </TooltipTrigger>
        </span>
        <TooltipContent
          align="start"
          collisionPadding={16}
          container={anchor}
          id={reasonId}
          key={placement}
          side="top"
          sideOffset={8}
        >
          {reason}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function panelTitleOf(
  target: PanelTarget,
  translate: Translator,
): string {
  return target.kind === "start"
    ? translate("library.editor.start.title")
    : target.name;
}

export function StepPanel(
  { target, onViewAsCode }: {
    readonly target: PanelTarget;
    readonly onViewAsCode: (() => void) | null;
  },
) {
  const { translate } = useI18n();
  const label = translate("library.editor.panel.label" as never);

  if (target.kind === "start") {
    return (
      <EditorPanel
        id="editor-step-panel"
        label={label}
        title={translate("library.editor.start.title")}
      >
        <StartPanelBody {...target.starts} />
      </EditorPanel>
    );
  }

  if (target.kind === "loop") {
    return (
      <LoopPanel
        key={target.at}
        onViewAsCode={onViewAsCode}
        target={target}
      />
    );
  }

  if (target.kind === "team") {
    return (
      <EditorPanel
        id="editor-step-panel"
        label={label}
        title={target.name}
        {...(onViewAsCode === null ? {} : {
          footer: (
            <Button variant="outline" onClick={onViewAsCode}>
              {translate("library.editor.viewAsCode" as never)}
            </Button>
          ),
        })}
      >
        <TeamPanelBody target={target} canViewCode={onViewAsCode !== null} />
      </EditorPanel>
    );
  }

  if (target.kind === "codeOnly") {
    return (
      <EditorPanel
        id="editor-step-panel"
        label={label}
        title={target.name}
        {...(onViewAsCode === null ? {} : {
          footer: (
            <Button variant="outline" onClick={onViewAsCode}>
              {translate("library.editor.viewAsCode" as never)}
            </Button>
          ),
        })}
      >
        <div className="flex flex-col gap-2">
          {target.skills === undefined || target.skills.kind === "hidden"
            ? null
            : <Skills skills={target.skills} attach={target.attach ?? null} />}
          {target.problem === undefined
            ? null
            : (
              <SkillNotice role="status" tone="error">
                {target.problem}
              </SkillNotice>
            )}
          {target.help === undefined
            ? null
            : <p className="text-sm">{target.help}</p>}
          <p className="text-sm">
            {translate(
              (target.skills === undefined || target.skills.kind === "hidden"
                ? "library.editor.panel.codeOnly"
                : "library.editor.panel.codeOnlyRest") as never,
            )}
          </p>
          {target.agentFromSetup === true
            ? (
              <p className="text-sm text-foreground/70">
                {translate("library.editor.panel.agentFromSetup" as never)}
              </p>
            )
            : null}
        </div>
      </EditorPanel>
    );
  }

  const lineKey = target.approval !== undefined
    ? "library.editor.ask.panelLine"
    : target.notify !== undefined
    ? "library.editor.notify.panelLine"
    : ACTION_LINES[target.uses];
  const line = lineKey === undefined ? undefined : translate(lineKey as never);

  const locked = target.disabled && !target.deletable;
  return (
    <EditorPanel
      id="editor-step-panel"
      label={label}
      title={target.name}
      footer={locked
        ? undefined
        : (
          <div className="flex flex-wrap items-center gap-2">
            <MoveButton
              atEnd={!target.canMoveUp}
              label={translate("library.editor.panel.moveUp" as never)}
              locked={target.disabled}
              onMove={target.onMoveUp}
              reason={translate("library.editor.panel.firstAlready")}
            />
            <MoveButton
              atEnd={!target.canMoveDown}
              label={translate("library.editor.panel.moveDown" as never)}
              locked={target.disabled}
              onMove={target.onMoveDown}
              reason={translate("library.editor.panel.lastAlready")}
            />
            <Button
              variant="destructive"
              disabled={!target.deletable}
              onClick={target.onRemove}
            >
              {translate("library.editor.panel.remove" as never)}
            </Button>
          </div>
        )}
    >
      <div className="flex flex-col gap-2">
        {locked
          ? (
            <p className="text-sm">
              {translate("library.editor.panel.codeOnly")}
            </p>
          )
          : null}
        {line === undefined ? null : <p className="text-sm">{line}</p>}
        {target.agentFromSetup === true
          ? (
            <p className="text-sm text-foreground/70">
              {translate("library.editor.panel.agentFromSetup" as never)}
            </p>
          )
          : null}
        {target.problem === undefined
          ? null
          : (
            <SkillNotice role="status" tone="error">
              {target.problem}
            </SkillNotice>
          )}
        {target.code === undefined
          ? null
          : (
            <p className="text-xs text-foreground/70">
              {translate("library.editor.card.writtenInCode" as never, {
                code: target.code,
              })}
            </p>
          )}
        {target.notify === undefined
          ? null
          : <NotifyPanelBody key={target.notify.stepId} {...target.notify} />}
        {target.task === undefined
          ? null
          : <TaskPanelBody key={target.task.stepId} {...target.task} />}
        {target.approval === undefined ? null : (
          <ApprovalPanelBody
            key={target.approval.stepId}
            {...target.approval}
          />
        )}
        {target.skills.kind === "hidden"
          ? null
          : <Skills attach={target.attach} skills={target.skills} />}
      </div>
    </EditorPanel>
  );
}

type LoopField = "min" | "max" | "allow";

const wholeNumber = (text: string): number | null => {
  const trimmed = text.trim();
  return /^[0-9]{1,3}$/.test(trimmed) ? Number(trimmed) : null;
};

type LoopDraft = Record<LoopField, string>;
type LoopProblem = { readonly field: LoopField; readonly error: string };

function loopProblem(
  draft: LoopDraft,
  cap: number,
  t: (key: string, values?: Record<string, string | number>) => string,
): LoopProblem | null {
  const max = wholeNumber(draft.max);
  if (max === null || max < 1 || max > cap) {
    return { field: "max", error: t("mostInvalid", { cap }) };
  }
  const minTyped = draft.min.trim();
  const min = minTyped === "" ? null : wholeNumber(draft.min);
  if (min !== null && min > max) {
    return { field: "min", error: t("fewestAboveMost", { max }) };
  }
  const allowTyped = draft.allow.trim();
  const allow = allowTyped === "" ? null : wholeNumber(draft.allow);
  const low = min ?? 1;
  const high = Math.max(low, max - 1);
  if (allow !== null && (allow < low || allow > high)) {
    return { field: "allow", error: t("askRange", { low, high }) };
  }
  return null;
}

const LOOP_PAUSE_MS = 400;

function LoopPanel(
  { target, onViewAsCode }: {
    readonly target: Extract<PanelTarget, { readonly kind: "loop" }>;
    readonly onViewAsCode: (() => void) | null;
  },
) {
  const { translate } = useI18n();
  const t = (key: string, values?: Record<string, string | number>) =>
    translate(`library.editor.loop.${key}` as never, values as never);
  const asDraft = (values: LoopValues): LoopDraft => ({
    min: values.min === null ? "" : String(values.min),
    max: String(values.max),
    allow: values.allow === null ? "" : String(values.allow),
  });
  const committed =
    `${target.values.min}/${target.values.max}/${target.values.allow}`;
  const [draft, setDraft] = useState<LoopDraft>(asDraft(target.values));
  const [shown, setShown] = useState<LoopProblem | null>(null);
  const [seen, setSeen] = useState(committed);
  if (seen !== committed) {
    setSeen(committed);
    setDraft(asDraft(target.values));
    setShown(null);
  }
  const typed = (): LoopValues => ({
    min: draft.min.trim() === "" ? null : wholeNumber(draft.min),
    max: wholeNumber(draft.max) as number,
    allow: draft.allow.trim() === "" ? null : wholeNumber(draft.allow),
  });
  const commit = () => {
    const problem = loopProblem(draft, target.cap, t);
    setShown(problem);
    if (problem === null) target.onCommit(typed());
  };
  useEffect(() => {
    if (loopProblem(draft, target.cap, t) !== null) return;
    const next = typed();
    if (`${next.min}/${next.max}/${next.allow}` === committed) return;
    target.onPending(true);
    const timer = setTimeout(() => {
      target.onPending(false);
      target.onCommit(next);
    }, LOOP_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      target.onPending(false);
    };
  }, [draft]);
  const hintFor = (field: LoopField): string => {
    if (field === "min") {
      if (draft.min.trim() !== "") {
        return t(target.fix ? "fewestSet" : "fewestSetRepeat");
      }
      return t(target.fix ? "fewestEmpty" : "fewestEmptyRepeat");
    }
    if (field === "max") {
      return target.cap < 8
        ? t("mostHintCapped", { cap: target.cap })
        : t("mostHint", { cap: target.cap });
    }
    return t("askHint");
  };
  const fields: readonly { field: LoopField; label: string }[] = [
    { field: "min", label: t("fewest") },
    { field: "max", label: t("most") },
    { field: "allow", label: t("ask") },
  ];
  return (
    <EditorPanel
      id="editor-step-panel"
      label={translate("library.editor.panel.label" as never)}
      title={target.name}
      {...(onViewAsCode === null ? {} : {
        footer: (
          <Button variant="outline" onClick={onViewAsCode}>
            {translate("library.editor.viewAsCode" as never)}
          </Button>
        ),
      })}
    >
      <div className="flex flex-col gap-2">
        {target.help === undefined
          ? null
          : <p className="text-sm">{target.help}</p>}
        {fields.map(({ field, label }) => (
          <FormField
            key={field}
            error={shown?.field === field ? shown.error : undefined}
            hint={hintFor(field)}
            htmlFor={`loop-${field}`}
            label={label}
          >
            <Input
              autoComplete="off"
              id={`loop-${field}`}
              inputMode="numeric"
              max={field === "max" ? target.cap : undefined}
              min={1}
              name={field}
              onBlur={commit}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setDraft((held) => ({ ...held, [field]: value }));
                if (shown?.field === field) setShown(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit();
                }
              }}
              type="number"
              value={draft[field]}
            />
          </FormField>
        ))}
        <p className="text-sm text-foreground/70">{t("codeUntil")}</p>
      </div>
    </EditorPanel>
  );
}

/**
 * The Skills list of a step: the skills it names, in the order the server gives
 * them. A private skill wears one small word, Private; someone else's is plain
 * text on its row, with who let the workflow use it.
 */
function Skills(
  { skills, attach }: {
    readonly skills: Exclude<StepSkills, { readonly kind: "hidden" }>;
    readonly attach: StepAttach | null;
  },
) {
  const { translate } = useI18n();
  const t = (key: string, values?: Record<string, string | number>) =>
    translate(
      `library.workflow.editor.skills.${key}` as never,
      values as never,
    );
  const nothingOnOffer = attach !== null && attach.state === "ready" &&
    attach.offered === 0;
  return (
    <div className="flex flex-col gap-2" data-testid="step-skills">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">{t("title")}</p>
        <HelpTip label={t("helpLabel")}>{t("help")}</HelpTip>
      </div>
      {skills.kind === "loading"
        ? (
          <LoadingArea>
            <div aria-busy="true">
              <Skeleton className="h-9 w-full" />
            </div>
          </LoadingArea>
        )
        : skills.kind === "failed"
        ? (
          <SkillNotice
            action={
              <Button onClick={skills.onRetry} variant="outline">
                {translate("core.actions.retry" as never)}
              </Button>
            }
            role="status"
            tone="error"
          >
            {t("failed")}
          </SkillNotice>
        )
        : skills.rows.length === 0
        // With nothing on offer the picker's own line says so: one empty line, not two.
        ? (nothingOnOffer
          ? null
          : <p className="text-sm text-foreground/70">{t("empty")}</p>)
        : (
          <div className="flex flex-col gap-3" role="list">
            {skills.rows.map((row) => (
              <SkillRow
                attach={attach}
                key={row.key}
                row={row}
                t={t}
              />
            ))}
          </div>
        )}
      {attach === null || skills.kind !== "ready" ? null : (
        <AttachSkill
          attach={attach}
          hasRows={skills.rows.length > 0}
          t={t}
        />
      )}
    </div>
  );
}

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * The picker that attaches a skill (#431, design-ux): the organization's skills
 * first, then the caller's own private ones, with the group line that says
 * attaching one shares its use, not its files. Two skills of one name in one
 * group carry their slug so they can be told apart.
 */
function AttachSkill(
  { attach, hasRows, t }: {
    readonly attach: StepAttach;
    /** Whether the step already shows a skill row. */
    readonly hasRows: boolean;
    readonly t: Say;
  },
) {
  const { translate } = useI18n();
  if (attach.state === "failed") {
    return (
      <SkillNotice
        action={
          <Button onClick={attach.onRetry} variant="outline">
            {translate("core.actions.retry" as never)}
          </Button>
        }
        role="status"
        tone="error"
      >
        {t("picker.failed")}
      </SkillNotice>
    );
  }
  if (attach.state === "ready" && attach.choices.length === 0) {
    // Nothing fits and nothing is shown: say so once. Otherwise the step already shows
    // what it has, and one short line says nothing more can be attached.
    const none = attach.offered === 0 && !hasRows;
    return (
      <p
        className={none
          ? "text-sm text-foreground/70"
          : "text-xs text-foreground/70"}
      >
        {t(none ? "picker.empty" : "picker.allAttached")}
      </p>
    );
  }
  if (attach.state === "loading") {
    return (
      <LoadingArea>
        <Button aria-busy disabled variant="outline">
          {t("picker.placeholder")}
        </Button>
      </LoadingArea>
    );
  }
  return (
    <SkillPicker
      attach={attach}
      onPick={(value) => attach.onChoose(value)}
      t={t}
      trigger={t("picker.placeholder")}
    />
  );
}

/**
 * The popover that picks a skill: a search field and the two groups. It adds a
 * skill from the Skills panel and replaces one from a slot's row.
 */
function SkillPicker(
  { attach, onPick, t, trigger }: {
    readonly attach: StepAttach;
    readonly onPick: (value: string) => void;
    readonly t: Say;
    readonly trigger: string;
  },
) {
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const placement = useEditorPanelPlacement();
  const needle = query.trim().toLocaleLowerCase();
  const matches = (choice: SkillChoice) =>
    needle === "" ||
    `${choice.name} ${choice.slug}`.toLocaleLowerCase().includes(needle);
  const optionsOf = (group: SkillChoice["group"]) => {
    const inGroup = attach.choices.filter((choice) => choice.group === group);
    return inGroup.filter(matches).map((choice) => {
      const same = inGroup.filter((other) => other.name === choice.name).length;
      return (
        <Button
          data-pick-skill={choice.value}
          key={choice.value}
          onClick={() => {
            setOpen(false);
            setQuery("");
            onPick(choice.value);
          }}
          variant="ghost"
        >
          <span>
            {choice.name}
            {t("picker.versionTail", { version: choice.revision })}
            {same > 1 ? t("picker.slugTail", { slug: choice.slug }) : null}
          </span>
        </Button>
      );
    });
  };
  const organization = optionsOf("organization");
  const personal = optionsOf("private");
  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      open={open}
    >
      <span className="inline-flex" ref={setAnchor}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline">{trigger}</Button>
        </PopoverTrigger>
      </span>
      <PopoverContent
        align="start"
        aria-label={t("picker.label")}
        className="w-80 max-w-[calc(100vw-2rem)]"
        container={anchor}
        key={placement}
      >
        <div className="flex flex-col gap-2" data-testid="skill-picker">
          <div className="relative flex items-center">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute start-2.5 size-4 text-muted-foreground"
            />
            <Input
              aria-label={t("picker.find")}
              className="ps-8 pe-9 [&::-webkit-search-cancel-button]:hidden"
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={t("picker.find")}
              type="search"
              value={query}
            />
            {query === "" ? null : (
              <Button
                aria-label={translate("core.actions.clearSearch")}
                className="absolute end-1"
                onClick={() => setQuery("")}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <XIcon aria-hidden="true" />
              </Button>
            )}
          </div>
          <div className="flex flex-col gap-2" data-picker-list="true">
            {organization.length === 0 && personal.length === 0
              ? (
                <p className="text-sm text-foreground/70">
                  {t("picker.noMatch", { text: query })}
                </p>
              )
              : null}
            {organization.length === 0 ? null : (
              <>
                <p className="text-sm font-medium">
                  {t("picker.groupOrganization")}
                </p>
                {organization}
              </>
            )}
            {personal.length === 0 ? null : (
              <>
                <p className="text-sm font-medium">
                  {t("picker.groupPrivate")}
                </p>
                {personal}
              </>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SkillRow(
  { attach, row, t }: {
    readonly attach: StepAttach | null;
    readonly row: StepSkillRow;
    readonly t: (
      key: string,
      values?: Record<string, string | number>,
    ) => string;
  },
) {
  const version = row.revision ?? 0;
  const name = row.name ?? "";
  // The owner may be unknown (they left): the lines then say "someone else's".
  const owner = (row.owner ?? "").trim();
  // A skill that cannot be used says what happened; what to do about it comes with the controls.
  if (row.status !== "available") {
    return (
      <div
        className="flex flex-col gap-1"
        data-skill-status={row.status}
        role="listitem"
      >
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">
            {row.name === null
              ? t(`slot.${row.status}.titleUnnamed`)
              : t(`slot.${row.status}.title`, { name })}
          </p>
        </div>
        <p className="text-sm text-foreground/70">
          {row.status === "missing" && row.name === null
            ? t("slot.missing.bodyUnnamed")
            : row.status === "stopped" && row.mine
            ? t("slot.stopped.bodyOwner")
            : t(`slot.${row.status}.body`, { name })}
        </p>
        {
          /* Its own two actions, so no badge: Choose takes the place, Remove drops it. Nothing
            is drawn that cannot apply (no picker to offer, or a page that cannot edit). */
        }
        {row.onRemove === undefined && attach === null
          ? null
          : (
            <div className="flex flex-wrap items-center gap-2">
              {}
              {row.status === "stopped" && row.mine && attach !== null &&
                  attach.state === "ready" && row.stepPath !== undefined &&
                  row.versionId != null && attach.canChoose(row.versionId)
                ? (
                  <Button
                    variant="outline"
                    onClick={() =>
                      attach.onChoose(row.versionId!, {
                        stepPath: row.stepPath!,
                        versionId: row.versionId ?? null,
                      })}
                  >
                    {t("slot.allowAgain")}
                  </Button>
                )
                : null}
              {attach === null || attach.state !== "ready" ||
                  attach.choices.length === 0 || row.stepPath === undefined
                ? null
                : (
                  <SkillPicker
                    attach={attach}
                    onPick={(value) =>
                      attach.onChoose(value, {
                        stepPath: row.stepPath!,
                        versionId: row.versionId ?? null,
                      })}
                    t={t}
                    trigger={t("slot.choose")}
                  />
                )}
              {row.onRemove === undefined ? null : (
                <Button
                  aria-label={row.name === null
                    ? t("slot.removeMissing")
                    : t("remove.label", { name })}
                  onClick={row.onRemove}
                  variant="ghost"
                >
                  {t("remove.action")}
                </Button>
              )}
            </div>
          )}
      </div>
    );
  }
  const personal = row.scope === "personal";
  return (
    <div className="flex flex-col gap-1" role="listitem">
      <div className="flex flex-wrap items-center gap-2" data-hung-tip>
        <p className="text-sm font-medium">{name}</p>
        {personal ? <Badge variant="secondary">{t("private")}</Badge> : null}
        {personal && !row.mine
          ? (
            <HelpTip label={t("privateHelpLabel", { name })}>
              {owner === ""
                ? t("privateHelpUnnamed")
                : t("privateHelp", { owner })}
            </HelpTip>
          )
          : null}
      </div>
      <p className="text-sm text-foreground/70">
        {personal
          ? row.mine
            ? t("row.mine", { version })
            : owner === ""
            ? t("row.theirsUnnamed", { version })
            : t("row.theirs", { version, owner })
          : t(row.scope === "global" ? "row.global" : "row.organization", {
            version,
          })}
      </p>
      {row.onRemove === undefined
        ? null
        : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-label={t("remove.label", { name })}
              onClick={row.onRemove}
              variant="ghost"
            >
              {t("remove.action")}
            </Button>
          </div>
        )}
    </div>
  );
}

export type TeamSeatEdit = {
  readonly catalog: SeatCatalog;
  readonly problems: ReadonlyMap<string, readonly SeatProblem[]>;
  readonly onSave: (seat: TeamSeatRow, fill: SeatFill) => void;
};

export function TeamPanelBody(
  { target, canViewCode }: {
    readonly target: Extract<PanelTarget, { readonly kind: "team" }>;
    readonly canViewCode: boolean;
  },
) {
  const { translate } = useI18n();
  const say = (key: string) => translate(key as never);
  const [open, setOpen] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const edit = target.edit;
  const opened = target.seats.find((row) => row.id === open);
  return (
    <div className="flex flex-col gap-4" data-team-panel="true">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2" data-hung-tip>
          <p className="text-sm font-medium">
            {say("library.editor.team.panel.seats")}
          </p>
          {target.seats.some((row) => row.capacity !== undefined)
            ? (
              <HelpTip
                label={say("library.editor.team.panel.capacityHelpLabel")}
              >
                {say("library.editor.team.panel.capacityHelp")}
              </HelpTip>
            )
            : null}
        </div>
        <Table>
          <TableCaption className="sr-only">
            {say("library.editor.team.panel.seats")}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{say("library.editor.team.panel.seat")}</TableHead>
              <TableHead>{say("library.editor.team.panel.filledBy")}</TableHead>
              <TableHead>{say("library.editor.team.panel.handsTo")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {target.seats.map((row) => (
              <TableRow
                className="hover:bg-[var(--muted)]"
                data-seat={row.id}
                key={row.id}
              >
                <TableCell className="whitespace-normal">
                  <div className="flex flex-col gap-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {row.seat}
                      {row.entry
                        ? (
                          <Badge variant="secondary">
                            {say("library.editor.team.startsHere")}
                          </Badge>
                        )
                        : null}
                    </div>
                    {row.onlyAfter === say("library.editor.team.panel.noGate")
                      ? null
                      : (
                        <p className="text-sm text-foreground/70">
                          {translate("library.editor.team.seatGated" as never, {
                            seats: row.onlyAfter,
                          } as never)}
                        </p>
                      )}
                    {row.capacity === undefined && row.waits === undefined
                      ? null
                      : (
                        <p className="text-sm text-foreground/70">
                          {[row.capacity, row.waits].filter(Boolean).join(
                            " · ",
                          )}
                        </p>
                      )}
                    {edit === undefined
                      ? null
                      : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            aria-label={translate(
                              "library.editor.seat.editLabel" as never,
                              { seat: row.seat } as never,
                            )}
                            className="-ms-2.5 justify-start text-foreground/70 hover:bg-[var(--accent-wash)] hover:text-foreground dark:hover:bg-[var(--accent-wash)]"
                            onClick={() => {
                              setSaved(null);
                              setOpen(row.id);
                            }}
                            variant="ghost"
                          >
                            {say("library.editor.seat.edit")}
                          </Button>
                        </div>
                      )}
                  </div>
                </TableCell>
                <TableCell className="whitespace-normal">
                  {row.filledBy}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {row.handsTo}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {edit === undefined || opened === undefined ? null : (
          <SeatEditor
            catalog={edit.catalog}
            key={opened.id}
            onCancel={() => setOpen(null)}
            onSave={(fill) => {
              edit.onSave(opened, fill);
              setOpen(null);
              setSaved(
                translate(
                  "library.editor.seat.saved" as never,
                  { seat: opened.seat } as never,
                ),
              );
            }}
            problems={edit.problems.get(opened.id) ?? []}
            seat={opened}
          />
        )}
        {saved === null
          ? null
          : <p className="text-sm text-foreground/70" role="status">{saved}</p>}
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">
          {say("library.editor.team.panel.exits")}
        </p>
        <Table>
          <TableCaption className="sr-only">
            {say("library.editor.team.panel.exits")}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{say("library.editor.team.panel.exit")}</TableHead>
              <TableHead>
                {say("library.editor.team.panel.reachedFrom")}
              </TableHead>
              <TableHead>
                {say("library.editor.team.panel.onlyAfter")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {target.exits.map((row) => (
              <TableRow className="hover:bg-[var(--muted)]" key={row.exit}>
                <TableCell className="whitespace-normal">{row.exit}</TableCell>
                <TableCell className="whitespace-normal">
                  {row.reachedFrom}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {row.onlyAfter}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">
          {say("library.editor.team.panel.limits")}
        </p>
        {target.limits.map((line) => (
          <p className="text-sm" key={line}>{line}</p>
        ))}
      </div>
      {canViewCode
        ? (
          <p className="text-sm text-foreground/70">
            {say("library.editor.team.panel.edit")}
          </p>
        )
        : null}
    </div>
  );
}
