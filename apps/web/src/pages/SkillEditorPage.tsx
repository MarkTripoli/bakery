import { useEffect, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { EditorView } from "@codemirror/view";
import * as UI from "@bakery/ui";
import type { SkillResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  skillDraftQueryOptions,
  skillQueryOptions,
  skillUseGrantsQueryOptions,
  skillVersionsQueryOptions,
} from "../api/query.ts";
import {
  asyncKindForError,
  failureStatus,
  isForbiddenFailure,
} from "../app/async-state.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import { pickFiles } from "./library/pick-files.ts";
import {
  type SkippedGroup,
  skippedLines,
  sortPicked,
} from "./library/upload-skipped.ts";
import {
  type SkillFileMode,
  SkillWritePreview,
} from "./library/SkillWritePreview.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import {
  clearSkillToast,
  sayAboutSkill,
  SkillToast,
} from "./library/SkillActions.tsx";
import {
  AddFileDialog,
  RenameFileDialog,
} from "./library/SkillFileDialogs.tsx";
import {
  bytesToBase64,
  type DraftFailure,
  type DraftFile,
  type DraftProblem,
  groupFiles,
  isScript,
  isTextContent,
  isTextMedia,
  problemWords,
  type Said,
  sizeWords,
  SKILL_ENTRY_FILE,
  splitName,
  textToBase64,
} from "./library/skill-draft-state.ts";
import {
  fixFor,
  liveProblems,
  problemField,
  sentenceWords,
  shownProblems,
  skillStatus,
  whereWords,
} from "./library/skill-md-problems.ts";
import {
  readSkillMdFields,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_MD_RULE_CODES,
  SKILL_NAME_MAX_LENGTH,
  skillMdFrontMatterSpan,
  skillMdTemplate,
  skillMdTemplateLines,
  writeSkillMdField,
} from "@bakery/contracts/skill-md-rules";
import { fileSize } from "./library/skills-state.ts";
import { useSkillDraft } from "./library/useSkillDraft.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

type Removed = {
  readonly path: string;
  readonly mediaType: string;
  readonly isExecutable: boolean;
  readonly contentBase64: string;
};

function FailureLine(
  { failure, revision = 0 }: {
    readonly failure: DraftFailure;
    readonly revision?: number;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.InlineNotice tone="error" role="alert">
      {translate(
        `library.skills.editor.failure.${failure}` as never,
        { number: revision } as never,
      )}
    </UI.InlineNotice>
  );
}

