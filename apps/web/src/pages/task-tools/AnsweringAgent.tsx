import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { IN_NEW_TAB, OpensInNewTab } from "./elsewhere.tsx";
import type { MessageKey, Translator } from "@bakery/i18n";
import type { AgentDefaultChoice } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  agentDefaultOptionsQueryOptions,
  agentDefaultsQueryOptions,
} from "../../api/query.ts";
import { failureStatus, isConflictFailure } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import {
  agentOptionLabel,
  agentsByName,
  chatAnswerers,
  unusableWarning,
} from "../default-agents/model.ts";

const DEFAULT_AGENTS_PATH = "/settings/organization/default-agents";

type Outcome = "idle" | "changed" | "failed";

export function AnsweringAgentForm(
  { saveLabel, onSaved, intro, labelHidden = false }: Readonly<{
    saveLabel: MessageKey;
    onSaved: () => void;
    intro?: MessageKey;
    labelHidden?: boolean;
  }>,
) {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const defaults = useQuery(agentDefaultsQueryOptions(api, scope));
  const options = useQuery(agentDefaultOptionsQueryOptions(api, scope));
  const [picked, setPicked] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>("idle");
  const [pending, setPending] = useState(false);
  const selectId = useId();
  const agents = agentsByName(
    chatAnswerers(options.data?.items ?? []),
    locale,
  );
  const firstReady = agents.find((agent) => agent.state === "ready");
  const current = defaults.data?.answering ?? defaults.data?.answerer ?? null;
  const preselected =
    agents.find((agent) =>
      agent.agentId === current?.agentId && agent.state === "ready"
    ) ?? firstReady;
  const value = picked ?? preselected?.agentId ?? "";
  const loading = defaults.data === undefined || options.data === undefined;
  const nobody = !loading && agents.every((agent) => agent.state !== "ready");
  const chosen: AgentDefaultChoice | null =
    agents.find((agent) => agent.agentId === value) ?? null;

  const save = async () => {
    const current = defaults.data;
    if (
      current === undefined || scope.organizationId === null || value === ""
    ) {
      return;
    }
    setPending(true);
    setOutcome("idle");
    const result = await api.agentDefaults.put({
      organizationId: scope.organizationId,
      input: {
        writerAgentId: current.writer?.agentId ?? null,
        reviewerAgentId: current.reviewer?.agentId ?? null,
        answeringAgentId: value,
      },
      version: current.version,
      idempotencyKey: crypto.randomUUID(),
    });
    if (result.ok) {
      queryClient.setQueryData(
        agentDefaultsQueryOptions(api, scope).queryKey,
        result.data,
      );
      setPending(false);
      onSaved();
      return;
    }
    if (
      isConflictFailure(result.error) || failureStatus(result.error) === 428
    ) {
      await defaults.refetch();
      setPicked(null);
      setOutcome("changed");
    } else {
      setOutcome("failed");
    }
    await options.refetch();
    setPending(false);
  };

  return (
    <div
      data-slot="answering-agent-form"
      data-ui-region="answering-agent-form"
      className="flex flex-col items-start gap-2 text-sm text-foreground"
    >
      {outcome === "changed"
        ? <Notice tone="warning">{t("settings.defaultAgents.changed")}</Notice>
        : null}
      {nobody ? <p>{t("tasks.chat.unconfigured.none")}</p> : (
        <>
          {intro === undefined ? null : <p>{t(intro)}</p>}
          <div className="flex w-full flex-col gap-1">
            <label
              htmlFor={selectId}
              className={labelHidden
                ? "sr-only"
                : "text-xs font-medium text-muted-foreground"}
            >
              {t("tasks.chat.answerer.label")}
            </label>
            <NativeSelect
              id={selectId}
              name="answering"
              className="w-full"
              disabled={loading || pending}
              value={value}
              onChange={(event) => {
                setPicked(event.currentTarget.value);
                setOutcome("idle");
              }}
            >
              {loading
                ? (
                  <NativeSelectOption value="">
                    {t("tasks.chat.unconfigured.loading")}
                  </NativeSelectOption>
                )
                : agents.map((agent) => (
                  <NativeSelectOption
                    key={agent.agentId}
                    value={agent.agentId}
                    disabled={agent.state !== "ready"}
                  >
                    {agentOptionLabel(agent, t)}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </div>
          {chosen !== null && chosen.state !== "ready"
            ? (
              <Notice tone="warning">
                {t(unusableWarning("answering", chosen.state), {
                  agent: chosen.name,
                })}
              </Notice>
            )
            : null}
          {outcome === "failed"
            ? (
              <Notice tone="error">
                {t("tasks.chat.unconfigured.saveError")}
              </Notice>
            )
            : null}
          <Button
            type="button"
            size="sm"
            className="pointer-coarse:h-11"
            disabled={loading || value === "" || pending}
            aria-busy={pending || undefined}
            onClick={() => void save()}
          >
            {t(saveLabel)}
          </Button>
        </>
      )}
      <RouterLink to={DEFAULT_AGENTS_PATH} variant="sentence" {...IN_NEW_TAB}>
        {t("tasks.chat.unconfigured.more")}
        <OpensInNewTab />
      </RouterLink>
    </div>
  );
}

export function AnsweringAgentChooser(
  { trigger, appearance, saveLabel = "tasks.chat.answerer.save" }: Readonly<{
    trigger: string;
    appearance: "text" | "secondary";
    saveLabel?: MessageKey;
  }>,
) {
  const { translate: t } = useI18n();
  const [open, setOpen] = useState(false);
  const phone = useShellViewport() === "phone";
  const label = t("tasks.chat.answerer.label");
  const form = (
    <AnsweringAgentForm
      labelHidden={phone}
      saveLabel={saveLabel}
      onSaved={() => setOpen(false)}
    />
  );
  const secondary = appearance === "secondary";
  if (phone) {
    return (
      <>
        <Button
          type="button"
          variant={secondary ? "outline" : "link"}
          size="sm"
          className={secondary
            ? "h-11"
            : "-my-4 h-auto px-1 py-4 text-xs underline"}
          onClick={() => setOpen(true)}
        >
          {trigger}
        </Button>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            side="bottom"
            showCloseButton={false}
            aria-describedby={undefined}
            data-ui-region="answering-agent-picker"
            className="max-h-[85dvh] gap-0 overflow-y-auto font-sans"
          >
            <SheetHeader>
              <SheetTitle>{label}</SheetTitle>
            </SheetHeader>
            <div className="px-4 pb-4">{form}</div>
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={secondary ? "outline" : "link"}
          size="sm"
          className={secondary
            ? "pointer-coarse:h-11"
            : "h-auto p-0 text-xs underline pointer-coarse:-my-4 pointer-coarse:px-1 pointer-coarse:py-4"}
        >
          {trigger}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        data-ui-region="answering-agent-picker"
        className="w-80"
      >
        {form}
      </PopoverContent>
    </Popover>
  );
}

export function AnswererHint(
  { admin }: Readonly<{ admin: boolean }>,
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const defaults = useQuery(agentDefaultsQueryOptions(api, scope));
  const answerer = defaults.data?.answerer ?? null;
  if (answerer === null) return <>{t("tasks.chat.composer.footnote")}</>;
  return (
    <>
      {!answerer.answersChat
        ? t("tasks.chat.answerer.hintUnavailable", { agent: answerer.name })
        : answerer.model
        ? hintWithModel(t, answerer.name, answerer.model)
        : t("tasks.chat.answerer.hintNoModel", { agent: answerer.name })}
      {admin
        ? (
          <>
            {" "}
            <AnsweringAgentChooser
              appearance="text"
              trigger={t("tasks.chat.answerer.change")}
            />
          </>
        )
        : null}
    </>
  );
}

const MODEL_SLOT = "\u0000";

function hintWithModel(t: Translator, agent: string, model: string) {
  const [before = "", after = ""] = t("tasks.chat.answerer.hint", {
    agent,
    model: MODEL_SLOT,
  }).split(MODEL_SLOT);
  return (
    <>
      {before}
      <span className="font-mono whitespace-nowrap">{model}</span>
      {after}
    </>
  );
}
