import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { EditorView } from "@codemirror/view";
import { CircleAlertIcon, CircleCheckIcon, XIcon } from "lucide-react";
import { CodeEditor } from "@/components/code-editor";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  ValidationReportResponse,
  WorkflowDefinitionResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { asyncKindForError } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { clip, NAME_LIMIT } from "./copy-workflow.ts";
import { problemSentence, withoutUnboundAgent } from "./editor-validation.ts";
import {
  type ImportProblem,
  type ImportRead,
  nameFromFile,
  problemsOf,
  readImport,
} from "./import-workflow.ts";
import { useCreateDraft } from "./use-create-draft.ts";

function InlineNotice(
  { children, tone }: {
    readonly children: React.ReactNode;
    readonly tone: "success" | "warning" | "error";
  },
) {
  const Icon = tone === "success" ? CircleCheckIcon : CircleAlertIcon;
  return (
    <Alert
      className={tone === "error"
        ? "border-destructive/40 text-destructive"
        : tone === "warning"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"}
      data-ui-component="inlineNotice"
      data-variant={tone}
      role={tone === "error" ? "alert" : "status"}
      variant={tone === "error" ? "destructive" : "default"}
    >
      <Icon aria-hidden="true" />
      <AlertDescription className="text-current">{children}</AlertDescription>
    </Alert>
  );
}

/** How long the text has to rest before it is checked. */
const SETTLE_MS = 500;

/** What the check of the current text found. */
type Check =
  | { readonly state: "empty" }
  | { readonly state: "checking" }
  | { readonly state: "unreadable" }
  | { readonly state: "offline" }
  | {
    readonly state: "invalid";
    readonly problems: readonly ImportProblem[];
  }
  | {
    readonly state: "valid";
    readonly read: Extract<ImportRead, { ok: true }>;
    readonly warnings: readonly ImportProblem[];
  };

/**
 * Import a workflow definition file as a new draft (design-ux, #66): the text
 * is read here, the server checks it, and only a definition the server
 * accepts can be imported. Importing creates a draft and runs nothing.
 */
export function ImportDialog(
  { onClose, onMade }: {
    readonly onClose: () => void;
    /** Called with the new workflow once it has its draft. */
    readonly onMade: (workflow: WorkflowDefinitionResponse) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const organizationId = scope.organizationId as string;
  const draft = useCreateDraft();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [check, setCheck] = useState<Check>({ state: "empty" });
  const [tried, setTried] = useState(false);
  const [fileName, setFileName] = useState("");
  const turn = useRef(0);
  const editor = useRef<EditorView | null>(null);
  const notice = useRef<HTMLDivElement | null>(null);
  const reason = useRef<HTMLDivElement | null>(null);

  const validate = useMutation({
    mutationKey: ["workflows.validate"],
    mutationFn: async (
      definition: Extract<ImportRead, { ok: true }>["definition"],
    ) => {
      const result = await api.validateWorkflow({
        organizationId,
        input: { definition },
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data satisfies ValidationReportResponse;
    },
  });

  // Check the text once it has rested; a newer text overrides an older check.
  useEffect(() => {
    if (text.trim() === "") {
      setCheck({ state: "empty" });
      return;
    }
    const mine = ++turn.current;
    setCheck({ state: "checking" });
    const timer = setTimeout(async () => {
      const read = await readImport(text);
      if (mine !== turn.current) return;
      if (!read.ok) {
        setCheck({ state: "invalid", problems: read.problems });
        return;
      }
      try {
        const report = await validate.mutateAsync(read.definition);
        if (mine !== turn.current) return;
        // The compiler's findings are errors too (they name the node or field).
        const errors = [
          ...report.errors,
          ...(report.compilerDiagnostics ?? []).filter((found) =>
            !report.errors.some((known) =>
              known.path === found.path && known.message === found.message
            )
          ),
        ];
        if (errors.length > 0) {
          setCheck({
            state: "invalid",
            problems: problemsOf(errors, read.definition),
          });
        } else {
          setCheck({
            state: "valid",
            read,
            warnings: problemsOf(
              withoutUnboundAgent(report.warnings ?? []),
              read.definition,
            ),
          });
        }
      } catch (error) {
        if (mine !== turn.current) return;
        setCheck({
          state: asyncKindForError(error) === "offline"
            ? "offline"
            : "unreadable",
        });
      }
    }, SETTLE_MS);
    return () => clearTimeout(timer);
    // `validate` is a stable mutation handle; the text is the only input.
  }, [text]);

  // The name starts from what the file says it is, until the person types one.
  useEffect(() => {
    if (check.state === "valid" && !nameTouched && check.read.name !== null) {
      setName(check.read.name);
    }
  }, [check, nameTouched]);

  // The browser's own file picker, opened by the button (the page keeps no
  // file field of its own to style or to reach by keyboard).
  const choose = () => {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept =
      ".yaml,.yml,.json,application/yaml,application/json,text/yaml";
    picker.onchange = () => {
      const file = picker.files?.[0];
      if (file === undefined) return;
      void file.text().then((content) => {
        setFileName(file.name);
        if (!nameTouched) setName(clip(nameFromFile(file.name), NAME_LIMIT));
        const view = editor.current;
        if (view === null) setText(content);
        else {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: content },
          });
        }
      });
    };
    picker.click();
  };

  const where = (problem: ImportProblem) =>
    problem.where.kind === "whole"
      ? translate("library.import.whole" as never)
      : problem.where.kind === "step"
      ? problem.where.field === null
        ? translate("library.import.step" as never, {
          number: problem.where.number,
        })
        : translate("library.import.stepField" as never, {
          number: problem.where.number,
          field: problem.where.field,
        })
      : problem.where.path;
  const way = (problem: ImportProblem) =>
    (problem.inside ?? []).map((part) =>
      part.kind === "name" ? part.name : translate(
        (part.kind === "step"
          ? "library.import.part.step"
          : "library.import.part.branch") as never,
        { number: part.number },
      )
    ).join(", ");
  const sentence = (problem: ImportProblem): string | null => {
    const nested = problem.inside !== undefined && problem.inside.length > 0;
    if (
      problem.code === "action_unknown" && problem.where.kind === "step" &&
      problem.detail !== undefined
    ) {
      return nested
        ? translate("library.import.problem.actionUnknownIn" as never, {
          number: problem.where.number,
          parts: way(problem),
          action: problem.detail,
        })
        : translate("library.import.problem.actionUnknown" as never, {
          number: problem.where.number,
          action: problem.detail,
        });
    }
    if (problem.code === "field_missing" && problem.where.kind === "step") {
      if (problem.field === undefined) {
        return translate("library.import.problem.stepFieldMissing" as never, {
          number: problem.where.number,
        });
      }
      return nested
        ? translate("library.import.problem.stepFieldMissingIn" as never, {
          number: problem.where.number,
          parts: way(problem),
          field: problem.field,
        })
        : translate("library.import.problem.stepFieldMissingNamed" as never, {
          number: problem.where.number,
          field: problem.field,
        });
    }
    if (
      problem.code === "field_invalid" && problem.where.kind === "step" &&
      problem.field !== undefined
    ) {
      return nested
        ? translate("library.import.problem.stepFieldInvalidIn" as never, {
          number: problem.where.number,
          parts: way(problem),
          field: problem.field,
        })
        : translate("library.import.problem.stepFieldInvalid" as never, {
          number: problem.where.number,
          field: problem.field,
        });
    }
    if (
      problem.code === "field_invalid" && problem.field !== undefined &&
      problem.where.kind === "path" && !problem.where.path.includes(".")
    ) {
      return translate("library.import.problem.fieldInvalid" as never, {
        field: problem.field,
      });
    }
    if (problem.code === "field_missing" && problem.where.kind === "whole") {
      return translate("library.import.problem.fieldMissing" as never);
    }
    if (
      problem.code === "field_missing" && problem.field !== undefined &&
      problem.where.kind === "path" && !problem.where.path.includes(".")
    ) {
      return translate("library.import.problem.fieldMissingNamed" as never, {
        field: problem.field,
      });
    }
    return null;
  };
  const generic = (problem: ImportProblem): string | null => {
    if (problem.where.kind === "whole") return null;
    // Every finding located in a step has the step's shape, so the same kind of
    // finding never reads two ways: "Step 3 has a field with a value Bakery
    // cannot use: id." The path shape is only for a place that is not a step.
    if (problem.where.kind === "step") {
      const number = problem.where.number;
      const field = problem.where.field ?? problem.field;
      const missing = problem.code === "field_missing";
      const inside = problem.inside !== undefined && problem.inside.length > 0;
      const parts = inside ? way(problem) : "";
      if (field === undefined || field === null) {
        return translate(
          (missing
            ? "library.import.problem.stepFieldMissing"
            : inside
            ? "library.import.problem.stepInvalidIn"
            : "library.import.problem.stepInvalid") as never,
          { number, parts },
        );
      }
      return translate(
        (missing
          ? inside
            ? "library.import.problem.stepFieldMissingIn"
            : "library.import.problem.stepFieldMissingNamed"
          : inside
          ? "library.import.problem.stepFieldInvalidIn"
          : "library.import.problem.stepFieldInvalid") as never,
        { number, parts, field },
      );
    }
    return translate(
      (problem.code === "field_missing"
        ? "library.import.problem.pathMissing"
        : "library.import.problem.pathInvalid") as never,
      { path: where(problem) },
    );
  };
  const place = (problem: ImportProblem, line: number) =>
    translate(
      (problem.column === undefined
        ? "library.import.atLine"
        : "library.import.atColumn") as never,
      { line, column: problem.column },
    );
  const detail = (problem: ImportProblem) =>
    [problem.message, problem.fix].filter((part) =>
      part !== undefined && part !== ""
    ).join(" ");
  const located = (problem: ImportProblem): string | null =>
    problem.line === undefined
      ? null
      : translate("library.import.located" as never, {
        place: place(problem, problem.line),
        detail: detail(problem),
      });
  const errorLine = (problem: ImportProblem) =>
    located(problem) ?? sentence(problem) ?? generic(problem) ??
      problem.message;
  const warningLine = (problem: ImportProblem) =>
    problem.where.kind === "step"
      ? translate("library.import.warningStep" as never, {
        number: problem.where.number,
        sentence: problemSentence(problem.code),
      })
      : problemSentence(problem.code);
  const lines = (
    problems: readonly ImportProblem[],
    label: string,
    line: (problem: ImportProblem) => string,
  ) => (
    <div className="flex flex-col gap-2" role="list" aria-label={label}>
      {problems.map((problem, index) => (
        <div key={index} role="listitem">
          <p className="text-xs">{line(problem)}</p>
        </div>
      ))}
    </div>
  );
  const readyLine = (steps: number | null, warned: boolean) => {
    const key = warned ? "library.import.checkFirst" : "library.import.valid";
    return steps === null
      ? translate(key as never)
      : translate(`${key}Steps` as never, { count: steps });
  };

  const marks = check.state === "invalid"
    ? check.problems.flatMap((problem) =>
      problem.line === undefined ? [] : [{
        where: place(problem, problem.line),
        sentence: detail(problem),
        line: problem.line,
        column: problem.column,
        tone: "danger" as const,
      }]
    )
    : [];
  const valid = check.state === "valid";
  const emptyName = name.trim() === "";
  const submit = async () => {
    setTried(true);
    if (check.state !== "valid") {
      (check.state === "empty" ? reason : notice).current?.focus();
      return;
    }
    if (emptyName) return;
    const workflow = await draft.create({
      name: name.trim(),
      description: "",
      definition: check.read.definition,
      sourceYaml: text,
    });
    if (workflow !== null) onMade(workflow);
  };
  const { failure, made } = draft;

  const nameHint = made !== null
    ? translate("library.import.locked" as never)
    : undefined;
  const nameError = tried && emptyName
    ? translate("library.import.nameEmpty" as never)
    : failure === "nameTaken" || failure === "nameRejected"
    ? translate(`library.draft.${failure}` as never)
    : undefined;
  const closeIfIdle = (next: boolean) => {
    if (!next && !draft.pending) onClose();
  };

  return (
    <Dialog open onOpenChange={closeIfIdle}>
      <DialogContent
        aria-busy={draft.pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>
            {translate("library.import.title" as never)}
          </DialogTitle>
          <Button
            aria-label={translate("core.actions.close")}
            disabled={draft.pending}
            onClick={() => closeIfIdle(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <form
          noValidate
          data-testid="import-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-4">
            <FormField
              label={translate("library.import.file" as never)}
              htmlFor="workflow-import-file"
              hint={translate("library.import.fileHint" as never)}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  id="workflow-import-choose"
                  type="button"
                  variant="outline"
                  disabled={draft.pending || made !== null}
                  onClick={choose}
                >
                  {translate("library.import.choose" as never)}
                </Button>
                {fileName === ""
                  ? null
                  : <p className="text-xs text-foreground/70">{fileName}</p>}
              </div>
            </FormField>
            <div className="flex min-w-0 flex-col gap-2">
              <Label>{translate("library.import.paste" as never)}</Label>
              <CodeEditor
                aria-label={translate("library.import.paste" as never)}
                data-testid="workflow-import-text"
                extensions={[
                  EditorView.updateListener.of((update) => {
                    if (update.docChanged) setText(update.state.doc.toString());
                  }),
                ]}
                language="yaml"
                onViewChange={(view) => {
                  editor.current = view;
                }}
                problems={marks}
                readOnly={draft.pending || made !== null}
              />
            </div>
            <div
              role="status"
              aria-live="polite"
              data-import-state={check.state}
              ref={notice}
              tabIndex={-1}
            >
              {check.state === "checking"
                ? (
                  <p className="text-sm text-foreground/70">
                    {translate("library.import.checking" as never)}
                  </p>
                )
                : check.state === "unreadable" || check.state === "offline"
                ? (
                  <InlineNotice tone="error">
                    {translate(
                      (check.state === "offline"
                        ? "library.import.offline"
                        : "library.import.unreadable") as never,
                    )}
                  </InlineNotice>
                )
                : check.state === "invalid"
                ? (
                  <InlineNotice tone="error">
                    <div className="flex flex-col gap-2">
                      <p className="text-sm">
                        {translate("library.import.invalid" as never, {
                          count: check.problems.length,
                        })}
                      </p>
                      {lines(
                        check.problems,
                        translate("library.import.problems" as never),
                        errorLine,
                      )}
                    </div>
                  </InlineNotice>
                )
                : check.state === "valid"
                ? (
                  <InlineNotice
                    tone={check.warnings.length === 0 ? "success" : "warning"}
                  >
                    <div className="flex flex-col gap-2">
                      <p className="text-sm">
                        {readyLine(check.read.steps, check.warnings.length > 0)}
                      </p>
                      {check.warnings.length === 0 ? null : lines(
                        check.warnings,
                        translate("library.import.warnings" as never),
                        warningLine,
                      )}
                    </div>
                  </InlineNotice>
                )
                : null}
            </div>
            {valid || made !== null
              ? (
                <FormField
                  label={translate("library.import.name" as never)}
                  htmlFor="workflow-import-name"
                  hint={nameHint}
                  required
                  error={nameError}
                >
                  <Input
                    aria-describedby={fieldDescription(
                      "workflow-import-name",
                      nameError,
                      nameHint,
                    )}
                    id="workflow-import-name"
                    name="name"
                    type="text"
                    autoComplete="off"
                    value={name}
                    disabled={made !== null}
                    aria-invalid={(tried && emptyName) ||
                      failure === "nameTaken" ||
                      failure === "nameRejected" || undefined}
                    onChange={(event) => {
                      setNameTouched(true);
                      setName(clip(event.currentTarget.value, NAME_LIMIT));
                      if (
                        failure === "nameTaken" || failure === "nameRejected"
                      ) {
                        draft.clearFailure();
                      }
                    }}
                  />
                </FormField>
              )
              : null}
            <p className="text-sm text-foreground/70">
              {translate("library.import.note" as never)}
            </p>
            {failure === null || failure === "nameTaken" ||
                failure === "nameRejected"
              ? null
              : (
                <ArtifactNotice tone="error">
                  {translate(
                    (failure === "stepsFailed"
                      ? "library.import.stepsFailed"
                      : failure === "offline"
                      ? "library.copy.offline"
                      : failure === "forbidden"
                      ? "library.import.forbidden"
                      : "library.import.failed") as never,
                    { name: made?.name ?? name.trim() },
                  )}
                </ArtifactNotice>
              )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={draft.pending}
                onClick={onClose}
              >
                {translate("core.actions.cancel")}
              </Button>
              <Button type="submit" disabled={draft.pending}>
                {translate(
                  (made !== null
                    ? "library.copy.retry"
                    : "library.import.submit") as never,
                )}
              </Button>
            </div>
            {check.state === "empty"
              ? (
                <div ref={reason} tabIndex={-1} data-testid="import-reason">
                  <p className="text-sm text-foreground/70">
                    {translate("library.import.empty" as never)}
                  </p>
                </div>
              )
              : null}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
