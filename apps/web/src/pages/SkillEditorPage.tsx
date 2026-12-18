import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { EditorView } from "@codemirror/view";
import { CodeEditor } from "@/components/code-editor";
import { codeLanguage } from "@/lib/code-language";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { NothingHereState } from "@/components/states";
import { AppToast } from "@/components/app-toast";
import {
  ConfirmDialog,
  DataText,
  SkillCrumbs,
  SkillNotice,
  SkillPageFrame,
  SkillPageHeader,
  SkillPanel,
} from "@/components/skills/skill-layout";
import { fieldDescription, FormField } from "@/components/form-field";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  EllipsisIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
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
import { clearSkillToast, sayAboutSkill } from "./library/SkillActions.tsx";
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
  licenceProblems,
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

type ProblemTone = "danger" | "warning" | "neutral" | "success";

const PROBLEM_ICONS = {
  danger: CircleAlertIcon,
  warning: TriangleAlertIcon,
  neutral: InfoIcon,
  success: CircleCheckIcon,
} as const;

const PROBLEM_GLYPH_NAME = {
  danger: "error",
  warning: "warning",
  neutral: "info",
  success: "check",
} as const;

const PROBLEM_TONE_CLASS = {
  danger: "text-destructive",
  warning: "text-amber-600 dark:text-amber-400",
  neutral: "text-muted-foreground",
  success: "text-emerald-600 dark:text-emerald-400",
} as const;

type SkillProblemRow = {
  readonly id: string;
  readonly where: string;
  readonly sentence: ReactNode;
  readonly onSelect?: () => void;
  readonly fix?: {
    readonly label: string;
    readonly accessibleName?: string;
    readonly disabled?: boolean;
    readonly onPress: () => void;
  };
};

function ProblemGlyph({ tone }: { readonly tone: ProblemTone }) {
  const Icon = PROBLEM_ICONS[tone];
  return (
    <Icon
      aria-hidden="true"
      className={cn("mt-0.5 size-4 shrink-0", PROBLEM_TONE_CLASS[tone])}
      data-variant={PROBLEM_GLYPH_NAME[tone]}
    />
  );
}

