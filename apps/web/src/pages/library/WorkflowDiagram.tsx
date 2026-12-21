import { cn } from "cn";
import {
  Component,
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconGlyph } from "@/components/icon-glyph";
import { CanvasFrame } from "@/components/workflow/canvas-frame";
import { OutlineList, OutlineRow } from "@/components/workflow/outline";
import { StepCard } from "@/components/workflow/step-card";
import { StepGroup } from "@/components/workflow/step-group";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { EditorSheet } from "./EditorPanel.tsx";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

import { StepPicker } from "@/components/workflow/step-picker";
import {
  ACTION_FAMILY,
  ACTION_ICONS,
  ACTION_LINES,
  ACTION_TITLES,
  PICKER_STEPS,
  STEP_FAMILIES,
  SUGGESTED_STEPS,
  stepGlyph,
  stepLine,
  stepName as authoredName,
} from "./workflow-state.ts";
import {
  type CanvasBlock,
  type CanvasGraph,
  canvasGraph,
  STEP_SIZE,
  WIRE_LENGTH,
} from "./canvas-graph.ts";
import type { SuggestionMark } from "./suggested-edit.ts";
import type { RunMark } from "./canvas-run.ts";
import { RUN_CARD_RING, RunMarkBadge } from "./CanvasRun.tsx";
import type { CanvasHistory } from "./WorkflowCanvas.tsx";
import {
  type AgentName,
  cannotRunLine,
  exitsLine,
  filledBy,
  handsToLine,
  holdsSeatRunsCannotStart,
  onlyAfter,
  type Say,
  seatGateLine,
  seatLimitInline,
  seatName,
  teamSubtitle,
  teamTitle,
  type WorkflowOf,
} from "./team-route.ts";
import type {
  GroupLabel,
  Tree,
  TreeGroup,
  TreeLoop,
  TreeNode,
  TreeStep,
} from "./workflow-tree.ts";

/**
 * The workflow drawn top to bottom (#67, slice 1 of the owner's spec): "How it
 * starts", a card per step, and a "+" on the connector between them that opens
 * the step picker. A group the definition states in code (a branch arm, lanes,
 * a repeat, a wait) is drawn as a group and says so; slice 1 cannot change it.
 * A phone shows the same tree as an outline — one model, two renderings.
 *
 * Nothing is left out (design-ux's ruling, comment 6917906748): a step only
 * changeable in code says "Edited in code", a step Bakery cannot read is a card
 * that needs setup, and a group holds its place even when it is empty. A
 * definition whose list of steps cannot be read at all draws a notice instead.
 */

export { PICKER_STEPS };

export type DiagramProps = {
  readonly tree: Tree;
  /** The step or group whose panel is open, by id; `start` for the start card. */
  readonly selectedId: string | null;
  readonly viewKey?: string | undefined;
  readonly start?: { readonly title: string; readonly line: string };
  /** The problems the last check reported, by step id. */
  readonly problems: ReadonlyMap<string, string>;
  /** Whether the person may change the workflow at all. */
  readonly canManage: boolean;
  /** Whether slice 1 can add, move and remove steps here. */
  readonly editable: boolean;
  readonly addAfter?: ReadonlySet<string | null>;
  readonly addBefore?: ReadonlyMap<string | null, string>;
  readonly offer?: readonly string[];
  /**
   * Whether this is a read-only page (the workflow page or a built-in), where
   * nothing can be edited at all. "Edited in code" tells a person where to go
   * and change something, so it is shown in the editor and not here (#67 UX
   * ruling 6932934119 fix 14).
   */
  readonly readOnlyPage?: boolean;
  /** Open the picker after the step with this id, or at the start when null. */
  readonly onAdd: (afterId: string | null) => void;
  readonly onSelect: (id: string) => void;
  readonly onClear?: (() => void) | undefined;
  /** The connector whose picker is open: a step id, `null` for the start, or absent. */
  readonly pickerAt?: string | null;
  readonly onPick: (uses: string) => void;
  readonly onPickClose: () => void;
  /** Open the code view, which the notice and a code-only panel offer. */
  readonly onViewAsCode: () => void;
  /**
   * A second line under a card, for what only the reading page knows: which
   * agent a step runs, and whether that could be read. The editor passes none.
   */
  readonly detail?: (uses: string, id: string) => ReactNode;
  readonly lines?: ReadonlyMap<string, string>;
  readonly view?: "diagram" | "outline";
  readonly marks?: ReadonlyMap<string, SuggestionMark>;
  readonly agentName?: AgentName;
  readonly workflowOf?: WorkflowOf;
  readonly history?: CanvasHistory;
  readonly runMarks?: ReadonlyMap<string, RunMark> | undefined;
  readonly runFocus?: string | null | undefined;
};

