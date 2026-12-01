import type { ReactNode, Ref } from "react";
import { Button } from "../atoms/Button.tsx";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import "./problem-list.css";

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

const TONE_GLYPH = {
  danger: "error",
  warning: "warning",
  neutral: "info",
  success: "check",
} as const;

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
      className="ui-problem-list"
      data-testid={testId}
      data-ui-component="problemList"
      data-variant="default"
      data-state={open ? "open" : "closed"}
    >
      <div className="ui-problem-list__status" data-tone={tone}>
        <IconGlyph name={TONE_GLYPH[tone]} size="small" />
        <p
          className="ui-problem-list__line"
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
          <div className="ui-problem-list__group" key={group.id}>
            <h2 className="ui-problem-list__title">{group.title}</h2>
            <ul className="ui-problem-list__rows">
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
      <span className="ui-problem-list__where">{row.where}</span>
      <span>{row.sentence}</span>
    </>
  );
  return (
    <li className="ui-problem-list__row" data-tone={tone}>
      <IconGlyph name={TONE_GLYPH[tone]} size="small" />
      {row.onSelect
        ? (
          <button
            className="ui-problem-list__words"
            onClick={row.onSelect}
            type="button"
          >
            {words}
          </button>
        )
        : <div className="ui-problem-list__words">{words}</div>}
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
