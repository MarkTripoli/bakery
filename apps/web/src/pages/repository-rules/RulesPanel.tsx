import type { MessageKey } from "@bakery/i18n";
import { Badge } from "@/components/ui/badge";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "cn";
import { createPortal } from "react-dom";
import { CircleHelpIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  ExpandableText,
  StackedRow,
} from "@/components/ui/data-table";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { AccountMenu } from "../AccountMenu.tsx";
import {
  accessOf,
  enforcementOf,
  RULE_NAME,
  type RuleEntry,
  summarize,
} from "./presentation.ts";

const HELP_OPENED = "bakery:rule-help-opened";
const HELP_GAP = 8;
const HELP_EDGE = 16;
const PHONE_HELP_MIN = 72;
const PHONE_QUERY = "(max-width: 743px)";

type HelpPlace = {
  readonly style: CSSProperties;
  readonly x: number;
  readonly y: number;
};

const isPhoneWidth = () => globalThis.matchMedia(PHONE_QUERY).matches;

function placeHelp(button: HTMLElement, panel: HTMLElement): CSSProperties {
  const box = button.getBoundingClientRect();
  const rtl = getComputedStyle(button).direction === "rtl";
  const width = document.documentElement.clientWidth;
  const height = globalThis.innerHeight;
  const size = panel.getBoundingClientRect();
  const top = Math.max(
    HELP_EDGE,
    Math.min(box.top, height - size.height - HELP_EDGE),
  );
  const room = Math.min(320, width - 2 * HELP_EDGE);
  const start = Math.max(
    HELP_EDGE,
    Math.min(rtl ? box.right - room : box.left, width - room - HELP_EDGE),
  );
  const others = [
    ...document.querySelectorAll('[data-slot="rule-help-trigger"]'),
  ].filter((other) => other !== button).map((other) =>
    other.getBoundingClientRect()
  );
  const covers = (x: number, y: number) =>
    others.some((other) =>
      x < other.right && other.left < x + size.width &&
      y < other.bottom && other.top < y + size.height
    );
  const beside = (x: number): HelpPlace => ({
    style: { left: x, top },
    x,
    y: top,
  });
  const after = box.right + HELP_GAP;
  const before = box.left - HELP_GAP - size.width;
  const fitsAfter = after + size.width <= width - HELP_EDGE;
  const fitsBefore = before >= HELP_EDGE;
  const preferred = rtl
    ? (fitsBefore ? [beside(before)] : [])
    : (fitsAfter ? [beside(after)] : []);
  const last = rtl
    ? (fitsAfter ? [beside(after)] : [])
    : (fitsBefore ? [beside(before)] : []);
  const below: HelpPlace = {
    style: { left: start, top: box.bottom + HELP_GAP },
    x: start,
    y: box.bottom + HELP_GAP,
  };
  const above: HelpPlace = {
    style: { left: start, bottom: height - box.top },
    x: start,
    y: box.top - HELP_GAP - size.height,
  };
  const verticals = box.top < height / 2 ? [below, above] : [above];
  const candidates = [...preferred, ...verticals, ...last];
  return (candidates.find((candidate) => !covers(candidate.x, candidate.y)) ??
    candidates[0]).style;
}

