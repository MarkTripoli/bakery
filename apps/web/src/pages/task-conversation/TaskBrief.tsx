import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { PromptChip } from "@/lib/prompt-types";
import { LoaderCircleIcon } from "lucide-react";
import { type BriefCardLabels, BriefEditor } from "@/components/brief-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { TaskReferenceItem, TaskResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { rememberCurrentReturnTo } from "../../app/auth-return.ts";
import { SIGN_IN_PATH } from "../../app/auth-paths.ts";
import { taskReferencesQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  useSession,
  useSessionController,
} from "../../app/session-context.tsx";
import {
  formatTaskCount,
  TASK_DESCRIPTION_COUNTER_FROM,
  TASK_DESCRIPTION_LIMIT,
} from "../../app/task-limits.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "./Notice.tsx";
import {
  type BriefDraftOwner,
  dropBriefDraft,
  keepBriefDraft,
  readBriefDraft,
} from "../../app/brief-draft.ts";
import {
  briefChips,
  briefText,
  chipRowText,
  hasMarkers,
  sourceBrief,
  storedText,
  unmarkedReferences,
} from "./brief-chips.ts";

const TITLE_LIMIT = 500;

type TaskBriefProps = {
  readonly editable: boolean;
  readonly online: boolean;
  readonly canMoveToMessage: boolean;
  readonly onMoveToMessage: (text: string) => void;
  readonly onSaved: () => Promise<unknown>;
  readonly task: TaskResponse;
};

export function TaskBrief(props: TaskBriefProps) {
  const { editable, task } = props;
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const owner = useDraftOwner(task.id);
  const [editing, setEditing] = useState(
    () => owner !== null && readBriefDraft(owner) !== null,
  );
  const tagged = hasMarkers(task.description);
  const read = useQuery({
    ...taskReferencesQueryOptions(api, scope, task.id),
    enabled: Boolean(scope.organizationId),
  });
  const references = tagged ? read.data?.items : [];
  const unmarked = useMemo(
    () => unmarkedReferences(task.description, read.data?.items ?? []),
    [task.description, read.data],
  );
  const waiting = references === undefined;
  const runStarted = task.status !== "draft" && task.currentRunId !== null &&
    !editable;
  if (editing && (editable || runStarted) && references !== undefined) {
    return (
      <TaskBriefForm
        {...props}
        locked={runStarted}
        onClose={() => setEditing(false)}
        references={references}
      />
    );
  }
  if (!editable && !task.description && unmarked.length === 0) return null;
  return (
    <div
      data-slot="task-brief-read"
      data-ui-region="task-brief"
      className="flex min-w-0 flex-col gap-2 font-sans text-sm wrap-anywhere text-foreground"
    >
      <span className="sr-only">{t("tasks.conversation.brief")}</span>
      {(!task.description || editable) && (
        <div className="flex flex-wrap items-center gap-3">
          {!task.description && (
            <p className="text-muted-foreground">
              {t("tasks.conversation.brief.none")}
            </p>
          )}
          {editable && (
            <Button
              size="sm"
              variant="ghost"
              className="pointer-coarse:h-11"
              disabled={waiting}
              onClick={() => setEditing(true)}
            >
              {t("tasks.conversation.brief.edit")}
            </Button>
          )}
        </div>
      )}
      {editable && tagged && read.isError && (
        <Notice
          action={
            <Button
              size="sm"
              variant="ghost"
              className="pointer-coarse:h-11"
              onClick={() => void read.refetch()}
            >
              {t("core.actions.retry")}
            </Button>
          }
          tone="warning"
        >
          {t("tasks.conversation.brief.referencesFailed")}
        </Notice>
      )}
      {task.description && (references !== undefined && tagged
        ? (
          <BriefReferences
            description={task.description}
            items={read.data?.items ?? []}
            readAt={read.dataUpdatedAt}
          />
        )
        : (
          <p>
            {tagged
              ? briefText(
                task.description,
                [],
                read.isError
                  ? t("tasks.conversation.brief.referenceMissing")
                  : "",
              )
              : task.description}
          </p>
        ))}
      {unmarked.length > 0 && (
        <SentReferences items={unmarked} readAt={read.dataUpdatedAt} />
      )}
    </div>
  );
}

function useDraftOwner(taskId: string): BriefDraftOwner | null {
  const principalId = useSession().identity?.principalId ?? null;
  return useMemo(
    () => principalId === null ? null : { principalId, taskId },
    [principalId, taskId],
  );
}

function useBriefChips(
  items: readonly TaskReferenceItem[],
  readAt: number,
): Readonly<{ chips: readonly PromptChip[]; card: BriefCardLabels }> {
  const { translate: t, locale } = useI18n();
  return useMemo(() => ({
    chips: briefChips(items, readAt, locale, t),
    card: {
      gets: t("tasks.conversation.brief.cardGot"),
      open: t("tasks.composer.prompt.cardOpen"),
    },
  }), [items, readAt, locale, t]);
}

