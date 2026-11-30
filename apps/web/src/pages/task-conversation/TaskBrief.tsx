import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import * as UI from "@bakery/ui";
import type { TaskResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  formatTaskCount,
  TASK_DESCRIPTION_COUNTER_FROM,
  TASK_DESCRIPTION_LIMIT,
} from "../../app/task-limits.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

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
  const [editing, setEditing] = useState(false);
  const runStarted = task.status !== "draft" && task.currentRunId !== null;
  if (editing && (editable || runStarted)) {
    return (
      <TaskBriefForm
        {...props}
        locked={runStarted}
        onClose={() => setEditing(false)}
      />
    );
  }
  if (!editable && !task.description) return null;
  return (
    <UI.Stack gap="compact" data-ui-region="task-brief">
      <UI.Inline gap="standard">
        <UI.Text variant="caption">{t("tasks.conversation.brief")}</UI.Text>
        {!task.description && (
          <UI.Text variant="muted">
            {t("tasks.conversation.brief.none")}
          </UI.Text>
        )}
        {editable && (
          <UI.Button variant="text" onClick={() => setEditing(true)}>
            {t("tasks.conversation.brief.edit")}
          </UI.Button>
        )}
      </UI.Inline>
      {task.description && <UI.Text>{task.description}</UI.Text>}
    </UI.Stack>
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
  }: TaskBriefProps & {
    readonly locked: boolean;
    readonly onClose: () => void;
  },
) {
  const api = useBakeryApi();
  const organizationId = useProtectedScope().organizationId;
  const { translate: t, locale } = useI18n();
  const id = useId();
  const [opened] = useState(task);
  const [title, setTitle] = useState(task.title);
  const [brief, setBrief] = useState(task.description);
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
  const unsavedBrief = brief.trim() !== "" && brief !== task.description;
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
      input: { title: title.trim(), description: brief },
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
                      onMoveToMessage(brief);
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