function SkillProblemList(
  { status, tone, groups, toggle, statusRef }: {
    readonly status: ReactNode;
    readonly tone: "danger" | "warning" | "success";
    readonly groups: readonly {
      readonly id: string;
      readonly title: string;
      readonly tone: "danger" | "warning" | "neutral";
      readonly rows: readonly SkillProblemRow[];
    }[];
    readonly toggle?: {
      readonly open: boolean;
      readonly showLabel: string;
      readonly hideLabel: string;
      readonly onOpenChange: (open: boolean) => void;
    };
    readonly statusRef: Ref<HTMLParagraphElement>;
  },
) {
  const open = toggle?.open ?? true;
  return (
    <div
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3 text-sm"
      data-slot="problem-list"
      data-state={open ? "open" : "closed"}
    >
      <div className="flex flex-wrap items-start gap-2" data-tone={tone}>
        <ProblemGlyph tone={tone} />
        <p
          className="min-w-0 flex-1 outline-none"
          ref={statusRef}
          role="status"
          tabIndex={-1}
        >
          {status}
        </p>
        {toggle !== undefined && groups.length > 0
          ? (
            <Button
              aria-expanded={open}
              className="pointer-coarse:h-11"
              onClick={() => toggle.onOpenChange(!open)}
              size="sm"
              variant="secondary"
            >
              {open ? toggle.hideLabel : toggle.showLabel}
            </Button>
          )
          : null}
      </div>
      {open
        ? groups.map((group) => (
          <div className="flex flex-col gap-1" key={group.id}>
            <h2 className="text-sm font-medium">{group.title}</h2>
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {group.rows.map((row) => {
                const words = (
                  <>
                    <span className="font-medium">{row.where}</span>{" "}
                    <span>{row.sentence}</span>
                  </>
                );
                return (
                  <li
                    className="flex items-start gap-2"
                    data-tone={group.tone}
                    key={row.id}
                  >
                    <ProblemGlyph tone={group.tone} />
                    {row.onSelect
                      ? (
                        <Button
                          className="h-auto min-w-0 flex-1 cursor-pointer justify-start rounded-sm p-0 text-left font-normal whitespace-normal hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
                          onClick={row.onSelect}
                          type="button"
                          variant="link"
                        >
                          {words}
                        </Button>
                      )
                      : <div className="min-w-0 flex-1">{words}</div>}
                    {row.fix
                      ? (
                        <Button
                          aria-label={row.fix.accessibleName}
                          className="pointer-coarse:h-11"
                          disabled={row.fix.disabled}
                          onClick={row.fix.onPress}
                          size="sm"
                          variant="secondary"
                        >
                          {row.fix.label}
                        </Button>
                      )
                      : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
        : null}
    </div>
  );
}

function FailureLine(
  { failure, revision = 0 }: {
    readonly failure: DraftFailure;
    readonly revision?: number;
  },
) {
  const { translate } = useI18n();
  return (
    <SkillNotice tone="error" role="alert">
      {translate(
        `library.skills.editor.failure.${failure}` as never,
        { number: revision } as never,
      )}
    </SkillNotice>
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
      <p className="text-sm">
        {translate("library.skills.editor.publish.pinned", {
          number: next,
        })}
      </p>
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
    [
      ...licenceProblems(shownLicense.current),
      ...(entry === null || entryText === null
        ? []
        : liveProblems(entry.path, entryText, null)),
    ],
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
        `[data-testid="skill-editor-files"] [data-file="${fileId}"] button[data-file-open]`,
      )
    );
  const actionsTrigger = (fileId: string) =>
    document.querySelector<HTMLElement>(
      `[data-testid="skill-editor-files"] [data-file="${fileId}"] [data-slot="popover-trigger"]`,
    );
  const focusRow = (index: number) =>
    focusAfterPaint(() => {
      const rows = document.querySelectorAll<HTMLElement>(
        '[data-testid="skill-editor-files"] [data-file] button[data-file-open]',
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
    <Button
      className="pointer-coarse:h-11"
      size="sm"
      disabled={working}
      onClick={publish}
    >
      {translate("library.skills.editor.publish")}
    </Button>
  );
  const draftBar = (
    <div
      data-slot="draft-bar"
      data-testid="skill-editor-actions"
      className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3 shadow-lg"
    >
      <p
        aria-live="polite"
        role="status"
        className="min-w-0 flex-[1_1_16rem] text-sm break-words"
      >
        {draft.baseRevision === null
          ? translate("library.skills.editor.draftNew")
          : translate("library.skills.editor.draftBased", {
            number: draft.baseRevision,
          })}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          className="pointer-coarse:h-11"
          variant="outline"
          size="sm"
          disabled={working}
          onClick={() => open("discard")}
        >
          {translate("library.skills.editor.discard")}
        </Button>
        {publishButton}
      </div>
    </div>
  );

  const fileRow = (file: DraftFile) => (
    <div
      className="min-w-0 flex-1"
      data-selected={state.selectedId === file.id ? "true" : undefined}
    >
      <Button
        variant="ghost"
        aria-label={translate("library.skills.editor.files.openLabel", {
          file: file.path,
        })}
        aria-pressed={state.selectedId === file.id}
        data-file-open=""
        className="h-auto w-full min-w-0 flex-col items-stretch justify-start gap-0.5 px-2 py-1.5 text-left font-normal whitespace-normal aria-pressed:bg-muted pointer-coarse:min-h-11"
        onClick={() => chooseFile(file)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="flex h-4 min-w-0 leading-4 font-medium"
            title={file.path}
          >
            <span className="truncate">{splitName(file.path).head}</span>
            <span className="shrink-0">{splitName(file.path).end}</span>
          </span>
          {problemFiles.has(file.path)
            ? (
              <Badge variant="destructive">
                {translate("library.skills.editor.files.problemMark")}
              </Badge>
            )
            : null}
        </span>
        <span className="text-xs text-muted-foreground">
          {fileSize(file.sizeBytes, locale)}
        </span>
      </Button>
    </div>
  );
  const fileItem = (file: DraftFile) => {
    const actionsFor = translate("library.skills.editor.file.actions", {
      file: file.path,
    });
    return (
      <div
        className="flex flex-wrap items-center gap-2"
        data-controls="file-row"
        data-file={file.id}
        key={file.id}
        role="listitem"
      >
        {fileRow(file)}
        <Popover
          onOpenChange={(next) => setMenuFor(next ? file.id : null)}
          open={menuFor === file.id}
        >
          <PopoverTrigger asChild>
            <Button
              aria-label={actionsFor}
              className="pointer-coarse:size-11"
              size="icon-sm"
              variant="ghost"
            >
              <EllipsisIcon aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          {menuFor === file.id
            ? (
              <PopoverContent
                align="end"
                aria-label={actionsFor}
                className="flex w-auto min-w-40 flex-col gap-0.5 p-1"
                onCloseAutoFocus={(event) => {
                  if (
                    document.activeElement !== null &&
                    document.activeElement !== document.body
                  ) event.preventDefault();
                }}
              >
                <Button
                  className="justify-start pointer-coarse:h-11"
                  onClick={() => {
                    actionsTrigger(file.id)?.focus();
                    setMenuFor(null);
                    setRenaming(file);
                    open("rename");
                  }}
                  size="sm"
                  variant="ghost"
                >
                  {translate("library.skills.editor.file.rename")}
                </Button>
                <Button
                  className="justify-start pointer-coarse:h-11"
                  onClick={() => {
                    actionsTrigger(file.id)?.focus();
                    setMenuFor(null);
                    remove(file);
                  }}
                  size="sm"
                  variant="ghost"
                >
                  {translate("library.skills.editor.file.remove")}
                </Button>
              </PopoverContent>
            )
            : null}
        </Popover>
      </div>
    );
  };
  const fileList = (
    <div
      className="flex min-w-0 flex-col gap-4"
      data-testid="skill-editor-files"
    >
      <h2 className="text-sm font-semibold">
        {translate("library.skills.editor.files.title")}
      </h2>
      {entry === null && others.length === 0
        ? null
        : (
          <div className="flex min-w-0 flex-col gap-2">
            {entry === null
              ? null
              : (
                <div className="flex min-w-0 flex-col gap-0">
                  <p className="text-sm font-medium">
                    {translate("library.skills.editor.files.instructions")}
                  </p>
                  <div
                    className="flex min-w-0 flex-col gap-0"
                    aria-label={translate(
                      "library.skills.editor.files.instructions",
                    )}
                    role="list"
                  >
                    {fileItem(entry)}
                  </div>
                </div>
              )}
            {others.length === 0
              ? null
              : (
                <div className="flex min-w-0 flex-col gap-0">
                  <p className="text-sm font-medium">
                    {translate("library.skills.editor.files.others")}
                  </p>
                  <div
                    className="flex min-w-0 flex-col gap-0"
                    aria-label={translate("library.skills.editor.files.others")}
                    role="list"
                  >
                    {others.map(fileItem)}
                  </div>
                </div>
              )}
          </div>
        )}
      {entryNote
        ? (
          <SkillNotice tone="warning">
            {translate("library.skills.editor.file.entryRemove")}
          </SkillNotice>
        )
        : null}
      {skipped.length === 0 ? null : (
        <SkillNotice tone="warning">
          <div className="flex min-w-0 flex-col gap-2">
            {skippedLines(skipped, translate).map((line) => (
              <p className="text-sm" key={line}>{line}</p>
            ))}
          </div>
        </SkillNotice>
      )}
      <Button
        className="pointer-coarse:h-11"
        variant="outline"
        size="sm"
        disabled={working}
        onClick={() => open("add")}
      >
        {translate("library.skills.editor.files.add")}
      </Button>
      <p
        className="text-xs text-muted-foreground"
        data-testid="skill-editor-size"
      >
        {translate(
          sizeWords(draft, locale).key,
          sizeWords(draft, locale).values,
        )}
      </p>
    </div>
  );
  const settings = (
    <div
      className="flex min-w-0 flex-col gap-4"
      data-testid="skill-editor-settings"
    >
      {draft.files.length === 0
        ? null
        : (
          <div className="flex min-w-0 flex-col gap-1">
            <Combobox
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
            <p className="text-xs text-muted-foreground">
              {translate("library.skills.editor.settings.entryHelp")}
            </p>
          </div>
        )}
      <FormField
        label={translate("library.skills.editor.settings.license")}
        htmlFor="skill-license"
        hint={translate("library.skills.editor.settings.licenseHelp")}
      >
        <Input
          aria-describedby="skill-license-hint"
          className="pointer-coarse:h-11"
          id="skill-license"
          name="license"
          type="text"
          autoComplete="off"
          value={license ?? draft.license ?? ""}
          onChange={(event) => {
            state.clearWriteFailure();
            setLicense(event.target.value.slice(0, 200));
          }}
          onBlur={() => {
            if (license === null || license === savedLicense.current) return;
            void saveLicense(license);
          }}
        />
      </FormField>
    </div>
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
    : codeLanguage(selected.mediaType, selected.path);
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
      <CodeEditor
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
      <p
        className="text-xs text-muted-foreground"
        data-testid="skill-editor-fields"
      >
        {translate("library.skills.editor.fields.unreadable")}
      </p>
    )
    : (
      <div
        className="flex min-w-0 flex-col gap-4"
        data-testid="skill-editor-fields"
      >
        <FormField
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
          <Input
            aria-describedby={fieldDescription(
              "skill-md-name",
              fieldError("name"),
              true,
            )}
            aria-invalid={fieldError("name") !== undefined || undefined}
            className="pointer-coarse:h-11"
            id="skill-md-name"
            name="skill-md-name"
            type="text"
            autoComplete="off"
            value={fields.name}
            onChange={(event) =>
              changeEntry(
                writeSkillMdField(entryText, "name", event.target.value),
              )}
          />
        </FormField>
        <FormField
          label={translate("library.skills.editor.fields.description.label")}
          htmlFor="skill-md-description"
          hint={translate("library.skills.editor.fields.description.hint")}
          error={fieldError("description")}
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
          <Textarea
            aria-describedby={fieldDescription(
              "skill-md-description",
              fieldError("description"),
              true,
            )}
            aria-invalid={fieldError("description") !== undefined ||
              undefined}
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
        </FormField>
      </div>
    );
  const editorPane = selected === null
    ? draft.files.length === 0
      ? (
        <NothingHereState
          title={translate("library.skills.editor.empty.title")}
          description={translate("library.skills.editor.empty.description")}
          action={{
            label: translate("library.skills.editor.empty.action"),
            onClick: () => void run(() => addEntry(SKILL_ENTRY_FILE)),
            busy: working,
          }}
        />
      )
      : null
    : (
      <div
        className="flex min-w-0 flex-col gap-4"
        data-testid="skill-editor-file"
      >
        {phone
          ? (
            <Button
              className="pointer-coarse:h-11"
              variant="ghost"
              size="sm"
              onClick={() => setView("files")}
            >
              {translate("library.skills.editor.backToFiles")}
            </Button>
          )
          : null}
        <DataText>{selected.path}</DataText>
        {frontFields}
        {state.text && isScript(selected.path)
          ? (
            <div className="flex items-center gap-2">
              <Checkbox
                id="skill-file-runnable"
                checked={selected.isExecutable}
                disabled={working}
                onCheckedChange={(checked) =>
                  void run(() => state.setRunnable(selected, checked === true))}
              />
              <Label htmlFor="skill-file-runnable">
                {translate("library.skills.editor.file.runnable")}
              </Label>
            </div>
          )
          : null}
        {!state.text
          ? (
            <SkillNotice
              tone="information"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    className="pointer-coarse:h-11"
                    variant="outline"
                    size="sm"
                    data-replace-file=""
                    disabled={working}
                    onClick={() => replace(selected)}
                  >
                    {translate("library.skills.editor.file.replace")}
                  </Button>
                  <Button
                    className="pointer-coarse:h-11"
                    variant="outline"
                    size="sm"
                    disabled={working}
                    onClick={() => remove(selected)}
                  >
                    {translate("library.skills.editor.file.remove")}
                  </Button>
                </div>
              }
            >
              {translate("library.skills.editor.file.notText")}
            </SkillNotice>
          )
          : state.bodyFailed
          ? (
            <SkillNotice
              tone="error"
              action={
                <Button
                  className="pointer-coarse:h-11"
                  variant="outline"
                  size="sm"
                  onClick={state.retryBody}
                >
                  {translate("core.actions.retry")}
                </Button>
              }
            >
              {translate("library.skills.editor.file.loadFailed")}
            </SkillNotice>
          )
          : state.body === null
          ? (
            <LoadingArea>
              <Skeleton className="h-9 w-full" />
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
        {saveLine === null ? null : (
          <div
            className="flex flex-wrap items-center gap-2"
            data-testid="skill-editor-save"
          >
            <p className="text-xs text-muted-foreground" role="status">
              {saveLine}
            </p>
            {state.save.kind === "failed"
              ? (
                <Button
                  className="pointer-coarse:h-11"
                  variant="ghost"
                  size="sm"
                  onClick={state.retrySave}
                >
                  {translate("core.actions.retry")}
                </Button>
              )
              : null}
          </div>
        )}
      </div>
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
          <Button
            className="pointer-coarse:h-11"
            variant="link"
            size="sm"
            onClick={() => openProblem(status.next!.problem)}
          >
            {saidText(status.next.words)}
          </Button>
        </>
      )}
    </>
  );
  const problemsPanel = entry === null && problems.length === 0 ? null : (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid="skill-editor-problems"
    >
      <SkillProblemList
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
    </div>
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
        <SkillNotice
          tone="warning"
          data-testid="skill-editor-conflict"
          action={
            <Button
              className="pointer-coarse:h-11"
              variant="outline"
              size="sm"
              onClick={loadLatest}
            >
              {translate("library.skills.editor.conflict.load")}
            </Button>
          }
        >
          {translate("library.skills.editor.conflict.text", {
            file: conflictFile,
          })}
        </SkillNotice>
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
      <SkillPageHeader
        title={skill.name}
        subtitle={
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              {translate(
                skill.scope === "personal"
                  ? "library.skills.editor.untilPublishPrivate"
                  : "library.skills.editor.untilPublish",
              )}
            </p>
          </div>
        }
      />
    </>
  );

  const body = phone
    ? (
      <div className="flex min-w-0 flex-col gap-6">
        {notices}
        {view === "file" && selected !== null ? editorPane : (
          <>
            {problemsPanel}
            {draft.files.length === 0 ? editorPane : null}
            {entry === null ? null : (
              <Button
                className="h-11 w-full"
                data-testid="skill-editor-open-instructions"
                onClick={() => chooseFile(entry)}
              >
                {translate("library.skills.editor.openInstructions")}
              </Button>
            )}
            <SkillPanel>
              {fileList}
              {settings}
            </SkillPanel>
          </>
        )}
      </div>
    )
    : (
      <div className="flex min-w-0 flex-col gap-4">
        {notices}
        {problemsPanel}
        {editorPane === null ? null : <SkillPanel>{editorPane}</SkillPanel>}
        <SkillPanel>
          {fileList}
          {settings}
        </SkillPanel>
      </div>
    );

  return (
    <>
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
        <AppToast
          data-testid="skill-editor-removed"
          tone="information"
          dismissLabel={translate("core.actions.dismiss")}
          message={translate("library.skills.editor.file.removed", {
            file: removed.path,
          })}
          onDismiss={() => setRemoved(null)}
          action={{
            label: translate("library.skills.editor.file.undo"),
            onClick: () => {
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
              const back = removed;
              setRemoved(null);
              void run(async () => {
                const restored = await state.restoreFile(back);
                if (restored !== null) focusFile(restored.id);
              });
            },
          }}
        />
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
      <ConfirmDialog
        open={dialog === "publish"}
        onOpenChange={(next) => !next && !working && close()}
        title={translate("library.skills.editor.publish.title", {
          number: nextRevision,
        })}
        cancelAction={
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            size="sm"
            onClick={close}
            disabled={working}
          >
            {translate("core.actions.cancel")}
          </Button>
        }
        confirmAction={
          <Button
            className="pointer-coarse:h-11"
            size="sm"
            onClick={confirmPublish}
            disabled={working}
          >
            {translate("library.skills.editor.publish.confirm")}
          </Button>
        }
      >
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm">
            {translate(
              skill.activeRevision === null
                ? "library.skills.editor.publish.first"
                : skill.scope === "personal"
                ? "library.skills.editor.publish.private"
                : "library.skills.editor.publish.body",
              { number: nextRevision },
            )}
          </p>
          {dialog === "publish" && skill.scope === "personal"
            ? <PinnedWorkflows skill={skill} next={nextRevision} />
            : null}
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === "discard"}
        onOpenChange={(next) => !next && !working && close()}
        title={translate("library.skills.editor.discard.title")}
        cancelAction={
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            size="sm"
            onClick={close}
            disabled={working}
          >
            {translate("core.actions.cancel")}
          </Button>
        }
        confirmAction={
          <Button
            className="pointer-coarse:h-11"
            variant="destructive"
            size="sm"
            onClick={confirmDiscard}
            disabled={working}
          >
            {translate("library.skills.editor.discard.confirm")}
          </Button>
        }
      >
        {draft.baseRevision === null
          ? translate("library.skills.editor.discard.bodyNew")
          : translate("library.skills.editor.discard.body", {
            number: draft.baseRevision,
          })}
      </ConfirmDialog>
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
      <SkillCrumbs
        label={translate("shell.navigation.breadcrumb")}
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
    <SkillPageHeader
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
      <SkillPageFrame wide data-testid="skill-editor-page">
        {content}
      </SkillPageFrame>
    </>
  );

  if (read.isPending) {
    return frame(
      <>
        {heading}
        <LoadingArea page>
          <div className="flex min-w-0 flex-col gap-4" aria-busy="true">
            <p className="text-sm text-muted-foreground" role="status">
              {translate("library.skills.editor.loading")}
            </p>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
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
            <NothingHereState
              title={translate("library.skill.notFound.title")}
              description={translate("library.skill.notFound.description")}
              action={{
                label: translate("library.skill.notFound.back"),
                onClick: back,
              }}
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
                <Button
                  className="pointer-coarse:h-11"
                  variant="outline"
                  size="sm"
                  onClick={() => void read.refetch()}
                >
                  {translate("library.retry")}
                </Button>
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
        <NothingHereState
          title={translate("library.skills.editor.shared.title")}
          description={translate("library.skills.editor.shared.description")}
          action={{
            label: translate("library.skill.notFound.back"),
            onClick: back,
          }}
        />
      </>,
    );
  }
  if (state.kind === "loading") {
    return frame(
      <>
        {heading}
        <LoadingArea page>
          <div className="flex min-w-0 flex-col gap-4" aria-busy="true">
            <p className="text-sm text-muted-foreground" role="status">
              {translate("library.skills.editor.loading")}
            </p>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        </LoadingArea>
      </>,
    );
  }
  if (state.kind === "none") {
    return frame(
      <>
        {heading}
        <NothingHereState
          title={translate("library.skills.editor.noDraft.title")}
          description={translate(
            skill.scope === "personal"
              ? "library.skills.editor.noDraft.private"
              : "library.skills.editor.noDraft.description",
          )}
          action={{
            label: translate("library.skills.editor.noDraft.action"),
            onClick: () => void state.open(),
            busy: state.opening,
          }}
        />
      </>,
    );
  }
  if (state.kind === "forbidden") {
    return frame(
      <>
        {heading}
        <NothingHereState
          title={translate("library.skills.editor.forbidden.title")}
          description={translate(
            "library.skills.editor.forbidden.description",
          )}
          action={{
            label: translate("library.skill.notFound.back"),
            onClick: back,
          }}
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
            <Button
              className="pointer-coarse:h-11"
              variant="outline"
              size="sm"
              onClick={state.retry}
            >
              {translate("library.retry")}
            </Button>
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