export function RuleHelpTip(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  const { translate } = useI18n();
  const id = useId();
  const textId = `${id}-text`;
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLSpanElement>(null);
  const restoringFocus = useRef(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = !dismissed && (hovered || focused || tapped);

  const dismiss = () => {
    setHovered(false);
    setTapped(false);
    setDismissed(true);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const button = buttonRef.current;
      const panel = panelRef.current;
      if (!panel) return;
      for (const side of ["left", "top", "bottom", "max-height"]) {
        panel.style.removeProperty(side);
      }
      if (button && isPhoneWidth()) {
        const below = globalThis.innerHeight - HELP_EDGE - HELP_GAP -
          button.getBoundingClientRect().bottom;
        if (below >= PHONE_HELP_MIN && below < globalThis.innerHeight / 2) {
          panel.style.setProperty("max-height", `${below}px`);
        }
      }
      if (button && !isPhoneWidth()) {
        for (const [side, at] of Object.entries(placeHelp(button, panel))) {
          panel.style.setProperty(side, `${at}px`);
        }
      }
    };
    update();
    globalThis.addEventListener("resize", update);
    globalThis.addEventListener("scroll", update, true);
    return () => {
      globalThis.removeEventListener("resize", update);
      globalThis.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    globalThis.dispatchEvent(new CustomEvent(HELP_OPENED, { detail: id }));
  }, [open, id]);

  useEffect(() => {
    const closeForAnother = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === id) return;
      dismiss();
    };
    globalThis.addEventListener(HELP_OPENED, closeForAnother);
    return () => globalThis.removeEventListener(HELP_OPENED, closeForAnother);
  }, [id]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) => insideHelp(target);
    const outside = (event: PointerEvent) => {
      if (!inside(event.target)) dismiss();
    };
    const scrolled = (event: Event) => {
      if (inside(event.target)) return;
      if (isPhoneWidth()) setDismissed(true);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    globalThis.addEventListener("scroll", scrolled, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      globalThis.removeEventListener("scroll", scrolled, true);
    };
  }, [open]);

  const insideHelp = (target: EventTarget | null) =>
    target instanceof Node &&
    ((rootRef.current?.contains(target) ?? false) ||
      (panelRef.current?.contains(target) ?? false));

  const close = () => {
    setDismissed(true);
    setTapped(false);
    restoringFocus.current = true;
    buttonRef.current?.focus();
    restoringFocus.current = false;
  };

  return (
    <span
      className="relative inline-flex align-middle"
      data-slot="rule-help"
      data-state={open ? (focused ? "focus" : "open") : "closed"}
      onBlur={(event) => {
        if (!insideHelp(event.relatedTarget)) {
          setFocused(false);
          setTapped(false);
        }
      }}
      onFocus={() => {
        setFocused(true);
        if (!restoringFocus.current) setDismissed(false);
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        setDismissed(false);
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      ref={rootRef}
    >
      <Button
        aria-describedby={textId}
        aria-label={label}
        className="border-0 text-muted-foreground pointer-coarse:-m-2.5 pointer-coarse:size-11"
        data-slot="rule-help-trigger"
        onClick={() => {
          setDismissed(false);
          setTapped((current) => !current);
        }}
        ref={buttonRef}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <CircleHelpIcon aria-hidden="true" />
      </Button>
      {open
        ? createPortal(
          <span
            className={cn(
              "fixed z-50 flex w-max max-w-[min(20rem,calc(100vw-2rem))] flex-col gap-1 rounded-lg bg-popover px-3 py-2 text-start text-xs whitespace-normal text-popover-foreground shadow-md ring-1 ring-foreground/10",
              "max-[743px]:inset-x-4 max-[743px]:top-auto max-[743px]:bottom-4 max-[743px]:w-auto max-[743px]:max-w-none max-[743px]:max-h-[50dvh] max-[743px]:overflow-y-auto max-[743px]:text-sm",
            )}
            data-open-by={focused ? "focus" : "pointer"}
            data-slot="rule-help-content"
            onPointerDown={() => {
              if (!isPhoneWidth()) dismiss();
            }}
            ref={panelRef}
          >
            <span
              className="hidden items-center justify-between gap-2 max-[743px]:flex"
              data-slot="rule-help-head"
            >
              <span className="font-medium" data-slot="rule-help-title">
                {label}
              </span>
              <Button
                aria-label={translate("repository.rules.help.close")}
                className="border-0"
                data-slot="rule-help-close"
                onClick={close}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <XIcon aria-hidden="true" />
              </Button>
            </span>
            <span
              className="block max-w-80 text-muted-foreground"
              data-slot="rule-help-text"
              id={textId}
              role="tooltip"
            >
              {children}
            </span>
          </span>,
          document.body,
        )
        : null}
    </span>
  );
}

type RulesPanelProps = {
  readonly rows: readonly RuleEntry[];
  readonly published: ReadonlyMap<string, RuleEntry>;
  readonly changed: ReadonlySet<string>;
  readonly phone: boolean;
  readonly onEdit: (ruleKey: string) => void;
};

export function RulesPanel(
  { rows, published, changed, phone, onEdit }: RulesPanelProps,
) {
  const { translate } = useI18n();
  const nameOf = (row: RuleEntry) => translate(RULE_NAME[row.ruleKey]);
  const wasText = (
    row: RuleEntry,
    read: (entry: RuleEntry) => MessageKey,
  ) => {
    const before = published.get(row.ruleKey);
    if (!before || !changed.has(row.ruleKey)) return null;
    if (read(before) === read(row)) return null;
    return translate("settings.repositoryRules.was", {
      value: translate(read(before)),
    });
  };
  const was = (row: RuleEntry, read: (entry: RuleEntry) => MessageKey) => {
    const text = wasText(row, read);
    return text === null
      ? null
      : <p className="text-sm text-muted-foreground">{text}</p>;
  };
  const editedBadge = (row: RuleEntry) =>
    changed.has(row.ruleKey)
      ? (
        <Badge variant="secondary">
          {translate("settings.repositoryRules.edited")}
        </Badge>
      )
      : null;
  const moreMenu = (row: RuleEntry) => {
    const name = nameOf(row);
    return (
      <AccountMenu
        compact
        items={[{
          id: "edit",
          label: translate("settings.repositoryRules.edit"),
          disabled: false,
        }]}
        label={translate("settings.repositoryRules.more.named", { rule: name })}
        onSelect={() => onEdit(row.ruleKey)}
        trigger={
          <>
            {translate("settings.repositoryRules.more")}
            <span className="sr-only">
              {translate("settings.repositoryRules.more.about", {
                rule: name,
              })}
            </span>
          </>
        }
      />
    );
  };

  if (phone) {
    return (
      <div
        className="flex flex-col"
        aria-label={translate("settings.repositoryRules.table.caption")}
        role="list"
      >
        {rows.map((row) => (
          <div key={row.ruleKey} role="listitem">
            <StackedRow
              title={
                <div className="flex items-center gap-1">
                  <span>{nameOf(row)}</span>
                  {editedBadge(row)}
                </div>
              }
            >
              <p className="text-xs text-muted-foreground">
                {[
                  translate("settings.repositoryRules.enforcementAccess", {
                    enforcement: translate(enforcementOf(row)),
                    access: translate(
                      row.locked
                        ? "settings.repositoryRules.access.lockedShort"
                        : "settings.repositoryRules.access.overrideShort",
                    ),
                  }),
                  wasText(row, enforcementOf),
                  wasText(row, accessOf),
                ].filter((part) => part !== null).join(" · ")}
              </p>
              <p className="text-xs text-muted-foreground">
                {summarize(row, translate)}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {moreMenu(row)}
              </div>
            </StackedRow>
          </div>
        ))}
      </div>
    );
  }

  return (
    <DataTable<RuleEntry>
      caption={translate("settings.repositoryRules.table.caption")}
      captionHidden
      columns={[
        {
          id: "rule",
          header: translate("settings.repositoryRules.column.rule"),
          cell: (row) => (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm">{nameOf(row)}</p>
                {editedBadge(row)}
              </div>
              <ExpandableText
                hideControlLabel={translate(
                  "repository.rules.summary.hide.named",
                  { rule: nameOf(row) },
                )}
                hideLabel={translate("core.actions.showLess")}
                showControlLabel={translate(
                  "repository.rules.summary.show.named",
                  { rule: nameOf(row) },
                )}
                showLabel={translate("core.actions.showAll")}
              >
                {summarize(row, translate)}
              </ExpandableText>
            </div>
          ),
        },
        {
          id: "enforcement",
          width: "18%",
          header: (
            <div className="flex items-center gap-1">
              <span>
                {translate("settings.repositoryRules.column.enforcement")}
              </span>
              <RuleHelpTip
                label={translate("repository.rules.help.enforcement")}
              >
                {translate("repository.rules.column.enforcement.help")}
              </RuleHelpTip>
            </div>
          ),
          cell: (row) => (
            <div className="flex flex-col gap-1">
              <p className="text-sm">{translate(enforcementOf(row))}</p>
              {was(row, enforcementOf)}
            </div>
          ),
        },
        {
          id: "access",
          width: "24%",
          header: (
            <div className="flex items-center gap-1">
              <span>{translate("settings.repositoryRules.column.access")}</span>
              <RuleHelpTip
                label={translate("settings.repositoryRules.help.accessLabel")}
              >
                {translate("settings.repositoryRules.help.access")}
              </RuleHelpTip>
            </div>
          ),
          cell: (row) => (
            <div className="flex flex-col gap-1">
              <p className="text-sm">{translate(accessOf(row))}</p>
              {was(row, accessOf)}
            </div>
          ),
        },
        {
          id: "actions",
          header: translate("settings.repositoryRules.column.actions"),
          align: "end",
          width: "12%",
          cell: moreMenu,
        },
      ]}
      getRowKey={(row) => row.ruleKey}
      rowSize="auto"
      rows={[...rows]}
      state="ready"
      variant="ruled"
    />
  );
}