function BriefReferences(
  { description, items, readAt }: {
    readonly description: string;
    readonly items: readonly TaskReferenceItem[];
    readonly readAt: number;
  },
) {
  const { translate: t } = useI18n();
  const id = useId();
  const { chips, card } = useBriefChips(items, readAt);
  return (
    <BriefEditor
      card={card}
      chips={chips}
      id={id}
      label={t("tasks.conversation.brief")}
      readOnly
      surface="text"
      value={briefText(description, items, "")}
    />
  );
}

function SentReferences(
  { items, readAt }: {
    readonly items: readonly TaskReferenceItem[];
    readonly readAt: number;
  },
) {
  const { translate: t } = useI18n();
  const id = useId();
  const { chips, card } = useBriefChips(items, readAt);
  const label = t("tasks.conversation.brief.sentWith");
  return (
    <div
      data-slot="task-brief-sent"
      className="flex min-w-0 flex-col gap-1"
    >
      <span aria-hidden="true" className="text-xs text-muted-foreground">
        {label}
      </span>
      <BriefEditor
        card={card}
        chips={chips}
        id={id}
        label={label}
        readOnly
        surface="text"
        value={chipRowText(chips.length)}
      />
    </div>
  );
}

function briefHint(
  t: ReturnType<typeof useI18n>["translate"],
  locale: string,
  locked: boolean,
  length: number,
) {
  if (locked) return undefined;
  if (length >= TASK_DESCRIPTION_COUNTER_FROM) {
    return t("tasks.composer.descriptionCount", {
      count: formatTaskCount(locale, length),
      limit: formatTaskCount(locale, TASK_DESCRIPTION_LIMIT),
    });
  }
  return t("tasks.conversation.brief.hint");
}

