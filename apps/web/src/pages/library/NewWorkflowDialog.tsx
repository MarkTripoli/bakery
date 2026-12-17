import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { CheckIcon } from "lucide-react";
import { IconGlyph } from "@/components/icon-glyph";
import { LogoMark } from "@/components/logo-mark";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fieldDescription, FormField } from "../../components/form-field.tsx";
import { BLANK_WORKFLOW_DEFINITION } from "@bakery/contracts/blank-workflow-template";
import type {
  WorkflowDefinitionResponse,
  WorkflowPresetResponse,
  WorkflowVersionCreate,
} from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { presetCopy } from "../task-composer-labels.ts";
import { clip, NAME_LIMIT, presetSource } from "./copy-workflow.ts";
import { presetTileGlyph } from "./library-state.ts";
import { useCreateDraft } from "./use-create-draft.ts";

const BLANK = "blank";
const LOADING_CARDS = 5;

type StartCard = {
  readonly value: string;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly icon: ReactNode;
  readonly meta: ReactNode;
};

function columnsOf(grid: HTMLElement): number {
  return Math.max(
    1,
    getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean)
      .length,
  );
}

function StartCards(
  { disabled, label, loadingCount, onConfirm, onValueChange, options, value }: {
    readonly disabled: boolean;
    readonly label: ReactNode;
    readonly loadingCount: number;
    readonly onConfirm: () => void;
    readonly onValueChange: (value: string) => void;
    readonly options: readonly StartCard[];
    readonly value: string;
  },
) {
  const id = useId();
  const grid = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex((option) => option.value === value);
  const stop = selected === -1 ? 0 : selected;

  const choose = (index: number) => {
    const option = options[index];
    if (option === undefined) return;
    onValueChange(option.value);
    cards.current[index]?.focus();
  };

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const count = options.length;
    if (event.key === "Enter") {
      event.preventDefault();
      onConfirm();
      return;
    }
    const rtl = grid.current !== null &&
      getComputedStyle(grid.current).direction === "rtl";
    const columns = grid.current === null ? 1 : columnsOf(grid.current);
    const step = (delta: number) => {
      event.preventDefault();
      choose((index + delta + count) % count);
    };
    const row = (delta: number) => {
      event.preventDefault();
      const next = index + delta;
      if (next >= 0 && next < count) choose(next);
    };
    switch (event.key) {
      case "ArrowRight":
        return step(rtl ? -1 : 1);
      case "ArrowLeft":
        return step(rtl ? 1 : -1);
      case "ArrowDown":
        return row(columns);
      case "ArrowUp":
        return row(-columns);
      case "Home":
        event.preventDefault();
        return choose(0);
      case "End":
        event.preventDefault();
        return choose(count - 1);
    }
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-col gap-2"
      data-slot="option-cards"
      data-state={disabled
        ? "disabled"
        : loadingCount > 0
        ? "loading"
        : "default"}
    >
      <span className="text-sm font-medium" id={`${id}-label`}>{label}</span>
      <div
        aria-busy={loadingCount > 0 || undefined}
        aria-labelledby={`${id}-label`}
        className="grid min-h-0 auto-rows-max grid-cols-1 content-start gap-3 overflow-y-auto p-1 min-[744px]:grid-cols-3"
        ref={grid}
        role="radiogroup"
      >
        {options.map((option, index) => {
          const checked = index === selected;
          const key = `${id}-${index}`;
          return (
            <Button
              aria-checked={checked}
              aria-describedby={[
                option.description ? `${key}-description` : null,
                `${key}-meta`,
              ].filter(Boolean).join(" ")}
              aria-labelledby={`${key}-title`}
              className={cn(
                "relative flex h-auto min-h-11 min-w-0 cursor-pointer flex-row items-stretch justify-start gap-3 rounded-lg border border-border bg-card p-4 text-start font-normal whitespace-normal text-card-foreground transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 min-[744px]:flex-col",
                checked && "border-primary bg-primary/5 hover:bg-primary/5",
              )}
              data-checked={checked ? "true" : "false"}
              disabled={disabled}
              key={option.value}
              onClick={() => choose(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              ref={(element) => {
                cards.current[index] = element;
              }}
              role="radio"
              tabIndex={index === stop ? 0 : -1}
              type="button"
            >
              <span className="flex flex-none items-start justify-between">
                <span
                  aria-hidden="true"
                  className="inline-flex size-10 flex-none items-center justify-center overflow-hidden rounded-md bg-muted text-foreground [&_img]:size-full"
                >
                  {option.icon}
                </span>
                {checked
                  ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-3 right-3 inline-flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground min-[744px]:static"
                    >
                      <CheckIcon className="size-3" />
                    </span>
                  )
                  : null}
              </span>
              <span className="flex min-w-0 flex-auto flex-col gap-1.5">
                <span
                  className="text-base font-medium wrap-anywhere text-foreground"
                  id={`${key}-title`}
                >
                  {option.title}
                </span>
                {option.description
                  ? (
                    <span
                      className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground min-[744px]:line-clamp-3"
                      id={`${key}-description`}
                    >
                      {option.description}
                    </span>
                  )
                  : null}
              </span>
              <span
                className="hidden flex-none text-xs text-muted-foreground min-[744px]:block"
                id={`${key}-meta`}
              >
                {option.meta}
              </span>
            </Button>
          );
        })}
        {Array.from({ length: loadingCount }, (_, index) => (
          <div
            aria-hidden="true"
            className="flex min-h-11 flex-col gap-3 rounded-lg border border-border bg-card p-4"
            key={`loading-${index}`}
          >
            <Skeleton className="size-10 rounded-md" />
            <div className="flex flex-col gap-3">
              <Skeleton className="h-2.5 w-3/5" />
              <Skeleton className="h-2.5 w-full" />
              <Skeleton className="h-2.5 w-4/5" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function NewWorkflowDialog(
  { onClose, onMade, onRetryPresets, presets, presetsStatus }: {
    readonly presets: readonly WorkflowPresetResponse[];
    readonly presetsStatus: "pending" | "error" | "success";
    readonly onRetryPresets: () => void;
    readonly onClose: () => void;
    readonly onMade: (workflow: WorkflowDefinitionResponse) => void;
  },
) {
  const { translate } = useI18n();
  const draft = useCreateDraft();
  const [picked, setPicked] = useState(BLANK);
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const preset = presets.find((item) => item.id === picked);
  const chosen = preset === undefined ? BLANK : picked;
  const empty = name.trim() === "";
  const { failure, made } = draft;
  const retrying = made !== null && failure !== null;
  const nameFailed = failure === "nameTaken" || failure === "nameRejected";
  const presetTitle = preset === undefined
    ? ""
    : presetCopy(translate, preset.id).title;

  const submit = async () => {
    setTried(true);
    if (empty) return;
    const source = preset === undefined
      ? {
        description: "",
        definition:
          BLANK_WORKFLOW_DEFINITION as WorkflowVersionCreate["definition"],
      }
      : presetSource(preset, {
        title: presetTitle,
        description: presetCopy(translate, preset.id).description ?? null,
      });
    const workflow = await draft.create({
      name: name.trim(),
      description: source.description,
      definition: source.definition,
    });
    if (workflow !== null) onMade(workflow);
  };

  const options = [
    {
      value: BLANK,
      title: translate("library.workflow.new.blank.title"),
      description: translate("library.workflow.new.blank.description"),
      icon: <LogoMark variant="tile" />,
      meta: translate("library.workflow.new.blank.tag"),
    },
    ...presets.map((item) => {
      const copy = presetCopy(translate, item.id);
      return {
        value: item.id,
        title: copy.title,
        description: copy.description ?? undefined,
        icon: <IconGlyph name={presetTileGlyph(item.id)} />,
        meta: translate("library.workflow.new.builtIn.tag"),
      };
    }),
  ];

  const nameHint = retrying ? translate("library.copy.locked") : undefined;
  const nameError = tried && empty
    ? translate("library.workflow.new.empty")
    : nameFailed
    ? translate(`library.draft.${failure}` as never)
    : undefined;

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && !draft.pending && onClose()}
    >
      <DialogContent
        aria-busy={draft.pending || undefined}
        className="flex max-h-[calc(100dvh-2rem)] flex-col max-sm:inset-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-none max-sm:translate-0 max-sm:rounded-none sm:max-w-225 data-open:zoom-in-100"
      >
        <DialogHeader>
          <DialogTitle>{translate("library.workflow.new.title")}</DialogTitle>
          <DialogDescription>
            {translate("library.workflow.new.meta")}
          </DialogDescription>
        </DialogHeader>
        <form
          id="new-workflow-form"
          className="-mx-1 flex min-h-0 flex-1 flex-col px-1"
          noValidate
          data-testid="new-workflow-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
            <FormField
              label={translate("library.workflow.new.name")}
              htmlFor="new-workflow-name"
              hint={nameHint}
              error={nameError}
            >
              <Input
                aria-describedby={fieldDescription(
                  "new-workflow-name",
                  nameError,
                  nameHint,
                )}
                aria-invalid={(tried && empty) || nameFailed || undefined}
                autoComplete="off"
                className="max-w-sm"
                disabled={made !== null}
                id="new-workflow-name"
                name="name"
                onChange={(event) => {
                  setName(clip(event.target.value, NAME_LIMIT));
                  if (nameFailed) draft.clearFailure();
                }}
                placeholder={translate("library.workflow.new.placeholder")}
                type="text"
                value={name}
              />
            </FormField>
            <StartCards
              disabled={draft.pending || made !== null}
              label={translate("library.workflow.new.start")}
              loadingCount={presetsStatus === "pending" ? LOADING_CARDS : 0}
              onConfirm={() => void submit()}
              onValueChange={setPicked}
              options={options}
              value={chosen}
            />
            {presetsStatus === "error"
              ? (
                <ArtifactNotice
                  tone="error"
                  action={
                    <Button variant="outline" onClick={onRetryPresets}>
                      {translate("core.actions.retry")}
                    </Button>
                  }
                >
                  {translate("library.workflow.new.templatesFailed")}
                </ArtifactNotice>
              )
              : null}
            {failure === null || nameFailed
              ? null
              : (
                <ArtifactNotice tone="error">
                  {translate(
                    (failure === "stepsFailed"
                      ? "library.copy.stepsFailed"
                      : failure === "offline"
                      ? "library.copy.offline"
                      : failure === "forbidden"
                      ? "library.copy.forbidden"
                      : "library.copy.failed") as never,
                    { name: made?.name ?? name.trim() },
                  )}
                </ArtifactNotice>
              )}
          </div>
        </form>
        <DialogFooter className="items-center">
          <p className="mr-auto text-sm text-foreground/70">
            {preset === undefined
              ? translate("library.workflow.new.note.blank")
              : translate("library.workflow.new.note.template", {
                name: presetTitle,
              })}
          </p>
          <Button
            variant="outline"
            disabled={draft.pending}
            onClick={onClose}
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            form="new-workflow-form"
            type="submit"
            variant="default"
            disabled={draft.pending}
          >
            {translate(
              retrying
                ? "library.copy.retry"
                : preset === undefined
                ? "library.workflow.new.submit.blank"
                : "library.workflow.new.submit.template",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
