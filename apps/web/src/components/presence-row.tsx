import type { HTMLAttributes } from "react";
import {
  AlertTriangleIcon,
  CheckIcon,
  RefreshCwIcon,
  TerminalIcon,
  WifiOffIcon,
} from "lucide-react";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

export type PresencePerson = {
  readonly id: string;
  readonly name: string;
  readonly kind: "person" | "agent" | "service";
  readonly src?: string;
  readonly color?: 1 | 2 | 3 | 4 | 5 | 6;
};

export type PresenceSaveState =
  | "saved"
  | "sending"
  | "offline"
  | "catching-up"
  | "refused";

export type PresenceRowProps =
  & Omit<HTMLAttributes<HTMLDivElement>, "children" | "role">
  & {
    "aria-label": string;
    people: readonly PresencePerson[];
    maxVisible?: number;
    overflowLabel: string;
    status: string;
    saveState?: PresenceSaveState;
    saveLabel?: string;
  };

const SAVE_ICON = {
  saved: CheckIcon,
  sending: RefreshCwIcon,
  offline: WifiOffIcon,
  "catching-up": RefreshCwIcon,
  refused: AlertTriangleIcon,
} as const;

const SAVE_TONE: Record<PresenceSaveState, string> = {
  saved: "text-muted-foreground",
  sending: "text-muted-foreground",
  offline: "text-warning",
  "catching-up": "text-muted-foreground",
  refused: "text-destructive",
};

const PRESENCE_RING: Record<NonNullable<PresencePerson["color"]>, string> = {
  1: "ring-2 ring-(--color-presence-1)",
  2: "ring-2 ring-(--color-presence-2)",
  3: "ring-2 ring-(--color-presence-3)",
  4: "ring-2 ring-(--color-presence-4)",
  5: "ring-2 ring-(--color-presence-5)",
  6: "ring-2 ring-(--color-presence-6)",
};

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) =>
    word.charAt(0).toUpperCase()
  ).join("");
}

export function PresenceRow(
  {
    className,
    maxVisible = 5,
    overflowLabel,
    people,
    saveLabel,
    saveState,
    status,
    ...props
  }: PresenceRowProps,
) {
  const shown = people.slice(0, maxVisible);
  const hidden = people.length - shown.length;
  const SaveIcon = saveState === undefined ? null : SAVE_ICON[saveState];
  return (
    <div
      {...props}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm",
        className,
      )}
      data-slot="presence-row"
      data-state={saveState}
      role="group"
    >
      <AvatarGroup>
        {shown.map((person) => (
          <Avatar
            className={person.color === undefined
              ? undefined
              : PRESENCE_RING[person.color]}
            data-kind={person.kind}
            data-presence-color={person.color}
            key={person.id}
            size="sm"
          >
            {person.src
              ? <AvatarImage alt={person.name} src={person.src} />
              : null}
            <AvatarFallback aria-label={person.name} role="img">
              {person.kind === "person"
                ? initials(person.name)
                : <TerminalIcon aria-hidden="true" className="size-3" />}
            </AvatarFallback>
          </Avatar>
        ))}
        {hidden > 0
          ? (
            <AvatarGroupCount aria-label={overflowLabel} role="img">
              +{hidden}
            </AvatarGroupCount>
          )
          : null}
      </AvatarGroup>
      <span className="min-w-0 flex-1 text-muted-foreground">{status}</span>
      {saveState !== undefined && saveLabel !== undefined && SaveIcon
        ? (
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-xs",
              SAVE_TONE[saveState],
            )}
            role="status"
          >
            <SaveIcon aria-hidden="true" className="size-3.5" />
            <span>{saveLabel}</span>
          </span>
        )
        : null}
    </div>
  );
}