function TaskBriefForm(
  {
    canMoveToMessage,
    locked,
    onClose,
    onMoveToMessage,
    online,
    onSaved,
    task,
    references,
  }: TaskBriefProps & {
    readonly locked: boolean;
    readonly onClose: () => void;
    readonly references: readonly TaskReferenceItem[];
  },
) {
  const api = useBakeryApi();
  const organizationId = useProtectedScope().organizationId;
  const { translate: t, locale } = useI18n();
  const id = useId();
  const navigate = useNavigate();
  const session = useSessionController();
  const [opened] = useState(task);
  const owner = useDraftOwner(task.id);
  const [draft] = useState(() =>
    locked || owner === null ? null : readBriefDraft(owner)
  );
  useEffect(() => {
    if (draft !== null && owner !== null) dropBriefDraft(owner);
  }, [draft, owner]);
  const tagged = references.length > 0;
  const [readAt] = useState(() => Date.now());
  const [shown, setShown] = useState<readonly PromptChip[] | null>(null);
  const [title, setTitle] = useState(draft?.title ?? task.title);
  const [brief, setBrief] = useState(() => {
    const description = draft?.description ?? task.description;
    return tagged ? briefText(description, references, "") : description;
  });
  const onBriefChange = useCallback((
    text: string,
    kept: readonly PromptChip[],
  ) => {
    setShown(kept);
    setBrief(text);
  }, []);
  const { chips, card } = useBriefChips(references, readAt);
  const stored = tagged ? storedText(brief, shown ?? chips) : brief;
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<
    "changed" | "failed" | "signedOut" | null
  >(null);
  const [replacing, setReplacing] = useState(false);
  const [refusals, setRefusals] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    globalThis.document.getElementById(`${id}-title`)?.focus();
    form.current?.scrollIntoView({ block: "nearest" });
  }, [id]);
  useEffect(() => {
    if (problem !== null) form.current?.scrollIntoView({ block: "end" });
  }, [problem]);
  useEffect(() => {
    if (refusals === 0) return;
    globalThis.document.getElementById(`${id}-title`)?.focus({
      preventScroll: true,
    });
    form.current?.scrollIntoView({ block: "end" });
    globalThis.document.querySelector(`label[for="${id}-title"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [id, refusals]);
  useEffect(() => {
    if (locked) form.current?.scrollIntoView({ block: "start" });
  }, [locked]);
  const unsavedBrief = brief.trim() !== "" && stored !== task.description;
  const titleMissing = submitted && title.trim() === "";
  const sameWords = task.title === opened.title &&
    task.description === opened.description;

  const discard = () => {
    if (owner !== null) dropBriefDraft(owner);
    onClose();
  };

  const signIn = async () => {
    rememberCurrentReturnTo();
    await session.refresh();
    void navigate({ to: SIGN_IN_PATH, search: { reason: "expired" } });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (locked) return;
    if (title.trim() === "") setRefusals((count) => count + 1);
    if (title.trim() === "" || saving || !online) return;
    if (organizationId === null) return;
    setSaving(true);
    setProblem(null);
    const result = await api.updateTask({
      organizationId,
      id: task.id,
      version: replacing || sameWords ? task.version : opened.version,
      idempotencyKey: crypto.randomUUID(),
      input: { title: title.trim(), description: stored },
    });
    if (result.ok) {
      if (owner !== null) dropBriefDraft(owner);
      await onSaved();
      onClose();
      return;
    }
    if (
      result.error.kind === "problem" && result.error.problem.status === 401
    ) {
      if (owner !== null) keepBriefDraft(owner, { title, description: stored });
      setProblem("signedOut");
      setSaving(false);
      return;
    }
    const stale = result.error.kind === "problem" &&
      result.error.problem.status === 412;
    if (stale) {
      await onSaved();
      setReplacing(true);
    }
    setProblem(stale ? "changed" : "failed");
    setSaving(false);
  };

  const titleErrorId = `${id}-title-error`;
  const briefHintId = `${id}-brief-hint`;
  const briefHintText = tagged
    ? locked ? undefined : t("tasks.conversation.brief.fixedHint")
    : briefHint(t, locale, locked, brief.length);
  return (
    <form
      ref={form}
      data-slot="task-brief-form"
      data-ui-region="task-brief"
      noValidate
      onSubmit={(event) => void save(event)}
      className="flex scroll-mb-2 flex-col gap-3 font-sans text-sm text-foreground"
    >
      {locked && (
        <Notice
          action={
            <div className="flex flex-wrap items-center gap-2">
              {unsavedBrief && (
                <Button
                  size="sm"
                  variant="outline"
                  className="pointer-coarse:h-11"
                  disabled={!canMoveToMessage}
                  onClick={() => {
                    onClose();
                    onMoveToMessage(
                      tagged ? sourceBrief(stored, references) : brief,
                    );
                  }}
                >
                  {t("tasks.conversation.brief.move")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="pointer-coarse:h-11"
                onClick={discard}
              >
                {t("tasks.conversation.brief.discard")}
              </Button>
            </div>
          }
          role="alert"
          tone="warning"
        >
          {t("tasks.conversation.brief.runStarted")}
        </Notice>
      )}
      <div className="flex flex-col gap-1">
        <label
          htmlFor={`${id}-title`}
          className="text-xs font-medium text-foreground"
        >
          {t("tasks.composer.title")}
          {!locked
            ? <span aria-hidden="true" className="ml-0.5">*</span>
            : null}
        </label>
        <Input
          autoComplete="off"
          id={`${id}-title`}
          name="title"
          type="text"
          aria-describedby={titleMissing ? titleErrorId : undefined}
          aria-invalid={titleMissing || undefined}
          aria-required={!locked || undefined}
          required={!locked}
          className="focus-visible:border-input pointer-coarse:h-11"
          onChange={(event) =>
            setTitle(event.target.value.slice(0, TITLE_LIMIT))}
          readOnly={locked}
          value={title}
        />
        {titleMissing
          ? (
            <p
              id={titleErrorId}
              role="alert"
              className="text-xs text-destructive"
            >
              {t("tasks.conversation.brief.titleRequired")}
            </p>
          )
          : null}
      </div>
      <div className="flex flex-col gap-1">
        <label
          htmlFor={`${id}-brief`}
          className="text-xs font-medium text-foreground"
        >
          {t("tasks.conversation.brief.field")}
        </label>
        {tagged
          ? (
            <BriefEditor
              card={card}
              chips={chips}
              describedBy={briefHintText === undefined
                ? undefined
                : briefHintId}
              id={`${id}-brief`}
              label={t("tasks.conversation.brief.field")}
              onChange={onBriefChange}
              readOnly={locked}
              surface="field"
              value={brief}
            />
          )
          : (
            <Textarea
              id={`${id}-brief`}
              aria-describedby={briefHintText === undefined
                ? undefined
                : briefHintId}
              className="max-h-80 min-h-24 overflow-y-auto"
              maxLength={TASK_DESCRIPTION_LIMIT}
              onChange={(event) => setBrief(event.target.value)}
              readOnly={locked}
              rows={4}
              value={brief}
            />
          )}
        {briefHintText === undefined
          ? null
          : (
            <p id={briefHintId} className="text-xs text-muted-foreground">
              {briefHintText}
            </p>
          )}
      </div>
      {!locked && problem === "signedOut" && (
        <Notice
          action={
            <Button
              type="button"
              size="sm"
              className="pointer-coarse:h-11"
              onClick={() => void signIn()}
            >
              {t("tasks.conversation.brief.signIn")}
            </Button>
          }
          role="alert"
          tone="error"
        >
          {t("tasks.conversation.brief.signedOut")}
        </Notice>
      )}
      {!locked && problem !== null && problem !== "signedOut" && (
        <Notice tone={problem === "changed" ? "warning" : "error"}>
          {t(
            problem === "changed"
              ? "tasks.conversation.brief.changed"
              : "tasks.conversation.brief.failed",
          )}
        </Notice>
      )}
      {!locked && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            className="pointer-coarse:h-11"
            aria-busy={saving || undefined}
            disabled={!online || saving}
          >
            {saving
              ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
              : null}
            {t("tasks.conversation.brief.save")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={saving}
            onClick={discard}
          >
            {t("core.actions.cancel")}
          </Button>
        </div>
      )}
    </form>
  );
}
