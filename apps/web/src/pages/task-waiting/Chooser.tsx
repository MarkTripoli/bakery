import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ChevronDownIcon,
  LoaderCircleIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { FormField } from "@/components/form-field";
import { DataTable } from "@/components/task-data-table";
import { PROVIDER_MARKS } from "@/lib/provider-marks";
import { cn } from "@/lib/utils";
import { Notice } from "../task-conversation/Notice.tsx";
import type { Translator } from "@bakery/i18n";
import {
  agentName,
  choiceSummary,
  choosable,
  chooserIntro,
  continueLabel,
  costLine,
  type Offer,
  paymentLabel,
  paymentNotice,
  paymentShort,
  providerEntries,
  type ProviderEntry,
  searchTargets,
  stateLabel,
  SUGGESTED,
  type Target,
  targetsOf,
  unavailableLines,
  unavailableSummary,
} from "./model.ts";

function Disclosure(
  { summary, children, ...props }:
    & Omit<React.HTMLAttributes<HTMLDetailsElement>, "children" | "onToggle">
    & { summary: ReactNode; children: ReactNode },
) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="group"
      open={open}
      {...props}
      data-state={open ? "open" : "closed"}
      data-ui-component="disclosure"
      data-variant="default"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <span>{summary}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

function ProviderMark(
  { provider, name }: Readonly<{ provider: string; name: string }>,
) {
  const element = useRef<HTMLSpanElement>(null);
  const [darkTheme, setDarkTheme] = useState(false);
  useLayoutEffect(() => {
    const root = element.current;
    if (!root) return;
    const update = () =>
      setDarkTheme(root.closest('[data-theme="dark"]') !== null);
    const observer = new MutationObserver(update);
    for (
      let ancestor: Element | null = root;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      observer.observe(ancestor, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    update();
    return () => observer.disconnect();
  }, []);
  const files = Object.hasOwn(PROVIDER_MARKS, provider)
    ? PROVIDER_MARKS[provider]
    : undefined;
  const clearSpace = files?.clearSpace === true;
  const art = cn(
    "object-contain",
    clearSpace ? "absolute inset-1/2 size-10 -translate-1/2" : "size-5",
  );
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 flex-none items-center justify-center",
        clearSpace && "pointer-events-none relative overflow-visible",
      )}
      data-provider={provider}
      data-clear-space={clearSpace ? "true" : undefined}
      data-state={files === undefined ? "tile" : "mark"}
      data-ui-component="providerMark"
      data-variant="row"
      ref={element}
    >
      {files === undefined
        ? (
          <span className="inline-flex size-full items-center justify-center rounded-sm border border-border bg-muted text-xs font-medium text-foreground">
            {name.trim().charAt(0)}
          </span>
        )
        : files.crop === undefined
        ? (
          <img
            alt=""
            className={art}
            src={darkTheme ? files.dark : files.light}
          />
        )
        : (
          <svg
            aria-hidden="true"
            className={art}
            viewBox={files.crop.viewBox}
          >
            <image
              height={files.crop.height}
              href={darkTheme ? files.dark : files.light}
              width={files.crop.width}
            />
          </svg>
        )}
    </span>
  );
}

/** How many models a provider shows before "Show all". */
const FIRST_ROWS = 8;

const BADGE_TONE = {
  success:
    "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200",
  neutral: "border-border bg-muted text-foreground",
} as const;

/**
 * The chooser under a waiting card (#70, slice 2, UX revision 3): providers on
 * the left (Suggested first), that provider's models in a table on the right,
 * a search across every provider, the routes that cannot be used as counts,
 * and an end bar that names the choice before it is made. On a phone it is a
 * full-height sheet in two steps: providers, then a provider's models.
 *
 * Nothing is chosen when it opens; Continue waits for a choice, and the parent
 * sends it once against this exact offer.
 */
