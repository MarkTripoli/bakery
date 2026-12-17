import type { ReactNode, Ref } from "react";
import {
  CheckIcon,
  CircleAlertIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

export type ProblemListRow = {
  readonly id: string;
  readonly where: string;
  readonly sentence: ReactNode;
  readonly onSelect?: () => void;
  readonly fix?: {
    readonly label: string;
    readonly accessibleName?: string;
    readonly disabled?: boolean;
    readonly onPress: () => void;
  };
};

export type ProblemListGroup = {
  readonly id: string;
  readonly title: string;
  readonly tone: "danger" | "warning" | "neutral";
  readonly rows: readonly ProblemListRow[];
};

export type ProblemListProps = {
  readonly status: ReactNode;
  readonly tone: "danger" | "warning" | "success";
  readonly groups?: readonly ProblemListGroup[];
  readonly toggle?: {
    readonly open: boolean;
    readonly showLabel: string;
    readonly hideLabel: string;
    readonly onOpenChange: (open: boolean) => void;
  };
  readonly statusRef?: Ref<HTMLParagraphElement>;
  readonly "data-testid"?: string;
};

type Tone = ProblemListProps["tone"] | ProblemListGroup["tone"];

const TONE_ICON = {
  danger: CircleAlertIcon,
  warning: TriangleAlertIcon,
  neutral: InfoIcon,
  success: CheckIcon,
} as const;

const TONE_GLYPH = {
  danger: "error",
  warning: "warning",
  neutral: "info",
  success: "check",
} as const;

const TONE_COLOR = {
  danger: "text-destructive",
  warning: "text-warning",
  neutral: "text-muted-foreground",
  success: "text-success",
} as const;

function ToneIcon({ tone }: { readonly tone: Tone }) {
  const Icon = TONE_ICON[tone];
  return (
    <Icon
      aria-hidden="true"
      className={cn("mt-0.5 size-4 shrink-0", TONE_COLOR[tone])}
      data-variant={TONE_GLYPH[tone]}
    />
  );
}

export function ProblemList(
  {
    status,
    tone,
    groups = [],
    toggle,
    statusRef,
    "data-testid": testId,
  }: ProblemListProps,
) {
  const open = toggle?.open ?? true;
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-slot="problem-list"
      data-state={open ? "open" : "closed"}
      data-testid={testId}
    >
      <div
        className="flex flex-wrap items-center gap-3 border-b border-border pb-2"
        data-slot="problem-list-status"
        data-tone={tone}
      >
        <ToneIcon tone={tone} />
        <p
          className="min-w-0 flex-[1_1_12rem] text-sm break-words [overflow-wrap:anywhere] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          ref={statusRef}
          role="status"
          tabIndex={-1}
        >
          {status}
        </p>
        {toggle !== undefined && groups.length > 0
          ? (
            <Button
              aria-expanded={open}
              onClick={() => toggle.onOpenChange(!open)}
              variant="secondary"
            >
              {open ? toggle.hideLabel : toggle.showLabel}
            </Button>
          )
          : null}
      </div>
      {open
        ? groups.map((group) => (
          <div
            className="flex min-w-0 flex-col gap-2"
            data-slot="problem-list-group"
            key={group.id}
          >
            <h2 className="text-xs font-semibold text-muted-foreground">
              {group.title}
            </h2>
            <ul className="m-0 list-none p-0">
              {group.rows.map((row) => (
                <ProblemRow key={row.id} row={row} tone={group.tone} />
              ))}
            </ul>
          </div>
        ))
        : null}
    </div>
  );
}

function ProblemRow(
  { row, tone }: {
    readonly row: ProblemListRow;
    readonly tone: ProblemListGroup["tone"];
  },
) {
  const words = (
    <>
      <span
        className={cn(
          "text-xs text-muted-foreground",
          row.onSelect ? "text-primary underline" : null,
        )}
        data-slot="problem-list-where"
      >
        {row.where}
      </span>
      <span>{row.sentence}</span>
    </>
  );
  const wordsClass =
    "flex min-h-(--target-min) min-w-0 flex-[1_1_16rem] flex-col items-start text-left text-sm [overflow-wrap:anywhere]";
  return (
    <li
      className="flex flex-wrap items-start gap-3 border-b border-border py-3"
      data-slot="problem-list-row"
      data-tone={tone}
    >
      <ToneIcon tone={tone} />
      {row.onSelect
        ? (
          <button
            className={cn(
              wordsClass,
              "cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            )}
            data-slot="problem-list-words"
            onClick={row.onSelect}
            type="button"
          >
            {words}
          </button>
        )
        : (
          <div className={wordsClass} data-slot="problem-list-words">
            {words}
          </div>
        )}
      {row.fix
        ? (
          <Button
            aria-label={row.fix.accessibleName}
            disabled={row.fix.disabled}
            onClick={row.fix.onPress}
            variant="secondary"
          >
            {row.fix.label}
          </Button>
        )
        : null}
    </li>
  );
}