const MARK_TONE: Readonly<Record<SuggestionMark, string>> = {
  new: "bg-success/10 text-success",
  changed: "bg-primary/10 text-primary",
  removed: "",
};

const GROUP_LABEL: Readonly<Record<GroupLabel, string>> = {
  yes: "library.editor.group.yes",
  otherwise: "library.editor.group.otherwise",
  together: "library.editor.group.together",
  repeat: "library.editor.group.repeat",
  fix: "library.editor.group.fixUntilPasses",
  each: "library.editor.group.each",
  call: "library.editor.group.call",
  wait: "library.editor.group.wait",
  team: "library.editor.group.team",
};

const GROUP_ICON: Readonly<Partial<Record<GroupLabel, string>>> = {
  together: "lanes",
  repeat: "refresh",
  fix: "refresh",
  each: "refresh",
  call: "branch",
  wait: "clock",
};

function cannotRunText(
  seat: Parameters<typeof cannotRunLine>[0],
  say: Say,
): ReactNode {
  const line = cannotRunLine(seat, say);
  return line === undefined
    ? null
    : <p className="text-sm text-foreground/70" data-variant="muted">{line}</p>;
}

export function WorkflowDiagram(
  {
    addAfter,
    addBefore,
    agentName,
    workflowOf,
    offer,
    canManage,
    detail,
    editable,
    history,
    lines,
    marks,
    onAdd,
    onPick,
    onPickClose,
    onClear,
    onSelect,
    onViewAsCode,
    pickerAt,
    problems,
    readOnlyPage = false,
    runFocus,
    runMarks,
    selectedId,
    start,
    tree,
    viewKey,
    view = "diagram",
  }: DiagramProps,
) {
  const { translate, locale } = useI18n();
  const phone = useShellViewport() === "phone";
  // Fix 14 of the #67 UX ruling: "Edited in code" tells a person where to go and
  // change something, so it belongs in the editor. On a read-only page nothing
  // is editable there, so the label would only add noise.
  const editedInCode = readOnlyPage
    ? undefined
    : translate("library.editor.group.codeOnly" as never);
  const title = (uses: string): string => {
    const key = ACTION_TITLES[uses];
    return key === undefined ? uses : translate(key as never);
  };
  const line = (uses: string): string | undefined => {
    const key = ACTION_LINES[uses];
    return key === undefined ? undefined : translate(key as never);
  };

  const kindOf = (uses: string): string | undefined => {
    const family = ACTION_FAMILY[uses];
    return family === undefined
      ? undefined
      : translate(`library.editor.kind.${family}` as never);
  };
  const pickerHeading = (afterId: string | null): string =>
    afterId === null
      ? translate(
        (tree.nodes.length === 0
          ? "library.editor.picker.atStart"
          : "library.editor.picker.title") as never,
      )
      : translate("library.editor.picker.after" as never, {
        after: title(treeStepUses(tree, afterId) ?? afterId),
      });
  const pickerFor = (afterId: string | null, inSheet = false): ReactNode => (
    <StepPicker
      groups={STEP_FAMILIES.map((family) => ({
        id: family,
        label: translate(`library.editor.family.${family}` as never),
      }))}
      {...(inSheet ? {} : { heading: pickerHeading(afterId) })}
      items={(offer ?? PICKER_STEPS).map((uses) => {
        const glyph = ACTION_ICONS[uses];
        return {
          id: uses,
          title: title(uses),
          line: line(uses),
          group: ACTION_FAMILY[uses] ?? "agents",
          ...(glyph === undefined
            ? {}
            : { icon: <IconGlyph name={glyph as never} size="small" /> }),
        };
      })}
      labels={{
        search: translate("library.editor.picker.search" as never),
        all: translate("library.editor.picker.all" as never),
        none: translate("library.editor.picker.none" as never),
        close: translate("library.editor.picker.cancel" as never),
        suggested: translate("library.editor.picker.suggested" as never),
        move: translate("library.editor.picker.keysMove" as never),
        add: translate("library.editor.picker.keysAdd" as never),
        chips: translate("library.editor.picker.chips" as never),
        list: translate("library.editor.picker.list" as never),
      }}
      {...(offer === undefined
        ? {}
        : { notice: translate("library.editor.picker.limited") })}
      onClose={onPickClose}
      onPick={onPick}
      suggested={SUGGESTED_STEPS}
    />
  );

  const drawn = useMemo<Tree>(() => ({
    ...tree,
    nodes: tree.nodes.filter((node) =>
      node.kind !== "step" || node.end !== true
    ),
  }), [tree]);
  const graph = useMemo<CanvasGraph>(() => canvasGraph(drawn), [drawn]);
  const stepNumber = useMemo(
    () =>
      new Map(
        graph.blocks.filter((block) => block.kind === "step").map((
          block,
          index,
        ) => [block.id, index + 1] as const),
      ),
    [graph],
  );
  const marked = useMemo(() => {
    const out = new Set<string>();
    const byId = new Map(graph.blocks.map((block) => [block.id, block]));
    for (const block of graph.blocks) {
      if (block.kind !== "box" && block.kind !== "if") continue;
      let inside = false;
      for (
        let up = block.parent;
        up !== null;
        up = byId.get(up)?.parent ?? null
      ) {
        if (out.has(up)) {
          inside = true;
          break;
        }
      }
      if (!inside) out.add(block.id);
    }
    return out;
  }, [graph]);

  const say = translate as Say;
  const teamOf = useMemo(() => {
    const out = new Map<string, TreeGroup>();
    const walk = (held: readonly TreeNode[]) => {
      for (const node of held) {
        if (node.kind !== "group") continue;
        if (node.route !== undefined) {
          for (const seat of node.route.seats) out.set(seat.step.id, node);
        }
        walk(node.children);
      }
    };
    walk(drawn.nodes);
    return out;
  }, [drawn]);
  const seatOf = (node: TreeStep) => {
    const group = teamOf.get(node.id);
    const route = group?.route;
    const seat = route?.seats.find((one) => one.step.id === node.id);
    return group === undefined || route === undefined || seat === undefined
      ? undefined
      : { group, route, seat };
  };
  const startsHere = (
    <Badge variant="secondary">
      {translate("library.editor.team.startsHere" as never)}
    </Badge>
  );
  const seatCard = (node: TreeStep): ReactNode => {
    const found = seatOf(node);
    if (found === undefined) return null;
    const { group, route, seat } = found;
    return (
      <div data-card={node.id} data-seat={seat.id}>
        <StepCard
          aria-label={seatName(seat, say)}
          title={seatName(seat, say)}
          summary={filledBy(seat, say, agentName, workflowOf)}
          detail={
            <>
              {seat.id === route.entry ? startsHere : null}
              {cannotRunText(seat, say)}
              <p className="text-sm text-foreground/70" data-variant="muted">
                {handsToLine(route, seat, say)}
              </p>
              {seatGateLine(route, seat, say, locale) === undefined ? null : (
                <p
                  className="text-sm text-foreground/70"
                  data-variant="muted"
                >
                  {seatGateLine(route, seat, say, locale)}
                </p>
              )}
            </>
          }
          disabled={!canManage}
          onClick={() => onSelect(group.id)}
        />
      </div>
    );
  };

  const stepsInside = (held: readonly TreeNode[]): number =>
    held.reduce(
      (sum, node) =>
        sum + (node.kind === "step" ? 1 : stepsInside(node.children)),
      0,
    );

  const [pickerRoom, setPickerRoom] = useState<number | null>(null);
  const addTriggers = useRef(new Map<string | null, HTMLButtonElement>());
  const addControl = (afterId: string | null): ReactNode => {
    if (!editable || !canManage) return null;
    if (addAfter !== undefined && !addAfter.has(afterId)) return null;
    const open = pickerAt !== undefined && pickerAt === afterId;
    const next = addBefore?.get(afterId);
    const addLabel = next === undefined
      ? translate("library.editor.addHere", {
        after: afterId === null
          ? translate("library.editor.startsHere")
          : title(treeStepUses(tree, afterId) ?? afterId),
      })
      : translate("library.editor.addBefore", { before: title(next) });
    return (
      <>
        <Popover
          open={phone ? false : open}
          onOpenChange={(next) => {
            if (next) onAdd(afterId);
            else if (open) onPickClose();
          }}
        >
          <PopoverTrigger asChild>
            <Button
              aria-label={addLabel}
              onClick={(event) =>
                setPickerRoom(roomAround(event.currentTarget))}
              ref={(node: HTMLButtonElement | null) => {
                if (node === null) addTriggers.current.delete(afterId);
                else addTriggers.current.set(afterId, node);
              }}
              className="size-11 rounded-full hover:bg-transparent"
              size="icon"
              variant="ghost"
            >
              <span
                className="inline-flex size-6 items-center justify-center rounded-full border border-border bg-background text-sm"
                data-add-highlight="true"
              >
                +
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={addLabel}
            className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col overflow-hidden bg-background bg-[linear-gradient(var(--popover),var(--popover))] data-closed:hidden"
            collisionBoundary={open
              ? document.querySelector('[data-ui-region="workflow-canvas"]')
              : undefined}
            collisionPadding={16}
            style={pickerRoom === null ? undefined : { maxHeight: pickerRoom }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              addTriggers.current.get(afterId)?.focus();
            }}
            onKeyDownCapture={(event) => {
              if (event.key !== "Tab" || event.shiftKey) return;
              const reachable = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  "button, input, a[href], [tabindex]",
                ),
              ].filter((element) =>
                element.tabIndex >= 0 &&
                !element.matches(":disabled") &&
                element.getClientRects().length > 0
              );
              if (document.activeElement !== reachable[reachable.length - 1]) {
                return;
              }
              event.preventDefault();
              addTriggers.current.get(afterId)?.focus();
              onPickClose();
            }}
          >
            {pickerFor(afterId)}
          </PopoverContent>
        </Popover>
        {phone && open
          ? (
            <EditorSheet
              label={translate("library.editor.picker.title" as never)}
              onOpenChange={(next) => {
                if (!next) onPickClose();
              }}
              open
              side="bottom"
              title={pickerHeading(afterId)}
            >
              {pickerFor(afterId, true)}
            </EditorSheet>
          )
          : null}
      </>
    );
  };

  const cardName = (node: TreeStep): string => {
    if (node.problem === "unknown") {
      return translate("library.editor.card.unknown" as never);
    }
    if (node.problem === "unreadable") {
      return translate("library.editor.card.unreadable" as never);
    }
    return authoredName(node, translate);
  };
  const stepName = (node: TreeStep): string =>
    translate("library.editor.canvas.stepName" as never, {
      name: cardName(node),
      number: stepNumber.get(node.id) ?? 0,
      total: stepNumber.size,
    });

  const stepFacts = (node: TreeStep) => {
    const drawing = runMarks?.get(node.id) === undefined &&
      (node.problem !== undefined || problems.get(node.id) !== undefined);
    const codeOnly = node.codeOnly === true && !drawing;
    const glyph = drawing ? "info" : stepGlyph(node);
    const summary = drawing
      ? undefined
      : lines?.get(node.id) ?? stepLine(node, translate);
    const extra = drawing ? undefined : detail?.(node.uses, node.id);
    const tone = node.problem === undefined
      ? "needs" as const
      : "problem" as const;
    return { codeOnly, drawing, extra, glyph, summary, tone };
  };
  const insideBox = useMemo(
    () =>
      new Set(
        graph.blocks.filter((block) =>
          block.kind === "step" && block.parent !== null
        ).map((block) => block.id),
      ),
    [graph],
  );
  const markedName = (node: TreeStep, marked: boolean): string => {
    const base = marked && editedInCode !== undefined
      ? `${stepName(node)} ${editedInCode}.`
      : stepName(node);
    const mark = marks?.get(node.id);
    return mark === undefined
      ? base
      : translate(`library.suggested.step.${mark}` as never, { step: base });
  };
  const chipOf = (node: TreeStep): ReactNode => {
    const mark = marks?.get(node.id);
    return mark === undefined
      ? null
      : (
        <Badge variant="secondary" className={MARK_TONE[mark]}>
          {translate(`library.suggested.chip.${mark}` as never)}
        </Badge>
      );
  };
  const titleOf = (node: TreeStep): ReactNode =>
    marks?.get(node.id) === "removed"
      ? <del>{cardName(node)}</del>
      : cardName(node);

  const runBadge = (node: TreeStep): ReactNode => {
    const mark = runMarks?.get(node.id);
    return mark === undefined ? null : <RunMarkBadge mark={mark} />;
  };
  const card = (node: TreeStep): ReactNode => {
    const facts = stepFacts(node);
    const marked = facts.codeOnly && !insideBox.has(node.id);
    const runMark = runMarks?.get(node.id);
    return (
      <div data-card={node.id} data-run-state={runMark?.state}>
        <StepCard
          className={runMark === undefined
            ? undefined
            : RUN_CARD_RING[runMark.state]}
          aria-label={markedName(node, marked)}
          codeMark={marked ? codeMark() : undefined}
          faded={marks?.get(node.id) === "removed"}
          icon={facts.glyph === undefined
            ? undefined
            : <IconGlyph name={facts.glyph as never} size="small" />}
          kind={kindOf(node.uses)}
          title={titleOf(node)}
          selected={selectedId === node.id}
          needsSetup={facts.drawing}
          tone={facts.tone}
          needsSetupLabel={translate("library.editor.card.needsSetup" as never)}
          writtenInCode={node.code === undefined ? undefined : (
            translate("library.editor.card.writtenInCode" as never, {
              code: node.code,
            })
          )}
          summary={facts.summary}
          detail={facts.extra === undefined &&
              marks?.get(node.id) === undefined && runMark === undefined
            ? undefined
            : (
              <>
                {runBadge(node)}
                {chipOf(node)}
                {facts.extra === undefined
                  ? null
                  : <span data-step-extra="true">{facts.extra}</span>}
              </>
            )}
          disabled={!canManage}
          onClick={() => onSelect(node.id)}
        />
      </div>
    );
  };

  const startCard = (
    <div data-card="start">
      <StepCard
        icon={<IconGlyph name="lightning" size="small" />}
        kind={translate("library.editor.kind.start" as never)}
        title={start?.title ??
          translate("library.editor.howItStarts")}
        summary={start?.line ??
          translate("library.editor.howItStartsLine")}
        needsSetup={problems.get("start") !== undefined}
        needsSetupLabel={translate("library.editor.card.needsSetup")}
        selected={selectedId === "start"}
        controls="editor-step-panel"
        onClick={() => onSelect("start")}
      />
    </div>
  );

  const codeMark = (): ReactNode =>
    editedInCode === undefined ? undefined : <CodeMark label={editedInCode} />;

  const loopLimit = (loop: TreeLoop): string => {
    const ask = loop.allow === null
      ? ""
      : ` · ${
        translate("library.editor.group.fixAsk" as never, {
          from: loop.allow,
        })
      }`;
    if (loop.min !== null && loop.min === loop.max) {
      return translate("library.editor.group.fixExact" as never, {
        max: loop.max,
      }) + ask;
    }
    if (loop.min !== null) {
      return translate("library.editor.group.fixRange" as never, {
        min: loop.min,
        max: loop.max,
      }) + ask;
    }
    return translate("library.editor.group.fixLimit" as never, {
      max: loop.max,
    }) + ask;
  };
  const limitOf = (group: TreeGroup): string | undefined => {
    if (group.perPhase && group.label === "each") {
      return translate("library.editor.group.eachPhase" as never);
    }
    if (group.perPhase && group.max !== undefined) {
      return translate("library.editor.group.fixRounds" as never, {
        max: group.max,
      });
    }
    if (
      group.loop !== undefined && group.loop.fix === (group.label === "fix")
    ) {
      return loopLimit(group.loop);
    }
    if (group.max === undefined) return undefined;
    if (group.label === "each") {
      return translate("library.editor.group.eachLimit" as never, {
        max: group.max,
      });
    }
    if (group.label === "fix") {
      return translate("library.editor.group.fixLimit" as never, {
        max: group.max,
      });
    }
    return undefined;
  };
  const wordFor = (label: GroupLabel): string =>
    translate(GROUP_LABEL[label] as never);
  const headingOf = (group: TreeGroup): string =>
    group.named ?? wordFor(group.label);
  const groupName = (
    label: string,
    limit: string | undefined,
    inside: number,
    inCode: boolean,
  ): string => {
    const said = limit === undefined
      ? translate("library.editor.canvas.boxName" as never, {
        count: inside,
        label,
      })
      : translate("library.editor.canvas.boxNameLimit" as never, {
        count: inside,
        label,
        limit,
      });
    return inCode && editedInCode !== undefined
      ? `${said} ${editedInCode}.`
      : said;
  };
  const noSteps = translate("library.editor.group.noSteps" as never);
  const emptyWords = (label: GroupLabel): string =>
    label === "call"
      ? translate("library.editor.group.callEmpty" as never)
      : noSteps;
  const glyphOf = (label: GroupLabel): ReactNode => {
    const name = GROUP_ICON[label];
    return name === undefined
      ? undefined
      : <IconGlyph name={name as never} size="small" />;
  };

  const renderBlock = (block: CanvasBlock): ReactNode => {
    switch (block.kind) {
      case "lane":
        return block.empty
          ? (
            <p className="text-sm text-foreground/70" data-variant="muted">
              {noSteps}
            </p>
          )
          : null;
      case "start":
        return startCard;
      case "step":
        return block.step === undefined
          ? null
          : seatCard(block.step) ?? card(block.step);
      case "end":
        return (
          <span data-canvas-end="true">
            <p className="text-xs text-foreground/70">
              {translate("library.editor.pathEnd" as never)}
            </p>
          </span>
        );
      case "if":
        return (
          <StepGroup
            data-group="if"
            codeMark={marked.has(block.id) ? codeMark() : undefined}
            icon={<IconGlyph name="branch" size="small" />}
            label={translate("library.editor.group.if" as never)}
          />
        );
      case "box":
      case "arm": {
        const group = block.group;
        if (group === undefined) return null;
        const arm = block.kind === "arm";
        const inCode = marked.has(block.id);
        const limit = limitOf(group);
        if (group.route !== undefined) {
          const route = group.route;
          const label = teamTitle(route, say);
          const subtitle = teamSubtitle(route, say);
          const exits = exitsLine(route, say, locale);
          return (
            <StepGroup
              data-group={group.label}
              codeMark={inCode ? codeMark() : undefined}
              empty={group.children.length === 0 ? noSteps : undefined}
              footer={exits}
              label={label}
              limit={subtitle}
              notice={holdsSeatRunsCannotStart(route)
                ? (
                  <ArtifactNotice tone="information">
                    {translate("library.editor.team.notice" as never)}
                  </ArtifactNotice>
                )
                : undefined}
              onSelect={canManage ? () => onSelect(group.id) : undefined}
              selectLabel={groupName(
                label,
                subtitle,
                stepsInside(group.children),
                inCode,
              )}
              selected={selectedId === group.id}
            />
          );
        }
        return (
          <StepGroup
            data-group={group.label}
            codeMark={inCode ? codeMark() : undefined}
            empty={group.children.length === 0
              ? emptyWords(group.label)
              : undefined}
            icon={arm ? undefined : glyphOf(group.label)}
            label={headingOf(group)}
            limit={limit}
            onSelect={canManage ? () => onSelect(group.id) : undefined}
            selectLabel={group.label === "call"
              ? wordFor(group.label)
              : groupName(
                headingOf(group),
                limit,
                stepsInside(group.children),
                inCode,
              )}
            selected={selectedId === group.id}
            variant={arm ? "arm" : "box"}
          />
        );
      }
    }
  };
  const renderAdd = (block: CanvasBlock): ReactNode => {
    if (
      block.kind !== "start" && block.kind !== "step" &&
      addAfter?.has(block.id) !== true
    ) return null;
    const afterId = block.kind === "start" ? null : block.id;
    const control = addControl(afterId);
    return control === null
      ? null
      : (
        <span data-canvas-add="true" data-connector={afterId ?? "start"}>
          {control}
        </span>
      );
  };

  const outlineAdd = (afterId: string | null): ReactNode => {
    const control = addControl(afterId);
    return control === null
      ? undefined
      : <span data-connector={afterId ?? "start"}>{control}</span>;
  };
  const stepRow = (node: TreeStep, inCode: boolean): ReactNode => {
    const facts = stepFacts(node);
    const marked = facts.codeOnly && !inCode;
    return (
      <OutlineRow
        add={outlineAdd(node.id)}
        codeMark={marked ? codeMark() : undefined}
        data-card={node.id}
        faded={marks?.get(node.id) === "removed"}
        icon={facts.glyph === undefined
          ? undefined
          : <IconGlyph name={facts.glyph as never} size="small" />}
        key={node.id}
        needsSetup={facts.drawing}
        needsSetupLabel={translate("library.editor.card.needsSetup" as never)}
        onSelect={canManage ? () => onSelect(node.id) : undefined}
        selectLabel={markedName(node, marked)}
        selected={selectedId === node.id}
        summary={facts.extra === undefined &&
            marks?.get(node.id) === undefined &&
            runMarks?.get(node.id) === undefined
          ? facts.summary
          : (
            <>
              {runBadge(node)}
              {chipOf(node)} {facts.summary}
              {facts.extra === undefined ? null : (
                <>
                  {" "}
                  <span data-step-extra="true">{facts.extra}</span>
                </>
              )}
            </>
          )}
        title={titleOf(node)}
      />
    );
  };
  const innerList = (held: readonly TreeNode[]): ReactNode =>
    held.length === 0
      ? (
        <p className="text-sm text-foreground/70" data-variant="muted">
          {noSteps}
        </p>
      )
      : <OutlineList>{outlineRows(held, true)}</OutlineList>;
  const teamRow = (node: TreeGroup, inCode: boolean): ReactNode => {
    const route = node.route;
    if (route === undefined) return null;
    const title = teamTitle(route, say);
    const subtitle = teamSubtitle(route, say);
    const exits = exitsLine(route, say, locale);
    return (
      <OutlineRow
        add={addBefore?.has(node.id) ? outlineAdd(node.id) : undefined}
        codeMark={inCode ? undefined : codeMark()}
        data-group={node.label}
        key={node.id}
        onSelect={canManage ? () => onSelect(node.id) : undefined}
        selectLabel={groupName(
          title,
          subtitle,
          stepsInside(node.children),
          !inCode,
        )}
        selected={selectedId === node.id}
        summary={subtitle}
        title={title}
      >
        <OutlineList>
          {holdsSeatRunsCannotStart(route)
            ? (
              <OutlineRow
                caption
                title={
                  <ArtifactNotice tone="information">
                    {translate("library.editor.team.notice" as never)}
                  </ArtifactNotice>
                }
              />
            )
            : null}
          {route.seats.map((seat) => (
            <OutlineRow
              data-card={seat.step.id}
              data-seat={seat.id}
              key={seat.step.id}
              onSelect={canManage ? () => onSelect(node.id) : undefined}
              summary={
                <>
                  {seat.id === route.entry ? startsHere : null}{" "}
                  {handsToLine(route, seat, say)}
                  {onlyAfter(route, seat.id, say, locale) === undefined
                    ? null
                    : ` · ${onlyAfter(route, seat.id, say, locale)}`}
                  {seatLimitInline(route, seat, say) === undefined
                    ? null
                    : ` · ${seatLimitInline(route, seat, say)}`}
                  {cannotRunText(seat, say)}
                </>
              }
              title={translate("library.editor.team.outlineSeat" as never, {
                seat: seatName(seat, say),
                filled: filledBy(seat, say, agentName, workflowOf),
              })}
            />
          ))}
          {exits === undefined ? null : (
            <OutlineRow
              caption
              title={
                <p className="text-sm text-foreground/70" data-variant="muted">
                  {exits}
                </p>
              }
            />
          )}
        </OutlineList>
      </OutlineRow>
    );
  };
  const groupRow = (node: TreeGroup, inCode: boolean): ReactNode => {
    if (node.route !== undefined) return teamRow(node, inCode);
    const limit = limitOf(node);
    return (
      <OutlineRow
        add={addBefore?.has(node.id) ? outlineAdd(node.id) : undefined}
        codeMark={inCode ? undefined : codeMark()}
        data-group={node.label}
        icon={glyphOf(node.label)}
        key={node.id}
        onSelect={canManage ? () => onSelect(node.id) : undefined}
        selectLabel={node.label === "call" ? wordFor(node.label) : groupName(
          headingOf(node),
          limit,
          stepsInside(node.children),
          !inCode,
        )}
        selected={selectedId === node.id}
        summary={limit}
        title={headingOf(node)}
      >
        {node.children.length === 0
          ? (
            <OutlineList>
              <OutlineRow
                caption
                title={
                  <p
                    className="text-sm text-foreground/70"
                    data-variant="muted"
                  >
                    {emptyWords(node.label)}
                  </p>
                }
              />
            </OutlineList>
          )
          : node.lanes === undefined
          ? innerList(node.children)
          : node.lanes.map((lane, position) => (
            <Fragment key={position}>
              <OutlineList>
                <OutlineRow
                  caption
                  title={
                    <p
                      className="text-sm text-foreground/70"
                      data-variant="muted"
                    >
                      {translate("library.editor.group.lane", {
                        n: position + 1,
                      })}
                    </p>
                  }
                />
                {lane.length === 0
                  ? (
                    <OutlineRow
                      caption
                      title={
                        <p
                          className="text-sm text-foreground/70"
                          data-variant="muted"
                        >
                          {noSteps}
                        </p>
                      }
                    />
                  )
                  : outlineRows(lane, true)}
              </OutlineList>
            </Fragment>
          ))}
      </OutlineRow>
    );
  };
  const outlineRows = (
    held: readonly TreeNode[],
    inCode: boolean,
  ): ReactNode[] => {
    const rows: ReactNode[] = [];
    for (let index = 0; index < held.length; index += 1) {
      const node = held[index];
      if (node.kind === "step") {
        rows.push(stepRow(node, inCode));
        continue;
      }
      const next = held[index + 1];
      if (
        node.label === "yes" && next !== undefined && next.kind === "group" &&
        next.label === "otherwise"
      ) {
        rows.push(
          <OutlineRow
            add={addBefore?.has(`if-${node.id}`)
              ? outlineAdd(`if-${node.id}`)
              : undefined}
            codeMark={inCode ? undefined : codeMark()}
            data-group="if"
            icon={<IconGlyph name="branch" size="small" />}
            key={`if-${node.id}`}
            title={translate("library.editor.group.if" as never)}
          >
            <OutlineList>
              {[node, next].map((arm) => (
                <OutlineRow
                  caption
                  data-group={arm.label}
                  key={arm.id}
                  title={wordFor(arm.label)}
                >
                  {innerList(arm.children)}
                </OutlineRow>
              ))}
            </OutlineList>
          </OutlineRow>,
        );
        index += 1;
        continue;
      }
      rows.push(groupRow(node, inCode));
    }
    return rows;
  };
  const outline = (
    <OutlineList
      aria-label={translate("library.editor.outline.label" as never)}
      data-ui-region="workflow-outline"
    >
      <OutlineRow
        add={tree.unreadable ? undefined : outlineAdd(null)}
        controls="editor-step-panel"
        data-card="start"
        icon={<IconGlyph name="lightning" size="small" />}
        onSelect={() => onSelect("start")}
        selected={selectedId === "start"}
        needsSetup={problems.get("start") !== undefined}
        needsSetupLabel={translate("library.editor.card.needsSetup")}
        summary={start?.line ??
          translate("library.editor.howItStartsLine")}
        title={start?.title ??
          translate("library.editor.howItStarts")}
      />
      {tree.unreadable ? null : outlineRows(drawn.nodes, false)}
    </OutlineList>
  );

  const [failed, setFailed] = useState(false);
  const Canvas = useMemo(
    () => lazy(() => import("./WorkflowCanvas.tsx")),
    [],
  );
  const mode = readOnlyPage ? "page" : "editor";

  if (tree.unreadable) {
    return (
      <div className="flex flex-col" data-ui-region="workflow-diagram">
        {startCard}
        <ArtifactNotice
          tone="error"
          action={
            <Button variant="outline" onClick={onViewAsCode}>
              {translate("library.editor.viewAsCode" as never)}
            </Button>
          }
        >
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">
              {translate("library.editor.unreadable.title" as never)}
            </p>
            <p className="text-sm">
              {translate("library.editor.unreadable.body" as never)}
            </p>
          </div>
        </ArtifactNotice>
      </div>
    );
  }
  if (phone || view === "outline" || failed) {
    return (
      <div
        className={cn(
          "flex flex-col gap-4",
          runMarks !== undefined && "pb-8",
        )}
        data-ui-region="workflow-diagram"
      >
        {failed && !phone && view !== "outline"
          ? (
            <ArtifactNotice
              tone="information"
              action={
                <Button
                  variant="outline"
                  onClick={() => globalThis.location.reload()}
                >
                  {translate("library.editor.canvas.retry" as never)}
                </Button>
              }
            >
              <p className="text-sm">
                {translate("library.editor.canvas.failed" as never)}
              </p>
            </ArtifactNotice>
          )
          : null}
        {outline}
      </div>
    );
  }
  return (
    <div data-ui-region="workflow-diagram">
      <CanvasBoundary onFail={() => setFailed(true)}>
        <Suspense
          fallback={
            <CanvasFrame
              height={graph.blocks.length * (STEP_SIZE.height + WIRE_LENGTH)}
              loading
              variant={mode === "page" ? "page" : "fill"}
            />
          }
        >
          <Canvas
            graph={graph}
            labels={{
              canvas: translate("library.editor.canvas.label" as never),
              fit: translate("library.editor.canvas.fit" as never),
              drag: translate("library.editor.canvas.drag" as never),
              zoomIn: translate("library.editor.canvas.zoomIn" as never),
              zoomOut: translate("library.editor.canvas.zoomOut" as never),
              undo: translate("library.editor.canvas.undo" as never),
              redo: translate("library.editor.canvas.redo" as never),
              zoom: (percent) =>
                translate("library.editor.canvas.zoomLevel" as never, {
                  percent,
                }),
            }}
            history={history}
            mode={mode}
            readable={runMarks !== undefined}
            focusId={runFocus}
            renderAdd={renderAdd}
            renderBlock={renderBlock}
            onClear={onClear}
            selectedId={selectedId}
            view={viewKey}
          />
        </Suspense>
      </CanvasBoundary>
    </div>
  );
}

