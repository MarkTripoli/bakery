import { Fragment, useCallback, useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  LoaderCircleIcon,
  RotateCwIcon,
  ServerIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  chosenEntry,
  harnessGroups,
  modelDisplayName,
  modelKey,
  type PickerState,
  type TaskModel,
} from "./chat-model-choice.ts";

export type ModelPickerProps = Readonly<{
  state: PickerState;
  models: readonly TaskModel[];
  chosen: string | null;
  locked: boolean;
  disabledReason: string | null;
  onChoose: (model: string) => void;
  onRetry: () => void;
}>;

function useMainLandmark() {
  const [main, setMain] = useState<HTMLElement | null>(null);
  const findMain = useCallback((node: HTMLElement | null) => {
    if (node !== null) setMain(node.closest("main"));
  }, []);
  return [main, findMain] as const;
}

export function ModelPicker(
  { state, models, chosen, locked, disabledReason, onChoose, onRetry }:
    ModelPickerProps,
) {
  const { translate: t } = useI18n();
  const reasonId = `${useId()}-model-disabled`;
  const [menuHost, findMenuHost] = useMainLandmark();
  const entry = chosenEntry(models, chosen);
  const name = chosen === null
    ? t("tasks.conversation.model.default")
    : modelDisplayName(chosen);
  const loading = state === "loading";
  const warn = state === "error" || entry?.availability === "unavailable";
  const choose = (key: string) => {
    const next = models.find((model) => modelKey(model) === key);
    if (next !== undefined && next.availability === "available") {
      onChoose(next.model);
    }
  };
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={findMenuHost}
          type="button"
          variant="ghost"
          size="sm"
          data-ui-component="modelPicker"
          data-picker={state}
          aria-label={t("tasks.conversation.model.trigger", { model: name })}
          aria-describedby={disabledReason === null ? undefined : reasonId}
          aria-busy={loading || undefined}
          title={disabledReason ?? undefined}
          disabled={locked || disabledReason !== null || loading}
          className="max-w-full min-w-0 rounded-full px-3 text-xs text-muted-foreground pointer-coarse:h-11"
        >
          {loading
            ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
            : warn
            ? (
              <TriangleAlertIcon
                aria-hidden="true"
                className="text-amber-600 dark:text-amber-400"
              />
            )
            : null}
          <span className="truncate">
            {loading ? t("tasks.conversation.model.loading") : name}
          </span>
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      {disabledReason === null
        ? null
        : <span id={reasonId} hidden>{disabledReason}</span>}
      <DropdownMenuContent
        container={menuHost}
        align="end"
        side="top"
        data-ui-region="model-menu"
        className="w-72 max-w-(--radix-dropdown-menu-content-available-width)"
      >
        {state === "error"
          ? (
            <>
              <MenuMessage>{t("tasks.conversation.model.error")}</MenuMessage>
              <DropdownMenuItem onSelect={onRetry}>
                <RotateCwIcon aria-hidden="true" />
                {t("tasks.conversation.model.retry")}
              </DropdownMenuItem>
            </>
          )
          : state === "empty"
          ? (
            <>
              <MenuMessage>{t("tasks.conversation.model.empty")}</MenuMessage>
              <DropdownMenuItem asChild>
                <Link to="/machines">
                  <ServerIcon aria-hidden="true" />
                  {t("tasks.conversation.model.emptyAction")}
                </Link>
              </DropdownMenuItem>
            </>
          )
          : (
            <ModelChoices
              models={models}
              value={entry === undefined ? "" : modelKey(entry)}
              onValue={choose}
            />
          )}
        {state === "ready"
          ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="font-normal leading-relaxed">
                {chosen === null
                  ? (
                    <span className="block">
                      {t("tasks.conversation.model.defaultNote")}
                    </span>
                  )
                  : null}
                <span className="block">
                  {t("tasks.conversation.model.kept")}
                </span>
              </DropdownMenuLabel>
            </>
          )
          : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuMessage({ children }: Readonly<{ children: string }>) {
  return (
    <DropdownMenuLabel className="text-sm font-normal text-foreground">
      {children}
    </DropdownMenuLabel>
  );
}

function ModelChoices(
  { models, value, onValue }: Readonly<{
    models: readonly TaskModel[];
    value: string;
    onValue: (key: string) => void;
  }>,
) {
  const { translate: t } = useI18n();
  return (
    <DropdownMenuRadioGroup value={value} onValueChange={onValue}>
      {harnessGroups(models).map((group, index) => (
        <Fragment key={group.harness}>
          {index > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuGroup
            aria-label={t(`tasks.conversation.model.harness.${group.harness}`)}
            data-harness={group.harness}
          >
            <DropdownMenuLabel aria-hidden="true">
              {t(`tasks.conversation.model.harness.${group.harness}`)}
            </DropdownMenuLabel>
            {group.models.map((model) => (
              <ModelChoice key={modelKey(model)} model={model} />
            ))}
          </DropdownMenuGroup>
        </Fragment>
      ))}
    </DropdownMenuRadioGroup>
  );
}

function ModelChoice({ model }: Readonly<{ model: TaskModel }>) {
  const { translate: t } = useI18n();
  const unavailable = model.availability === "unavailable";
  return (
    <DropdownMenuRadioItem
      value={modelKey(model)}
      disabled={unavailable}
      data-availability={model.availability}
      data-model={model.model}
      className={cn(
        "items-start",
        unavailable && "data-disabled:opacity-100",
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn("truncate", unavailable && "text-muted-foreground")}
          >
            {modelDisplayName(model.model)}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {model.provider}
          </span>
        </span>
        {model.reason === null ? null : (
          <span
            data-slot="model-reason"
            className="text-xs leading-snug text-muted-foreground"
          >
            {t(`tasks.conversation.model.reason.${model.reason}`)}
          </span>
        )}
      </span>
    </DropdownMenuRadioItem>
  );
}