export function Chooser(
  { offer, stepName, phone, working, problem, onKeep, onContinue, t, money }: {
    readonly offer: Offer;
    readonly stepName: string;
    /** True on a phone: a sheet in two steps instead of the in-page chooser. */
    readonly phone: boolean;
    readonly working: boolean;
    /** The sentence for a refused choice, or null. */
    readonly problem: string | null;
    readonly onKeep: () => void;
    readonly onContinue: (target: Target) => void;
    readonly t: Translator;
    readonly money: (value: number) => string;
  },
) {
  const entries = providerEntries(offer, t("tasks.waiting.chooser.suggested"));
  const [provider, setProvider] = useState(entries[0]?.key ?? "");
  const [chosen, setChosen] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [phoneStep, setPhoneStep] = useState<"providers" | "models">(
    "providers",
  );
  const searchId = useId();
  const focusSearch = () => document.getElementById(searchId)?.focus();
  const providersRef = useRef<HTMLDivElement>(null);

  const picked = offer.targets.find((one) => one.routeId === chosen) ?? null;
  const searching = search.trim() !== "";
  const found = searchTargets(offer.targets, search);
  const listed = searching ? found.matches : targetsOf(offer, provider);
  const rows = showAll ? listed : listed.slice(0, FIRST_ROWS);
  const entry = entries.find((one) => one.key === provider) ?? null;
  const label = t("tasks.waiting.chooser.label", {
    step: stepName,
  });
  const group = `route-waiting-choice-${offer.runStepId}`;

  // While the in-page chooser is open, Escape closes it and "/" puts the
  // cursor in search from anywhere on the page (the sheet has its own Escape
  // and contains focus, so its keys stay on it).
  useEffect(() => {
    if (phone) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      const editing = target instanceof HTMLElement &&
        (target.isContentEditable || target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLInputElement && target.type !== "radio" &&
            target.type !== "checkbox"));
      if (event.key === "Escape" && !working) {
        event.preventDefault();
        onKeep();
      } else if (event.key === "/" && !editing) {
        event.preventDefault();
        focusSearch();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const pickProvider = (key: string) => {
    setProvider(key);
    setShowAll(false);
    if (phone) setPhoneStep("models");
  };

  // In the sheet "/" puts the cursor in search; everywhere Up and Down move in
  // the provider list.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const inField = event.target instanceof HTMLInputElement &&
      event.target.type !== "radio";
    if (event.key === "/" && !inField && phone) {
      event.preventDefault();
      focusSearch();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [
      ...providersRef.current?.querySelectorAll<HTMLButtonElement>(
        "button",
      ) ?? [],
    ];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next = buttons[at + (event.key === "ArrowDown" ? 1 : -1)];
    next?.focus();
  };

  const searchMessage = searching && found.matches.length > 0
    ? t("tasks.waiting.chooser.searchResults", {
      count: found.matches.length,
      text: search.trim(),
      providers: found.providers,
    })
    : null;
  const searchField = (
    <FormField htmlFor={searchId} label={t("tasks.waiting.chooser.search")}>
      <div className="flex flex-col gap-1">
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-foreground/70"
          />
          <Input
            id={searchId}
            type="search"
            data-testid="route-waiting-search"
            aria-describedby={searchMessage === null
              ? undefined
              : `${searchId}-message`}
            className="pr-9 pl-8 pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden"
            disabled={working}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setShowAll(false);
            }}
            value={search}
          />
          {search === "" || working ? null : (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t("core.actions.clearSearch")}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 pointer-coarse:size-9"
              onClick={() => {
                setSearch("");
                setShowAll(false);
                focusSearch();
              }}
            >
              <XIcon aria-hidden="true" />
            </Button>
          )}
        </div>
        <p
          id={`${searchId}-message`}
          aria-atomic="true"
          aria-live="polite"
          role="status"
          className="text-xs text-foreground/70 empty:hidden"
        >
          {searchMessage}
        </p>
      </div>
    </FormField>
  );

  const providerList = (
    <div
      ref={providersRef}
      data-testid="route-waiting-providers"
      className="min-w-0 md:w-60 md:shrink-0"
    >
      <DataTable<ProviderEntry>
        caption={t("tasks.waiting.chooser.providers")}
        columns={[{
          id: "name",
          header: t("tasks.waiting.chooser.providers"),
          cell: (row) => (
            <span className="flex items-center gap-2">
              {row.key === SUGGESTED
                ? null
                : <ProviderMark name={row.name} provider={row.key} />}
              <span className="flex min-w-0 flex-col">
                <span className="text-sm text-foreground">{row.name}</span>
                <span className="text-xs text-foreground/70">
                  {t("tasks.waiting.chooser.providerCount", {
                    count: row.count,
                  })}
                </span>
              </span>
            </span>
          ),
        }]}
        getRowAttributes={(row) => ({ "data-provider": row.key })}
        getRowKey={(row) => row.key}
        headingsHidden
        onSelectRow={(row) => pickProvider(row.key)}
        rows={entries}
        selectedRowKey={phone ? null : provider}
      />
    </div>
  );

  const models: ReactNode = searching && found.matches.length === 0
    ? (
      <div
        className="flex min-w-0 flex-1 flex-col gap-2"
        data-testid="route-waiting-search-none"
      >
        <p className="text-sm text-foreground">
          {t("tasks.waiting.chooser.searchNone", { text: search.trim() })}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={() => {
              setSearch("");
              focusSearch();
            }}
          >
            {t("tasks.waiting.chooser.clearSearch")}
          </Button>
        </div>
      </div>
    )
    : (
      <RadioGroup
        aria-label={searching
          ? t("tasks.waiting.chooser.search")
          : t("tasks.waiting.chooser.models", {
            provider: entry?.name ?? "",
          })}
        className="flex min-w-0 flex-1 flex-col gap-2"
        data-testid="route-waiting-models"
        name={group}
        onValueChange={setChosen}
        value={chosen ?? ""}
      >
        <DataTable<Target>
          caption={searching
            ? t("tasks.waiting.chooser.search")
            : t("tasks.waiting.chooser.models", {
              provider: entry?.name ?? "",
            })}
          columns={[
            {
              id: "model",
              header: t("tasks.waiting.chooser.column.model"),
              cell: (row) => (
                <span className="flex min-w-0 items-center gap-2">
                  <RadioGroupItem
                    id={`${group}-${row.routeId}`}
                    className="size-4! min-h-0! min-w-0! border! border-input! bg-transparent! p-0! rounded-full! data-[state=checked]:border-primary! pointer-coarse:size-5!"
                    disabled={working || !choosable(row)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      if (!working && choosable(row)) setChosen(row.routeId);
                    }}
                    value={row.routeId}
                  />
                  <Label
                    htmlFor={`${group}-${row.routeId}`}
                    className="min-w-0 truncate font-normal"
                    title={row.modelName}
                  >
                    {row.modelName}
                  </Label>
                </span>
              ),
            },
            ...(searching
              ? [{
                id: "provider",
                header: t("tasks.waiting.chooser.column.provider"),
                className: "w-[30%]",
                cell: (row: Target) => (
                  <span className="flex min-w-0 items-center gap-2 pr-4">
                    <ProviderMark
                      name={row.providerName}
                      provider={row.provider}
                    />
                    <span className="text-sm">{row.providerName}</span>
                  </span>
                ),
              }]
              : []),
            {
              id: "payment",
              header: t("tasks.waiting.chooser.column.payment"),
              className: searching ? "w-[18%]" : "w-[30%]",
              cell: (row) => (
                <span
                  className={cn(
                    "block text-sm sm:pl-2",
                    choosable(row) ? "text-foreground" : "text-foreground/70",
                  )}
                >
                  {searching
                    ? paymentShort(t, row.billingRoute)
                    : paymentLabel(t, row.billingRoute)}
                </span>
              ),
            },
            {
              id: "state",
              header: t("tasks.waiting.chooser.column.state"),
              className: searching ? "w-[18%]" : "w-[28%]",
              cell: (row) => {
                const state = stateLabel(t, row);
                return (
                  <Badge
                    variant="outline"
                    data-tone={state.tone}
                    className={BADGE_TONE[state.tone]}
                  >
                    {state.text}
                  </Badge>
                );
              },
            },
          ]}
          getRowAttributes={(row) => ({
            "data-route-id": row.routeId,
            "data-selected": String(chosen === row.routeId),
          })}
          getRowKey={(row) => row.routeId}
          rows={rows}
        />
        {listed.length > rows.length
          ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => setShowAll(true)}
              >
                {t("tasks.waiting.chooser.showAll", { count: listed.length })}
              </Button>
            </div>
          )
          : null}
      </RadioGroup>
    );

  const summary = unavailableSummary(t, offer);
  const cannot = summary === null
    ? null
    : (
      <Disclosure summary={summary} data-testid="route-waiting-unavailable">
        <div className="flex flex-col gap-2" role="list">
          {unavailableLines(t, offer).map((line) => (
            <div className="flex flex-col" key={line.reason} role="listitem">
              <p className="text-sm text-foreground/70">{line.text}</p>
              {line.more === undefined ? null : (
                <Disclosure
                  data-testid="route-waiting-turned-off"
                  summary={line.more.label}
                >
                  <p className="text-sm text-foreground/70">
                    {line.more.names}
                  </p>
                </Disclosure>
              )}
            </div>
          ))}
        </div>
      </Disclosure>
    );

  const notice = picked === null
    ? null
    : paymentNotice(t, offer.source, picked);
  const keep = (
    <Button
      key="keep"
      variant="outline"
      className="pointer-coarse:h-11"
      disabled={working}
      onClick={onKeep}
    >
      {t("tasks.waiting.chooser.keep")}
    </Button>
  );
  const go = (
    <Button
      key="go"
      data-testid="route-waiting-continue"
      className="pointer-coarse:h-11"
      aria-busy={working || undefined}
      disabled={picked === null || working}
      onClick={() => {
        if (picked !== null) onContinue(picked);
      }}
    >
      {working && (
        <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
      )}
      {continueLabel(t, picked)}
    </Button>
  );
  const endBar = (
    <div className="flex flex-col gap-2" data-testid="route-waiting-end">
      <p
        data-testid="route-waiting-summary"
        className="text-sm text-foreground"
      >
        {picked === null
          ? t("tasks.waiting.chooser.nothingChosen")
          : choiceSummary(t, picked)}
      </p>
      {notice === null
        ? null
        : (
          <Notice tone="information" data-testid="route-waiting-payment">
            {notice}
          </Notice>
        )}
      <p className="text-xs text-foreground/70">
        {costLine(t, picked, money)}
      </p>
      {problem === null
        ? null
        : (
          <Notice tone="error" data-testid="route-waiting-problem">
            {problem}
          </Notice>
        )}
      {phone
        ? (
          <div
            className="flex flex-col gap-2"
            data-testid="route-waiting-actions"
          >
            {[go, keep]}
          </div>
        )
        : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {[keep, go]}
          </div>
        )}
    </div>
  );

  const intro = (
    <div
      className="flex flex-wrap items-center gap-2"
      data-testid="route-waiting-intro"
    >
      <ProviderMark
        name={agentName(t, offer.source.harness)}
        provider={offer.source.harness}
      />
      <p className="text-sm text-foreground">{chooserIntro(t, offer)}</p>
    </div>
  );

  if (phone) {
    return (
      <Sheet
        onOpenChange={(next) => {
          if (!next && !working) onKeep();
        }}
        open
      >
        <SheetContent
          aria-busy={working || undefined}
          aria-describedby={undefined}
          className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md"
          data-testid="route-waiting-chooser"
          data-chooser-state={working
            ? "submitting"
            : problem === null
            ? "open"
            : "error"}
          onKeyDown={onKeyDown}
          showCloseButton={false}
          side="right"
        >
          <SheetHeader className="flex-row items-center justify-between gap-2">
            <SheetTitle>{label}</SheetTitle>
            <Button
              size="icon-sm"
              variant="ghost"
              className="shrink-0 pointer-coarse:size-11"
              aria-label={t("tasks.waiting.chooser.close")}
              disabled={working}
              onClick={onKeep}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </SheetHeader>
          <div className="flex flex-col gap-3 px-4 pb-4">
            {phoneStep === "providers"
              ? (
                <>
                  {intro}
                  {searchField}
                  {searching ? models : providerList}
                  {cannot}
                </>
              )
              : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      className="pointer-coarse:h-11"
                      onClick={() => setPhoneStep("providers")}
                    >
                      {t("tasks.waiting.chooser.backToProviders")}
                    </Button>
                  </div>
                  <h3 className="text-sm font-medium">{entry?.name ?? ""}</h3>
                  {models}
                </>
              )}
            {endBar}
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <section
      aria-label={label}
      data-testid="route-waiting-chooser"
      onKeyDown={onKeyDown}
    >
      <div className="flex flex-col gap-3">
        {intro}
        {searchField}
        <div className="flex flex-col gap-4 md:flex-row md:items-start">
          {providerList}
          {models}
        </div>
        {cannot}
        {endBar}
      </div>
    </section>
  );
}