class CanvasBoundary extends Component<
  { children: ReactNode; onFail: () => void },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onFail();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The action a drawn step runs, for a connector's label. */
function treeStepUses(tree: Tree, id: string): string | null {
  const walk = (held: readonly TreeNode[]): string | null => {
    for (const node of held) {
      if (node.kind === "step") {
        if (node.id === id) return node.uses;
      } else {
        const found = walk(node.children);
        if (found !== null) return found;
      }
    }
    return null;
  };
  return walk(tree.nodes);
}

function CodeMark({ label }: { label: string }) {
  const tip = useId();
  return (
    <span className="group/code relative inline-flex">
      <span aria-describedby={tip} aria-label={label} role="img">
        <IconGlyph name={"code" as never} size="small" />
      </span>
      <span
        className="pointer-events-none invisible absolute top-full right-0 z-50 mt-1 w-max max-w-xs rounded-md bg-foreground px-3 py-1.5 text-xs text-background group-[:hover]/code:visible"
        id={tip}
        role="tooltip"
      >
        {label}
      </span>
    </span>
  );
}

const PICKER_MAX = 448;
const PICKER_MARGIN = 24;

function roomAround(anchor: Element): number | null {
  const canvas = anchor.closest('[data-ui-region="workflow-canvas"]');
  if (canvas === null) return null;
  const edge = canvas.getBoundingClientRect();
  const at = anchor.getBoundingClientRect();
  const room = Math.max(at.top - edge.top, edge.bottom - at.bottom) -
    PICKER_MARGIN;
  return Math.max(Math.min(room, PICKER_MAX), 0);
}
