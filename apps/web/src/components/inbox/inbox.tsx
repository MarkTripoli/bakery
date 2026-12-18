import type { MouseEvent, ReactNode } from "react";
import {
  CheckIcon,
  CircleHelpIcon,
  FileTextIcon,
  InboxIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { PageHero } from "@/components/ui/page-hero";
import { PANEL_SURFACE } from "@/components/ui/panel";

export type InboxTile =
  | "check"
  | "warning"
  | "shield"
  | "question"
  | "document";

const TILE_ICON = {
  check: CheckIcon,
  warning: TriangleAlertIcon,
  shield: ShieldCheckIcon,
  question: CircleHelpIcon,
  document: FileTextIcon,
} as const;

const ROW_MUTED =
  "text-subtle group-hover/row:text-foreground/75 group-data-[selected=true]/row:text-foreground/75";

function Hint(
  { children, text }: { readonly children: ReactNode; readonly text: string },
) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

export function InboxPage({ children }: { readonly children: ReactNode }) {
  return (
    <TooltipProvider>
      <div
        data-slot="inbox-page"
        className="flex min-w-0 flex-col gap-6 pb-10 text-sm text-foreground"
      >
        {children}
      </div>
    </TooltipProvider>
  );
}

export function InboxHeader(
  { action, lead, title }: {
    readonly title: string;
    readonly lead?: string;
    readonly action?: ReactNode;
  },
) {
  return (
    <div
      data-slot="inbox-header"
      data-ui-component="notificationPageHeader"
      className="flex flex-wrap items-start justify-between gap-2"
    >
      <PageHero lead={lead} title={title} />
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  );
}

export type InboxView = Readonly<{ id: string; label: string }>;

export type InboxSelectAll = Readonly<{
  label: string;
  checked: boolean;
  mixed: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}>;

export type InboxBulkAction = Readonly<{
  key: "read" | "unread";
  label: string;
  disabled: boolean;
  reason: string | null;
  onAct: () => void;
}>;

export type InboxSelection = Readonly<{
  label: string;
  count: string;
  actions: readonly InboxBulkAction[];
  clearLabel: string;
  onClear: () => void;
}>;

function BulkBar(
  { dock, selection }: {
    readonly selection: InboxSelection;
    readonly dock: boolean;
  },
) {
  return (
    <div
      aria-label={selection.label}
      data-slot="inbox-bulk"
      data-dock={dock ? "true" : undefined}
      role="toolbar"
      className={cn(
        "flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2",
        dock &&
          "sticky z-10 gap-1 rounded-b-lg border-t border-line bg-popover px-2 py-2 backdrop-blur-xl max-[743px]:bottom-[calc(var(--border-default)+var(--space-1)+max(var(--space-1),env(safe-area-inset-bottom))+var(--space-10)+var(--space-2)+var(--space-0-5))]",
      )}
    >
      <span
        className={cn("flex-1 font-medium whitespace-nowrap", dock && "ps-1")}
      >
        {selection.count}
      </span>
      {selection.actions.map((action) => {
        const button = (
          <Button
            data-mark={action.key}
            disabled={action.disabled}
            onClick={action.onAct}
            size="sm"
            variant="outline"
            className={cn("pointer-coarse:h-11", dock && "px-2")}
          >
            {action.label}
          </Button>
        );
        return action.reason === null
          ? <span key={action.key}>{button}</span>
          : (
            <Hint key={action.key} text={action.reason}>
              <span
                tabIndex={0}
                className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {button}
              </span>
            </Hint>
          );
      })}
      <Hint text={selection.clearLabel}>
        <Button
          aria-label={selection.clearLabel}
          onClick={selection.onClear}
          size="icon-sm"
          variant="ghost"
          className="pointer-coarse:size-11"
        >
          <XIcon aria-hidden="true" />
        </Button>
      </Hint>
    </div>
  );
}

export function InboxFrame(
  {
    action,
    children,
    label,
    onView,
    phone,
    selectAll,
    selection,
    view,
    views,
  }: {
    readonly label: string;
    readonly views: readonly InboxView[];
    readonly view: string;
    readonly onView: (id: string) => void;
    readonly action?: ReactNode;
    readonly selectAll?: InboxSelectAll;
    readonly selection?: InboxSelection;
    readonly phone: boolean;
    readonly children: ReactNode;
  },
) {
  const selecting = selection !== undefined;
  const barInHead = selecting && !phone;
  return (
    <Tabs
      data-slot="inbox-frame"
      data-state={selecting ? "selecting" : "default"}
      data-ui-component="notificationListFrame"
      data-variant={selectAll === undefined ? "plain" : "selectable"}
      onValueChange={onView}
      value={view}
      className={cn(PANEL_SURFACE, "min-w-0 gap-0")}
    >
      <div
        data-slot="inbox-head"
        className="sticky top-(--crumb-h) z-10 flex min-h-13 items-center gap-3 rounded-t-lg border-b border-line bg-popover px-4 py-2 backdrop-blur-xl"
      >
        {selectAll === undefined ? null : (
          <Checkbox
            aria-label={selectAll.label}
            checked={selectAll.checked
              ? true
              : selectAll.mixed
              ? "indeterminate"
              : false}
            disabled={selectAll.disabled}
            onCheckedChange={(checked) => selectAll.onChange(checked === true)}
          />
        )}
        {barInHead ? <BulkBar dock={false} selection={selection} /> : null}
        <div
          className={barInHead
            ? "hidden"
            : "flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2"}
        >
          <TabsList
            aria-label={label}
            variant="line"
            className="max-w-full min-w-0 justify-start overflow-x-auto overflow-y-hidden"
          >
            {views.map((item) => (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className="shrink-0 pointer-coarse:min-h-11"
              >
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {action}
        </div>
      </div>
      <TabsContent
        data-slot="inbox-body"
        value={view}
        className="min-w-0 pb-2"
      >
        {children}
      </TabsContent>
      {selecting && phone ? <BulkBar dock selection={selection} /> : null}
    </Tabs>
  );
}

export function InboxGroups({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-slot="inbox-groups"
      data-ui-component="notificationGroups"
      className="flex flex-col"
    >
      {children}
    </div>
  );
}

export function InboxGroup(
  { children, heading }: {
    readonly heading: string;
    readonly children: ReactNode;
  },
) {
  return (
    <section data-slot="inbox-group" data-ui-component="notificationGroup">
      <h3 className="mt-2 flex min-h-9 items-center border-y border-line bg-raised/40 px-4 text-xs font-medium text-subtle">
        {heading}
      </h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

export type InboxRowProps = Readonly<{
  id: string;
  headline: ReactNode;
  destination: ReactNode;
  exactTime: string;
  relativeTime: string;
  unread: boolean;
  unreadLabel: string;
  actor:
    | Readonly<{ kind: "person"; name: string; src: string | null }>
    | Readonly<{ kind: "event"; tile: InboxTile }>;
  href: string | null;
  highlighted: boolean;
  waitingLabel?: string;
  onSelect?: (event: MouseEvent<HTMLAnchorElement>) => void;
  selection?: Readonly<{
    checked: boolean;
    label: string;
    onChange: (checked: boolean) => void;
  }>;
  readToggle?: Readonly<{
    label: string;
    name: string;
    disabled: boolean;
    onToggle: () => void;
  }>;
}>;

export function InboxRow(
  {
    actor,
    destination,
    exactTime,
    headline,
    highlighted,
    href,
    id,
    onSelect,
    readToggle,
    relativeTime,
    selection,
    unread,
    unreadLabel,
    waitingLabel,
  }: InboxRowProps,
) {
  const Tile = actor.kind === "event" ? TILE_ICON[actor.tile] : null;
  const body = (
    <>
      <span aria-hidden="true" className="flex size-8 flex-none">
        {actor.kind === "person"
          ? (
            <Avatar className="size-8">
              {actor.src === null
                ? null
                : <AvatarImage alt="" src={actor.src} />}
              <AvatarFallback>
                {actor.name.slice(0, 1).toUpperCase()}
              </AvatarFallback>
            </Avatar>
          )
          : Tile === null
          ? null
          : (
            <span
              className={cn(
                "flex size-8 items-center justify-center rounded-full border",
                actor.tile === "warning"
                  ? "border-transparent bg-danger-soft text-danger"
                  : actor.tile === "shield"
                  ? "border-transparent bg-orange-soft text-orange"
                  : "bg-raised text-subtle",
              )}
            >
              <Tile className="size-4" />
            </span>
          )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          data-rail="truncation-allowed"
          className={cn(
            "line-clamp-2 wrap-anywhere",
            unread ? "font-medium" : "text-foreground/80",
          )}
        >
          {unread ? <span className="sr-only">{unreadLabel}</span> : null}
          {headline}
        </span>
        <span className={cn("flex min-w-0", ROW_MUTED)}>
          <span
            data-rail="truncation-allowed"
            data-ui-part="notificationDestination"
            className="truncate"
          >
            {destination}
          </span>
          <span
            aria-hidden="true"
            className="flex-none whitespace-pre md:hidden"
          >
            {" · "}
            {relativeTime}
          </span>
        </span>
        {waitingLabel === undefined ? null : (
          <span
            data-ui-part="notificationWaiting"
            className="flex items-center gap-2 text-xs text-orange"
          >
            <span
              aria-hidden="true"
              className="size-1.5 flex-none rounded-full bg-orange"
            />
            {waitingLabel}
          </span>
        )}
      </span>
      <time
        dateTime={exactTime}
        title={exactTime}
        className={cn("flex-none text-xs max-md:sr-only", ROW_MUTED)}
      >
        <span aria-hidden="true">{relativeTime}</span>
        <span className="sr-only">{exactTime}</span>
      </time>
    </>
  );
  const link = "flex min-w-0 flex-1 items-center gap-3.5 py-3.5 pr-4 pl-1";
  return (
    <li
      data-highlighted={highlighted ? "true" : undefined}
      data-selected={selection?.checked ? "true" : undefined}
      data-state={highlighted
        ? "highlighted"
        : selection?.checked
        ? "selected"
        : href === null
        ? "unavailable-destination"
        : waitingLabel !== undefined
        ? "waiting"
        : unread
        ? "unread"
        : "read"}
      data-ui-component="notificationRow"
      data-unread={unread ? "true" : "false"}
      data-variant={actor.kind}
      id={`notification-${id}`}
      className="group/row flex items-center gap-1 border-b border-line pl-4 transition-colors last:border-b-0 hover:bg-raised data-[highlighted=true]:outline-2 data-[highlighted=true]:-outline-offset-2 data-[highlighted=true]:outline-ring data-[selected=true]:bg-raised"
    >
      {selection === undefined ? null : (
        <Checkbox
          aria-label={selection.label}
          checked={selection.checked}
          onCheckedChange={(checked) => selection.onChange(checked === true)}
        />
      )}
      {readToggle === undefined ? null : (
        <Hint text={readToggle.label}>
          <Button
            aria-label={readToggle.name}
            data-ui-part="notificationReadToggle"
            disabled={readToggle.disabled}
            onClick={readToggle.onToggle}
            size="icon"
            type="button"
            variant="ghost"
            className="flex-none rounded-full disabled:cursor-progress pointer-coarse:size-11"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-2.5 rounded-full border",
                unread
                  ? "border-primary bg-primary"
                  : "border-input md:border-transparent md:group-focus-within/row:border-input md:group-hover/row:border-input",
              )}
            />
          </Button>
        </Hint>
      )}
      {href === null ? <div className={link}>{body}</div> : (
        <a
          href={href}
          onClick={onSelect}
          className={cn(
            link,
            "rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          )}
        >
          {body}
        </a>
      )}
    </li>
  );
}

export function InboxLoading() {
  return (
    <div data-slot="inbox-loading" className="flex flex-col gap-4 px-4 py-4">
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="size-4 flex-none" />
          <Skeleton className="size-8 flex-none rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function InboxEmpty(
  { description, title }: {
    readonly title: string;
    readonly description: string;
  },
) {
  return (
    <div
      data-slot="inbox-empty"
      data-ui-component="emptyState"
      className="flex min-h-64 flex-col items-center justify-center px-8 py-12 text-center"
    >
      <span
        aria-hidden="true"
        className="grid size-12 place-items-center rounded-full border bg-raised text-subtle"
      >
        <InboxIcon className="size-5" />
      </span>
      <h2 className="mt-5 text-base font-medium">{title}</h2>
      <p className="mt-1.5 max-w-88 text-subtle">{description}</p>
    </div>
  );
}

export function InboxMore({ children }: { readonly children: ReactNode }) {
  return <div data-slot="inbox-more" className="px-4 pt-2">{children}</div>;
}
