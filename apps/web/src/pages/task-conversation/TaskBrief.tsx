import {
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { TaskReferenceItem, TaskResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { taskReferencesQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  formatTaskCount,
  TASK_DESCRIPTION_COUNTER_FROM,
  TASK_DESCRIPTION_LIMIT,
} from "../../app/task-limits.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  briefChips,
  briefText,
  hasMarkers,
  sourceBrief,
  storedText,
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
  const [editing, setEditing] = useState(false);
  const tagged = hasMarkers(task.description);
  const read = useQuery({
    ...taskReferencesQueryOptions(api, scope, task.id),
    enabled: tagged && Boolean(scope.organizationId),
  });
  const references = tagged ? read.data?.items : [];
  const waiting = references === undefined;
  const runStarted = task.status !== "draft" && task.currentRunId !== null;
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
  if (!editable && !task.description) return null;
  return (
    <UI.Stack gap="compact" data-ui-region="task-brief">
      <UI.VisuallyHidden>{t("tasks.conversation.brief")}</UI.VisuallyHidden>
      {(!task.description || editable) && (
        <UI.Inline gap="standard">
          {!task.description && (
            <UI.Text variant="muted">
              {t("tasks.conversation.brief.none")}
            </UI.Text>
          )}
          {editable && (
            <UI.Button
              disabled={waiting}
              variant="text"
              onClick={() => setEditing(true)}
            >
              {t("tasks.conversation.brief.edit")}
            </UI.Button>
          )}
        </UI.Inline>
      )}
      {editable && read.isError && (
        <UI.InlineNotice
          action={
            <UI.Button onClick={() => void read.refetch()} variant="text">
              {t("core.actions.retry")}
            </UI.Button>
          }
          tone="warning"
        >
          {t("tasks.conversation.brief.referencesFailed")}
        </UI.InlineNotice>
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
          <UI.Text>
            {tagged
              ? briefText(
                task.description,
                [],
                read.isError
                  ? t("tasks.conversation.brief.referenceMissing")
                  : "",
              )
              : task.description}
          </UI.Text>
        ))}
    </UI.Stack>
  );
}

function useBriefPrompt(
  items: readonly TaskReferenceItem[],
  readAt: number,
  onChange: (text: string, shown: readonly UI.PromptChip[]) => void,
): UI.TaskComposerPrompt {
  const { translate: t, locale } = useI18n();
  return useMemo(() => ({
    chips: briefChips(items, readAt, locale, t),
    menu: () => null,
    triggers: [],
    fixed: true,
    card: {
      gets: t("tasks.conversation.brief.cardGot"),
      open: t("tasks.composer.prompt.cardOpen"),
      keep: "",
      remove: "",
    },
    onChange,
  }), [items, readAt, locale, t, onChange]);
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
  const prompt = useBriefPrompt(items, readAt, noChange);
  return (
    <UI.PromptEditor
      id={id}
      label={t("tasks.conversation.brief")}
      onSubmit={noSubmit}
      placeholder=""
      prompt={prompt}
      readOnly
      surface="text"
      value={briefText(description, items, "")}
    />
  );
}

function noChange(): undefined {
  return undefined;
}

function noSubmit(): undefined {
  return undefined;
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
  const [opened] = useState(task);
  const tagged = references.length > 0;
  const [readAt] = useState(() => Date.now());
  const [shown, setShown] = useState<readonly UI.PromptChip[] | null>(null);
  const [title, setTitle] = useState(task.title);
  const [brief, setBrief] = useState(
    tagged ? briefText(task.description, references, "") : task.description,
  );
  const onBriefChange = useMemo(() =>
  (
    text: string,
    chips: readonly UI.PromptChip[],
  ) => {
    setShown(chips);
    setBrief(text);
  }, []);
  const prompt = useBriefPrompt(references, readAt, onBriefChange);
  const stored = tagged ? storedText(brief, shown ?? prompt.chips) : brief;
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<"changed" | "failed" | null>(null);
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
      await onSaved();
      onClose();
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

  return (
    <form
      ref={form}
      data-ui-region="task-brief"
      noValidate
      onSubmit={(event) => void save(event)}
    >
      <UI.Stack gap="standard">
        {locked && (
          <UI.InlineNotice
            action={
              <UI.Inline gap="compact">
                {unsavedBrief && (
                  <UI.Button
                    disabled={!canMoveToMessage}
                    onClick={() => {
                      onClose();
                      onMoveToMessage(
                        tagged ? sourceBrief(stored, references) : brief,
                      );
                    }}
                    variant="secondary"
                  >
                    {t("tasks.conversation.brief.move")}
                  </UI.Button>
                )}
                <UI.Button onClick={onClose} variant="text">
                  {t("tasks.conversation.brief.discard")}
                </UI.Button>
              </UI.Inline>
            }
            actionLayout="below"
            role="alert"
            tone="warning"
          >
            {t("tasks.conversation.brief.runStarted")}
          </UI.InlineNotice>
        )}
        <UI.Field
          error={titleMissing
            ? t("tasks.conversation.brief.titleRequired")
            : undefined}
          htmlFor={`${id}-title`}
          label={t("tasks.composer.title")}
          required={!locked}
        >
          <UI.TextInput
            autoComplete="off"
            id={`${id}-title`}
            invalid={titleMissing || undefined}
            name="title"
            onChange={(value) => setTitle(value.slice(0, TITLE_LIMIT))}
            readOnly={locked}
            type="text"
            value={title}
          />
        </UI.Field>
        {tagged
          ? (
            <UI.Field
              hint={locked
                ? undefined
                : t("tasks.conversation.brief.fixedHint")}
              htmlFor={`${id}-brief`}
              label={t("tasks.conversation.brief.field")}
            >
              <UI.PromptEditor
                id={`${id}-brief`}
                label={t("tasks.conversation.brief.field")}
                onSubmit={noSubmit}
                placeholder=""
                prompt={prompt}
                readOnly={locked}
                surface="field"
                value={brief}
              />
            </UI.Field>
          )
          : (
            <UI.Field
              hint={briefHint(t, locale, locked, brief.length)}
              htmlFor={`${id}-brief`}
              label={t("tasks.conversation.brief.field")}
              variant="textarea"
            >
              <textarea
                id={`${id}-brief`}
                maxLength={TASK_DESCRIPTION_LIMIT}
                onChange={(event) => setBrief(event.target.value)}
                readOnly={locked}
                rows={4}
                value={brief}
              />
            </UI.Field>
          )}
        {!locked && problem !== null && (
          <UI.InlineNotice tone={problem === "changed" ? "warning" : "error"}>
            {t(
              problem === "changed"
                ? "tasks.conversation.brief.changed"
                : "tasks.conversation.brief.failed",
            )}
          </UI.InlineNotice>
        )}
        {!locked && (
          <UI.Inline gap="compact">
            <UI.Button disabled={!online} loading={saving} type="submit">
              {t("tasks.conversation.brief.save")}
            </UI.Button>
            <UI.Button disabled={saving} onClick={onClose} variant="secondary">
              {t("core.actions.cancel")}
            </UI.Button>
          </UI.Inline>
        )}
      </UI.Stack>
    </form>
  );
}