function PinnedWorkflows(
  { skill, next }: {
    readonly skill: SkillResponse;
    readonly next: number;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const grants = useInfiniteQuery(
    skillUseGrantsQueryOptions(api, scope, skill.id),
  );
  const used = (grants.data?.pages[0]?.items.length ?? 0) > 0;
  return used
    ? (
      <UI.Text>
        {translate("library.skills.editor.publish.pinned", {
          number: next,
        })}
      </UI.Text>
    )
    : null;
}

function SkillEditor({ skill }: { readonly skill: SkillResponse }) {
  const { translate, locale, timeZone } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const viewport = useShellViewport();
  const phone = viewport === "phone";
  const [modes, setModes] = useState<
    Readonly<Record<string, SkillFileMode>>
  >({});
  const state = useSkillDraft(skill, !phone);
  const { draft } = state;
  const versions = useInfiniteQuery(
    skillVersionsQueryOptions(api, scope, skill.id, 100),
  );
  const [view, setView] = useState<"files" | "file">("files");
  const [dialog, setDialog] = useState<
    "add" | "rename" | "publish" | "discard" | null
  >(null);
  const [working, setWorking] = useState(false);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [entryNote, setEntryNote] = useState(false);
  const [license, setLicense] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<readonly SkippedGroup[]>([]);
  const [frontOpen, setFrontOpen] = useState<boolean | null>(null);
  const [renaming, setRenaming] = useState<DraftFile | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<
    {
      readonly fileId: string;
      readonly path: string;
      readonly line: number | null;
      readonly column: number | null;
    } | null
  >(null);
  const editorView = useRef<
    | {
      readonly view: EditorView;
      readonly fileId: string;
      readonly path: string;
    }
    | null
  >(null);
  const pendingSave = useRef<Promise<boolean> | null>(null);
  const shownLicense = useRef("");
  const savedLicense = useRef("");
  const queryClient = useQueryClient();
  useEffect(clearSkillToast, []);
  useEffect(() => {
    const held = editorView.current;
    if (
      pendingFocus === null || held?.fileId !== pendingFocus.fileId ||
      held.path !== pendingFocus.path
    ) {
      return;
    }
    const { line: wanted, column } = pendingFocus;
    requestAnimationFrame(() => {
      const view = editorView.current?.view;
      if (view === undefined) return;
      if (wanted !== null) {
        const line = view.state.doc.line(
          Math.min(Math.max(wanted, 1), view.state.doc.lines),
        );
        view.dispatch({
          selection: {
            anchor: line.from +
              Math.min(Math.max((column ?? 1) - 1, 0), line.length),
          },
          scrollIntoView: true,
        });
      }
      view.focus();
    });
    setPendingFocus(null);
  });
  useEffect(() => {
    if (!left) return;
    void (async () => {
      await Promise.all([
        queryClient.fetchQuery({
          ...skillQueryOptions(api, scope, skill.id),
          staleTime: 0,
        }),
        queryClient.fetchInfiniteQuery({
          ...skillVersionsQueryOptions(api, scope, skill.id),
          staleTime: 0,
        }),
      ]).catch(() => undefined);
      queryClient.removeQueries({
        queryKey: skillDraftQueryOptions(api, scope, skill.id).queryKey,
      });
      await navigate({
        to: "/library/skills/$skillId",
        params: { skillId: skill.id },
      });
      await queryClient.invalidateQueries({ queryKey: ["protected"] });
    })();
  }, [left]);
  const problemsStatus = useRef<HTMLParagraphElement>(null);
  const [listOpen, setListOpen] = useState(true);
  const opener = useRef<HTMLElement | null>(null);

  const nextRevision = (() => {
    const known = versions.data?.pages.flatMap((page) => page.items) ?? [];
    const highest = known.reduce(
      (most, version) => Math.max(most, version.revision),
      skill.activeRevision ?? 0,
    );
    return highest + 1;
  })();
  const open = (next: "add" | "rename" | "publish" | "discard") => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
    focusAfterPaint(() => opener.current);
  };
  const when = (at: number) =>
    new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(
      new Date(at),
    );

  if (draft === undefined) return null;
  savedLicense.current = draft.license ?? "";
  shownLicense.current = license ?? draft.license ?? "";
  const { entry, others } = groupFiles(draft);
  const stale = state.checked !== null &&
    state.checked.result.draftVersion !== draft.version;
  const entryText = state.entryText;
  const problems = shownProblems(
    entry === null || entryText === null
      ? []
      : liveProblems(entry.path, entryText, null),
    stale ? null : state.checked?.result.problems ?? null,
    entry?.path ?? "",
  );
  const status = skillStatus(problems);
  const problemFiles = new Set(
    problems.flatMap((problem) => problem.file === null ? [] : [problem.file]),
  );

  const chooseFile = (file: DraftFile) => {
    state.select(file.id);
    setView("file");
  };
  const focusEditor = (
    file: Pick<DraftFile, "id" | "path">,
    line: number | null = null,
    column: number | null = null,
  ) => {
    setModes((all) => ({ ...all, [file.id]: "write" }));
    setPendingFocus({ fileId: file.id, path: file.path, line, column });
  };
  const addEntry = (path: string) =>
    path === SKILL_ENTRY_FILE
      ? state.addFile(path, false, textToBase64(skillMdTemplate(skill.name)))
      : state.addFile(path);
  const addMissing = (path: string) =>
    void run(async () => {
      const added = await addEntry(path);
      if (added === null) return;
      if (phone) setView("file");
      focusEditor(added);
    });
  const openProblem = (problem: DraftProblem) => {
    const field = problemField(problem);
    if (field !== null && entry !== null) {
      chooseFile(entry);
      focusAfterPaint(() => document.getElementById("skill-md-" + field));
      return;
    }
    if (problem.code === "license") {
      focusAfterPaint(() => document.getElementById("skill-license"));
      return;
    }
    const target = problem.file === null
      ? null
      : draft.files.find((item) => item.path === problem.file) ?? null;
    if (target === null) return;
    chooseFile(target);
    focusEditor(target, problem.line, problem.column);
  };
  const focusFile = (fileId: string) =>
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(
        `[data-testid="skill-editor-files"] [data-file="${fileId}"] button.ui-list-row__control`,
      )
    );
  const focusRow = (index: number) =>
    focusAfterPaint(() => {
      const rows = document.querySelectorAll<HTMLElement>(
        '[data-testid="skill-editor-files"] [data-file] button.ui-list-row__control',
      );
      return rows[Math.min(index, rows.length - 1)] ?? null;
    });

  const run = async (task: () => Promise<unknown>) => {
    setWorking(true);
    try {
      await pendingSave.current;
      await task();
    } finally {
      setWorking(false);
    }
  };

  const saveLicense = (value: string) => {
    const saving = state.changeSettings({ license: value }).then((saved) => {
      if (saved) savedLicense.current = value;
      else {
        focusAfterPaint(() => document.getElementById("skill-license"));
      }
      return saved;
    });
    pendingSave.current = saving;
    void saving.finally(() => {
      if (pendingSave.current === saving) pendingSave.current = null;
    });
    return saving;
  };
  const settingsSaved = async () => {
    await pendingSave.current;
    const shown = shownLicense.current;
    if (shown === savedLicense.current) return true;
    return await saveLicense(shown);
  };
  const act = (task: () => Promise<unknown>) =>
    run(async () => {
      if (await settingsSaved()) await task();
    });

  const showCheckResult = () => {
    setListOpen(true);
    if (phone) setView("files");
  };
  const changeEntry = (next: string) => {
    if (entry === null) return;
    const held = editorView.current;
    if (held !== null && held.fileId === entry.id) {
      held.view.dispatch({
        changes: { from: 0, to: held.view.state.doc.length, insert: next },
      });
    } else state.rewrite(entry.id, next);
  };

  const publish = () =>
    void act(async () => {
      const result = await state.check();
      if (result === null) return;
      if (!result.ok) {
        showCheckResult();
        focusAfterPaint(() => problemsStatus.current);
        return;
      }
      open("publish");
    });
  const confirmPublish = () =>
    void run(async () => {
      const made = await state.publish();
      if (made === null) {
        setDialog(null);
        return;
      }
      sayAboutSkill(
        translate("library.skills.editor.published", { number: made.revision }),
      );
      setDialog(null);
      setLeft(true);
    });
  const confirmDiscard = () =>
    void run(async () => {
      if (await state.discard()) setLeft(true);
      setDialog(null);
    });
  const upload = () =>
    pickFiles(true, (picked) =>
      void run(async () => {
        setDialog(null);
        const sorted = sortPicked(draft.files, picked.map(({ name }) => name));
        let last: DraftFile | null = null;
        for (const index of sorted.add) {
          const one = picked[index]!;
          last = await state.addFile(
            one.name,
            false,
            bytesToBase64(one.bytes),
            one.mediaType,
          ) ?? last;
        }
        setSkipped(sorted.skipped);
        if (last === null) focusAfterPaint(() => opener.current);
        else focusFile(last.id);
      }));
  const focusReplace = () =>
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>("[data-replace-file]")
    );
  const replace = (file: DraftFile) =>
    pickFiles(
      false,
      ([picked]) =>
        void run(async () => {
          const content = bytesToBase64(picked!.bytes);
          const replaced = await state.replaceFile(
            file,
            content,
            picked!.mediaType,
          );
          if (replaced === null) return;
          if (isTextContent(content)) focusEditor(replaced);
          else focusReplace();
        }),
    );
  const loadLatest = () =>
    void run(async () => {
      const fileId = await state.loadLatest();
      const file = draft.files.find((item) => item.id === fileId);
      if (file !== undefined) focusEditor(file);
    });
  const remove = (file: DraftFile) =>
    void run(async () => {
      const index = draft.files.findIndex((item) => item.id === file.id);
      if (file.path === draft.entryPath) {
        setEntryNote(true);
        return;
      }
      setEntryNote(false);
      const gone = await state.removeFile(file);
      if (gone === null) return;
      focusRow(index);
      setRemoved({
        path: gone.path,
        mediaType: gone.mediaType,
        isExecutable: gone.isExecutable,
        contentBase64: gone.contentBase64,
      });
    });

  const saveLine = state.save.kind === "saving"
    ? translate("library.skills.editor.saving")
    : state.save.kind === "saved"
    ? translate("library.skills.editor.savedAt", { time: when(state.save.at) })
    : state.save.kind === "failed"
    ? translate("library.skills.editor.notSaved")
    : null;

  const publishButton = (
    <UI.Button
      variant="primary"
      disabled={working}
      onClick={publish}
    >
      {translate("library.skills.editor.publish")}
    </UI.Button>
  );
  const draftBar = (
    <UI.DraftBar
      data-testid="skill-editor-actions"
      summary={draft.baseRevision === null
        ? translate("library.skills.editor.draftNew")
        : translate("library.skills.editor.draftBased", {
          number: draft.baseRevision,
        })}
      secondaryAction={
        <UI.Button
          variant="secondary"
          disabled={working}
          onClick={() => open("discard")}
        >
          {translate("library.skills.editor.discard")}
        </UI.Button>
      }
      primaryAction={publishButton}
    />
  );

  const fileRow = (file: DraftFile) => (
    <UI.ListRow
      badge={problemFiles.has(file.path)
        ? (
          <UI.Badge tone="danger">
            {translate("library.skills.editor.files.problemMark")}
          </UI.Badge>
        )
        : undefined}
      controlLabel={translate("library.skills.editor.files.openLabel", {
        file: file.path,
      })}
      data-selected={state.selectedId === file.id ? "true" : undefined}
      detail={fileSize(file.sizeBytes, locale)}
      onSelect={() => chooseFile(file)}
      title={splitName(file.path).head}
      titleEnd={splitName(file.path).end}
    />
  );
  const fileItem = (file: DraftFile) => {
    const actionsFor = translate("library.skills.editor.file.actions", {
      file: file.path,
    });
    return (
      <UI.Inline
        data-controls="file-row"
        data-file={file.id}
        gap="compact"
        key={file.id}
        role="listitem"
      >
        {fileRow(file)}
        <UI.Popover
          align="end"
          label={actionsFor}
          onOpenChange={(next) => setMenuFor(next ? file.id : null)}
          open={menuFor === file.id}
          trigger={translate("library.skill.actions.more")}
          triggerAppearance="toolbar"
          triggerLabel={actionsFor}
          variant="interactive"
        >
          <UI.Menu
            aria-label={actionsFor}
            items={[
              {
                id: "rename",
                label: translate("library.skills.editor.file.rename"),
              },
              {
                id: "remove",
                label: translate("library.skills.editor.file.remove"),
              },
            ]}
            onSelect={(id) => {
              setMenuFor(null);
              if (id === "remove") remove(file);
              else {
                setRenaming(file);
                open("rename");
              }
            }}
          />
        </UI.Popover>
      </UI.Inline>
    );
  };
  const fileList = (
    <UI.Stack gap="standard" data-testid="skill-editor-files">
      <UI.Heading level="subsection" rank={2}>
        {translate("library.skills.editor.files.title")}
      </UI.Heading>
      {entry === null && others.length === 0 ? null : (
        <UI.Stack gap="compact">
          {entry === null ? null : (
            <UI.Stack gap="none">
              <UI.Text variant="strong">
                {translate("library.skills.editor.files.instructions")}
              </UI.Text>
              <UI.Stack
                aria-label={translate(
                  "library.skills.editor.files.instructions",
                )}
                gap="none"
                role="list"
              >
                {fileItem(entry)}
              </UI.Stack>
            </UI.Stack>
          )}
          {others.length === 0 ? null : (
            <UI.Stack gap="none">
              <UI.Text variant="strong">
                {translate("library.skills.editor.files.others")}
              </UI.Text>
              <UI.Stack
                aria-label={translate("library.skills.editor.files.others")}
                gap="none"
                role="list"
              >
                {others.map(fileItem)}
              </UI.Stack>
            </UI.Stack>
          )}
        </UI.Stack>
      )}
      {entryNote
        ? (
          <UI.InlineNotice tone="warning">
            {translate("library.skills.editor.file.entryRemove")}
          </UI.InlineNotice>
        )
        : null}
      {skipped.length === 0 ? null : (
        <UI.InlineNotice tone="warning">
          <UI.Stack gap="compact">
            {skippedLines(skipped, translate).map((line) => (
              <UI.Text key={line}>{line}</UI.Text>
            ))}
          </UI.Stack>
        </UI.InlineNotice>
      )}
      <UI.Button
        variant="secondary"
        disabled={working}
        onClick={() => open("add")}
      >
        {translate("library.skills.editor.files.add")}
      </UI.Button>
      <UI.Text variant="caption" data-testid="skill-editor-size">
        {translate(
          sizeWords(draft, locale).key,
          sizeWords(draft, locale).values,
        )}
      </UI.Text>
    </UI.Stack>
  );
  const settings = (
    <UI.Stack gap="standard" data-testid="skill-editor-settings">
      {draft.files.length === 0 ? null : (
        <UI.Stack gap="tight">
          <UI.Combobox
            label={translate("library.skills.editor.settings.entry")}
            name="skill-entry-path"
            value={draft.entryPath}
            disabled={working}
            options={draft.files.map((file) => ({
              label: file.path,
              value: file.path,
            }))}
            onChange={(event) => {
              const value = event.target.value;
              if (value !== draft.entryPath) {
                void run(() => state.changeSettings({ entryPath: value }));
              }
            }}
          />
          <UI.Text variant="caption">
            {translate("library.skills.editor.settings.entryHelp")}
          </UI.Text>
        </UI.Stack>
      )}
      <UI.Field
        label={translate("library.skills.editor.settings.license")}
        htmlFor="skill-license"
        hint={translate("library.skills.editor.settings.licenseHelp")}
      >
        <UI.TextInput
          id="skill-license"
          name="license"
          type="text"
          autoComplete="off"
          value={license ?? draft.license ?? ""}
          onChange={(value) => {
            state.clearWriteFailure();
            setLicense(value.slice(0, 200));
          }}
          onBlur={() => {
            if (license === null || license === savedLicense.current) return;
            void saveLicense(license);
          }}
        />
      </UI.Field>
    </UI.Stack>
  );

  const saidText = (said: Said) =>
    typeof said === "string" ? said : translate(said.key, said.values);
  const problemRow = (problem: DraftProblem, index: number) => {
    const rule = entry !== null && problem.file === entry.path &&
      SKILL_MD_RULE_CODES.has(problem.code);
    const words = rule
      ? {
        where: whereWords(problem, problem.file ?? ""),
        sentence: sentenceWords(problem),
      }
      : problem.code === "reference_chain"
      ? {
        where: problemWords(problem).where,
        sentence: sentenceWords(problem),
      }
      : problemWords(problem);
    const ruleFix = rule && entryText !== null
      ? fixFor(problem, skill.name)
      : null;
    const missing = stale ||
        draft.files.some((file) => file.path === problem.missingPath)
      ? undefined
      : problem.missingPath;
    return {
      id: String(index),
      where: saidText(words.where),
      sentence: saidText(words.sentence),
      onSelect: problem.code === "license" || problem.file !== null
        ? () => openProblem(problem)
        : undefined,
      fix: ruleFix !== null
        ? {
          label: saidText(ruleFix.label),
          accessibleName: saidText(ruleFix.label),
          disabled: working,
          onPress: () => changeEntry(ruleFix.change(entryText ?? "")),
        }
        : missing === undefined || missing === null
        ? undefined
        : {
          label: translate("library.skills.editor.problems.add"),
          accessibleName: translate("library.skills.editor.problems.addNamed", {
            file: missing,
          }),
          disabled: working,
          onPress: () => addMissing(missing),
        },
    };
  };
  const problemRows = problems.map(problemRow);
  const selected = state.selected;
  const language = selected === null
    ? "text"
    : UI.codeLanguage(selected.mediaType, selected.path);
  const onEntry = entry !== null && selected?.id === entry.id &&
    entryText !== null;
  const frontSpan = onEntry ? skillMdFrontMatterSpan(entryText) : null;
  const frontNeedsLook = frontSpan !== null && (!frontSpan.readable ||
    problems.some((problem) =>
      problem.file === entry?.path && problem.line !== null &&
      problem.line <= frontSpan.endLine && problem.severity !== "todo"
    ));
  const textEditor = selected === null || state.body === null
    ? null
    : (
      <UI.CodeEditor
        language={language}
        fold={frontSpan === null ? undefined : {
          endLine: frontSpan.endLine,
          summary: frontSpan.fields.length === 0
            ? translate("library.skills.editor.frontMatter.summaryBare", {
              end: frontSpan.endLine,
            })
            : translate("library.skills.editor.frontMatter.summary", {
              end: frontSpan.endLine,
              fields: frontSpan.fields.join(", "),
            }),
          open: frontOpen ?? frontNeedsLook,
          showLabel: translate("library.skills.editor.frontMatter.show"),
          hideLabel: translate("library.skills.editor.frontMatter.hide"),
          onToggle: () => setFrontOpen(!(frontOpen ?? frontNeedsLook)),
        }}
        mutedLines={onEntry ? skillMdTemplateLines(entryText) : []}
        problems={stale
          ? []
          : problems.flatMap((problem, index) =>
            problem.file === selected.path && problem.line !== null &&
              problem.severity !== "todo"
              ? [{
                id: problemRows[index].id,
                where: problemRows[index].where,
                sentence: problemRows[index].sentence,
                fixLabel: problemRows[index].fix?.label,
                line: problem.line,
                column: problem.column,
                tone: problem.severity === "error"
                  ? "danger" as const
                  : "warning" as const,
              }]
              : []
          )}
        onProblemFix={(id) => problemRows[Number(id)]?.fix?.onPress()}
        aria-label={translate("library.skills.editor.file.label", {
          file: selected.path,
        })}
        data-testid="skill-editor-text"
        extensions={[
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              state.edit(selected.id, update.state.doc.toString());
            }
          }),
        ]}
        initialText={state.body}
        onViewChange={(view) => {
          editorView.current = view === null
            ? null
            : { view, fileId: selected.id, path: selected.path };
        }}
        key={`${selected.id}:${selected.path}:${
          state.reloads[selected.id] ?? 0
        }`}
      />
    );
  const fieldError = (field: "name" | "description") => {
    const found = problems.find((problem) =>
      problem.severity === "error" && problemField(problem) === field
    );
    return found === undefined ? undefined : saidText(sentenceWords(found));
  };
  const fields = entryText === null ? null : readSkillMdFields(entryText);
  const frontFields = entry === null || selected?.id !== entry.id ||
      entryText === null || fields === null
    ? null
    : fields.state === "unreadable"
    ? (
      <UI.Text variant="caption" data-testid="skill-editor-fields">
        {translate("library.skills.editor.fields.unreadable")}
      </UI.Text>
    )
    : (
      <UI.Stack gap="standard" data-testid="skill-editor-fields">
        <UI.Field
          label={translate("library.skills.editor.fields.name.label")}
          htmlFor="skill-md-name"
          hint={translate("library.skills.editor.fields.name.hint")}
          error={fieldError("name")}
          counter={{
            text: translate("library.skills.editor.fields.name.counter", {
              used: fields.name.length,
              limit: SKILL_NAME_MAX_LENGTH,
            }),
            over: fields.name.length > SKILL_NAME_MAX_LENGTH,
          }}
        >
          <UI.TextInput
            id="skill-md-name"
            name="skill-md-name"
            type="text"
            autoComplete="off"
            invalid={fieldError("name") !== undefined}
            value={fields.name}
            onChange={(value) =>
              changeEntry(writeSkillMdField(entryText, "name", value))}
          />
        </UI.Field>
        <UI.Field
          label={translate("library.skills.editor.fields.description.label")}
          htmlFor="skill-md-description"
          hint={translate("library.skills.editor.fields.description.hint")}
          error={fieldError("description")}
          variant="textarea"
          counter={{
            text: translate(
              "library.skills.editor.fields.description.counter",
              {
                used: fields.description.length,
                limit: SKILL_DESCRIPTION_MAX_LENGTH,
              },
            ),
            over: fields.description.length > SKILL_DESCRIPTION_MAX_LENGTH,
          }}
        >
          <textarea
            id="skill-md-description"
            rows={3}
            value={fields.description}
            onChange={(event) =>
              changeEntry(
                writeSkillMdField(
                  entryText,
                  "description",
                  event.target.value,
                ),
              )}
          />
        </UI.Field>
      </UI.Stack>
    );
  const editorPane = selected === null
    ? draft.files.length === 0
      ? (
        <UI.EmptyState
          title={translate("library.skills.editor.empty.title")}
          description={translate("library.skills.editor.empty.description")}
          action={
            <UI.Button
              variant="primary"
              disabled={working}
              onClick={() => void run(() => addEntry(SKILL_ENTRY_FILE))}
            >
              {translate("library.skills.editor.empty.action")}
            </UI.Button>
          }
          variant="firstUse"
        />
      )
      : null
    : (
      <UI.Stack gap="standard" data-testid="skill-editor-file">
        {phone
          ? (
            <UI.Button variant="quiet" onClick={() => setView("files")}>
              {translate("library.skills.editor.backToFiles")}
            </UI.Button>
          )
          : null}
        <UI.DataText>{selected.path}</UI.DataText>
        {frontFields}
        {state.text && isScript(selected.path)
          ? (
            <UI.Checkbox
              checked={selected.isExecutable}
              disabled={working}
              onChange={(event) =>
                void run(() =>
                  state.setRunnable(selected, event.currentTarget.checked)
                )}
            >
              {translate("library.skills.editor.file.runnable")}
            </UI.Checkbox>
          )
          : null}
        {!state.text
          ? (
            <UI.InlineNotice
              tone="information"
              action={
                <UI.Inline gap="compact">
                  <UI.Button
                    data-replace-file=""
                    variant="secondary"
                    disabled={working}
                    onClick={() => replace(selected)}
                  >
                    {translate("library.skills.editor.file.replace")}
                  </UI.Button>
                  <UI.Button
                    variant="secondary"
                    disabled={working}
                    onClick={() => remove(selected)}
                  >
                    {translate("library.skills.editor.file.remove")}
                  </UI.Button>
                </UI.Inline>
              }
            >
              {translate("library.skills.editor.file.notText")}
            </UI.InlineNotice>
          )
          : state.bodyFailed
          ? (
            <UI.InlineNotice
              tone="error"
              action={
                <UI.Button variant="secondary" onClick={state.retryBody}>
                  {translate("core.actions.retry")}
                </UI.Button>
              }
            >
              {translate("library.skills.editor.file.loadFailed")}
            </UI.InlineNotice>
          )
          : state.body === null
          ? (
            <LoadingArea>
              <UI.Skeleton shape="row" />
            </LoadingArea>
          )
          : language === "markdown"
          ? (
            <SkillWritePreview
              mode={modes[selected.id] ?? "write"}
              onModeChange={(mode) =>
                setModes((all) => ({ ...all, [selected.id]: mode }))}
              text={state.body}
              wide={viewport === "desktop"}
            >
              {textEditor}
            </SkillWritePreview>
          )
          : textEditor}
        {saveLine === null
          ? null
          : (
            <UI.Inline gap="compact" data-testid="skill-editor-save">
              <UI.Text variant="caption" role="status">{saveLine}</UI.Text>
              {state.save.kind === "failed"
                ? (
                  <UI.Button variant="quiet" onClick={state.retrySave}>
                    {translate("core.actions.retry")}
                  </UI.Button>
                )
                : null}
            </UI.Inline>
          )}
      </UI.Stack>
    );

  const rowsOf = (severity: DraftProblem["severity"]) =>
    problemRows.filter((_, index) => problems[index].severity === severity);
  const groups = [
    {
      id: "errors",
      title: translate("library.skills.editor.problems.group"),
      tone: "danger" as const,
      rows: rowsOf("error"),
    },
    {
      id: "warnings",
      title: translate("library.skills.editor.problems.group.warnings"),
      tone: "warning" as const,
      rows: rowsOf("warning"),
    },
    {
      id: "todo",
      title: translate("library.skills.editor.problems.group.todo"),
      tone: "neutral" as const,
      rows: rowsOf("todo"),
    },
  ].filter((group) => group.rows.length > 0);
  const statusLine = (
    <>
      {saidText(status.lead)}
      {status.next === null ? null : (
        <>
          {" "}
          <UI.Button
            variant="text"
            onClick={() => openProblem(status.next!.problem)}
          >
            {saidText(status.next.words)}
          </UI.Button>
        </>
      )}
    </>
  );
  const problemsPanel = entry === null && problems.length === 0
    ? null
    : (
      <UI.Stack gap="compact" data-testid="skill-editor-problems">
        <UI.ProblemList
          status={statusLine}
          statusRef={problemsStatus}
          tone={status.tone}
          groups={groups}
          toggle={problems.length === 0 ? undefined : {
            open: listOpen,
            showLabel: translate("library.skills.editor.problems.show", {
              total: problems.length,
            }),
            hideLabel: translate("library.skills.editor.problems.hide"),
            onOpenChange: setListOpen,
          }}
        />
      </UI.Stack>
    );

  const conflictFile = state.save.kind === "conflict"
    ? draft.files.find((file) =>
      file.id === (state.save as {
        fileId: string;
      }).fileId
    )?.path ?? ""
    : null;
  const notices = (
    <>
      {conflictFile === null ? null : (
        <UI.InlineNotice
          tone="warning"
          data-testid="skill-editor-conflict"
          action={
            <UI.Button
              variant="secondary"
              onClick={loadLatest}
            >
              {translate("library.skills.editor.conflict.load")}
            </UI.Button>
          }
        >
          {translate("library.skills.editor.conflict.text", {
            file: conflictFile,
          })}
        </UI.InlineNotice>
      )}
      {state.writeFailure === null ? null : (
        <FailureLine
          failure={state.writeFailure}
          revision={draft.baseRevision ?? skill.activeRevision ?? 0}
        />
      )}
      {state.save.kind === "failed" && state.save.failure !== "conflict"
        ? <FailureLine failure={state.save.failure} />
        : null}
    </>
  );

  const header = (
    <>
      <UI.PageHeader
        variant="list"
        flush
        title={skill.name}
        subtitle={
          <UI.Stack gap="compact">
            <UI.Text variant="muted">
              {translate(
                skill.scope === "personal"
                  ? "library.skills.editor.untilPublishPrivate"
                  : "library.skills.editor.untilPublish",
              )}
            </UI.Text>
          </UI.Stack>
        }
      />
    </>
  );

  const body = phone
    ? (
      <UI.Stack gap="spacious">
        {notices}
        {view === "file" && selected !== null ? editorPane : (
          <>
            {problemsPanel}
            {draft.files.length === 0 ? editorPane : null}
            <UI.Panel>
              {fileList}
              {settings}
            </UI.Panel>
          </>
        )}
      </UI.Stack>
    )
    : (
      <UI.Stack gap="standard">
        {notices}
        {problemsPanel}
        {editorPane === null ? null : <UI.Panel>{editorPane}</UI.Panel>}
        <UI.Panel>
          {fileList}
          {settings}
        </UI.Panel>
      </UI.Stack>
    );

  return (
    <>
      <SkillToast />
      <LeaveGuard
        count={left ? 0 : state.unsavedFiles}
        discard={state.drop}
        path={`/library/skills/${skill.id}/edit`}
        copy={{
          title: "library.skills.editor.leave.title",
          body: "library.skills.editor.leave.body",
          stay: "library.skills.editor.leave.stay",
          confirm: "library.skills.editor.leave.confirm",
        }}
      />
      {removed === null ? null : (
        <UI.Toast
          data-testid="skill-editor-removed"
          tone="information"
          onDismiss={() => setRemoved(null)}
          action={
            <UI.Button
              variant="quiet"
              onClick={() => {
                const back = removed;
                setRemoved(null);
                void run(async () => {
                  const restored = await state.restoreFile(back);
                  if (restored !== null) focusFile(restored.id);
                });
              }}
            >
              {translate("library.skills.editor.file.undo")}
            </UI.Button>
          }
        >
          {translate("library.skills.editor.file.removed", {
            file: removed.path,
          })}
        </UI.Toast>
      )}
      {header}
      {body}
      {draftBar}
      {dialog === "add"
        ? (
          <AddFileDialog
            files={draft.files}
            busy={working}
            suggestion={draft.files.length === 0 ? SKILL_ENTRY_FILE : ""}
            onClose={close}
            onUpload={upload}
            onAdd={(path, runnable) =>
              void run(async () => {
                const added = await state.addFile(path, runnable);
                if (added !== null) {
                  setDialog(null);
                  if (phone) setView("file");
                } else setDialog(null);
              })}
          />
        )
        : null}
      {dialog === "rename" && renaming !== null
        ? (
          <RenameFileDialog
            files={draft.files}
            file={renaming}
            busy={working}
            onClose={close}
            onRename={(newPath) =>
              void run(async () => {
                const renamed = await state.renameFile(renaming, newPath);
                setDialog(null);
                if (renamed === null) return;
                if (phone) setView("file");
                if (isTextMedia(renamed.mediaType)) focusEditor(renamed);
                else focusReplace();
              })}
          />
        )
        : null}
      <UI.AlertDialog
        open={dialog === "publish"}
        onOpenChange={(next) => !next && !working && close()}
        title={translate("library.skills.editor.publish.title", {
          number: nextRevision,
        })}
        cancelAction={
          <UI.Button variant="outline" onClick={close} disabled={working}>
            {translate("core.actions.cancel")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            variant="primary"
            onClick={confirmPublish}
            disabled={working}
          >
            {translate("library.skills.editor.publish.confirm")}
          </UI.Button>
        }
      >
        <UI.Stack gap="compact">
          <UI.Text>
            {translate(
              skill.activeRevision === null
                ? "library.skills.editor.publish.first"
                : skill.scope === "personal"
                ? "library.skills.editor.publish.private"
                : "library.skills.editor.publish.body",
              { number: nextRevision },
            )}
          </UI.Text>
          {dialog === "publish" && skill.scope === "personal"
            ? <PinnedWorkflows skill={skill} next={nextRevision} />
            : null}
        </UI.Stack>
      </UI.AlertDialog>
      <UI.AlertDialog
        open={dialog === "discard"}
        onOpenChange={(next) => !next && !working && close()}
        title={translate("library.skills.editor.discard.title")}
        variant="destructive"
        cancelAction={
          <UI.Button variant="outline" onClick={close} disabled={working}>
            {translate("core.actions.cancel")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            variant="destructive"
            onClick={confirmDiscard}
            disabled={working}
          >
            {translate("library.skills.editor.discard.confirm")}
          </UI.Button>
        }
      >
        {draft.baseRevision === null
          ? translate("library.skills.editor.discard.bodyNew")
          : translate("library.skills.editor.discard.body", {
            number: draft.baseRevision,
          })}
      </UI.AlertDialog>
    </>
  );
}
export function SkillEditorPage({ skillId }: { readonly skillId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const read = useQuery(skillQueryOptions(api, scope, skillId));
  const skill = read.data;
  const state = useSkillDraftGate(skillId);

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <UI.Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
        items={[
          { href: "/library?tab=skills", label: translate("library.title") },
          {
            href: `/library/skills/${skillId}`,
            label: skill === undefined
              ? translate("library.skill.back")
              : skill.name,
          },
          { label: translate("library.skills.editor.crumb") },
        ]}
      />
    </ShellSlot>
  );
  const heading = (
    <UI.PageHeader
      variant="list"
      flush
      title={translate("library.skills.editor.crumb")}
    />
  );
  const back = () =>
    void navigate(leaveDeadEnd({
      to: "/library/skills/$skillId",
      params: { skillId },
    }));
  const frame = (content: React.ReactNode) => (
    <>
      {breadcrumbs}
      <UI.SettingsContent data-testid="skill-editor-page" variant="wide">
        {content}
      </UI.SettingsContent>
    </>
  );

  if (read.isPending) {
    return frame(
      <>
        {heading}
        <LoadingArea page>
          <UI.Stack gap="standard" aria-busy="true">
            <UI.Text variant="muted" role="status">
              {translate("library.skills.editor.loading")}
            </UI.Text>
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
          </UI.Stack>
        </LoadingArea>
      </>,
    );
  }
  if (read.isError || skill === undefined) {
    const missing = failureStatus(read.error) === 404 ||
      isForbiddenFailure(read.error);
    const offline = asyncKindForError(read.error) === "offline";
    return frame(
      <>
        {heading}
        {missing
          ? (
            <UI.EmptyState
              title={translate("library.skill.notFound.title")}
              description={translate("library.skill.notFound.description")}
              action={
                <UI.Button variant="secondary" onClick={back}>
                  {translate("library.skill.notFound.back")}
                </UI.Button>
              }
              variant="filtered"
            />
          )
          : (
            <LoadFailed
              error={read.error}
              title={translate(
                offline ? "library.offlineTitle" : "library.skill.error",
              )}
              description={translate(
                offline
                  ? "library.offlineDescription"
                  : "library.error.description",
              )}
              action={
                <UI.Button
                  variant="secondary"
                  onClick={() => void read.refetch()}
                >
                  {translate("library.retry")}
                </UI.Button>
              }
            />
          )}
      </>,
    );
  }
  if (skill.scope === "global") {
    return frame(
      <>
        {heading}
        <UI.EmptyState
          title={translate("library.skills.editor.shared.title")}
          description={translate("library.skills.editor.shared.description")}
          action={
            <UI.Button variant="secondary" onClick={back}>
              {translate("library.skill.notFound.back")}
            </UI.Button>
          }
          variant="filtered"
        />
      </>,
    );
  }
  if (state.kind === "loading") {
    return frame(
      <>
        {heading}
        <LoadingArea page>
          <UI.Stack gap="standard" aria-busy="true">
            <UI.Text variant="muted" role="status">
              {translate("library.skills.editor.loading")}
            </UI.Text>
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
          </UI.Stack>
        </LoadingArea>
      </>,
    );
  }
  if (state.kind === "none") {
    return frame(
      <>
        {heading}
        <UI.EmptyState
          title={translate("library.skills.editor.noDraft.title")}
          description={translate(
            skill.scope === "personal"
              ? "library.skills.editor.noDraft.private"
              : "library.skills.editor.noDraft.description",
          )}
          action={
            <UI.Button
              variant="primary"
              loading={state.opening}
              onClick={() => void state.open()}
            >
              {translate("library.skills.editor.noDraft.action")}
            </UI.Button>
          }
          variant="firstUse"
        />
      </>,
    );
  }
  if (state.kind === "forbidden") {
    return frame(
      <>
        {heading}
        <UI.EmptyState
          title={translate("library.skills.editor.forbidden.title")}
          description={translate(
            "library.skills.editor.forbidden.description",
          )}
          action={
            <UI.Button variant="secondary" onClick={back}>
              {translate("library.skill.notFound.back")}
            </UI.Button>
          }
          variant="filtered"
        />
      </>,
    );
  }
  if (state.kind === "error") {
    return frame(
      <>
        {heading}
        <LoadFailed
          error={state.error}
          title={translate("library.skills.editor.error")}
          description={translate("library.error.description")}
          action={
            <UI.Button variant="secondary" onClick={state.retry}>
              {translate("library.retry")}
            </UI.Button>
          }
        />
      </>,
    );
  }
  return frame(<SkillEditor key={skill.id} skill={skill} />);
}

type Gate =
  | { readonly kind: "loading" }
  | { readonly kind: "ready" }
  | { readonly kind: "forbidden" }
  | {
    readonly kind: "none";
    readonly opening: boolean;
    readonly open: () => Promise<void>;
  }
  | {
    readonly kind: "error";
    readonly error: unknown;
    readonly retry: () => void;
  };

function useSkillDraftGate(skillId: string): Gate {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const options = skillDraftQueryOptions(api, scope, skillId);
  const read = useQuery(options);
  const [opening, setOpening] = useState(false);
  if (read.data !== undefined) return { kind: "ready" };
  if (read.isPending) return { kind: "loading" };
  if (isForbiddenFailure(read.error)) return { kind: "forbidden" };
  if (failureStatus(read.error) === 404) {
    return {
      kind: "none",
      opening,
      open: async () => {
        setOpening(true);
        const result = await api.openSkillDraft({
          organizationId: scope.organizationId as string,
          id: skillId,
        });
        setOpening(false);
        if (result.ok) queryClient.setQueryData(options.queryKey, result.data);
        else await read.refetch();
      },
    };
  }
  return {
    kind: "error",
    error: read.error,
    retry: () => void read.refetch(),
  };
}
