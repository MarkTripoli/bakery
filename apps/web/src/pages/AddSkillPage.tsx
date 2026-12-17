import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Combobox } from "@/components/ui/combobox";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { NothingHereState } from "@/components/states";
import {
  ChoiceOption,
  DetailItem,
  DetailList,
  SkillCrumbs,
  SkillNotice,
  SkillPageFrame,
  SkillPageHeader,
  SkillPanel,
} from "@/components/skills/skill-layout";
import { fieldDescription, FormField } from "@/components/form-field";
import { RadioGroup } from "@/components/ui/radio-group";
import type { MessageKey } from "@bakery/i18n";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  importableSkillSourcesQueryOptions,
  organizationsListQueryOptions,
} from "../api/query.ts";
import { failureStatus } from "../app/async-state.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { sayAboutSkill } from "./library/SkillActions.tsx";
import { mayAddSkills } from "./library/skills-state.ts";
import {
  cleanFolder,
  EMPTY_SOURCE_FORM,
  httpsAddress,
  folderRefused,
  importedName,
  type ImportFailure,
  importFailureKind,
  SOURCE_TEXT_LIMIT,
  shortAddress,
  type SourceForm,
  sourceProblems,
} from "./library/skill-source-state.ts";
import {
  LoadingArea,
  OfflineRead,
  waitsForConnection,
} from "../shell/offline-read.tsx";

const POLL_MS = 1500;
const FAILURE_ID = "skill-add-failure";

type Who = "organization" | "personal";
type From = "git" | "url" | "saved";

type AddKey = MessageKey extends infer Key
  ? Key extends `library.skills.add.${infer Suffix}` ? Suffix : never
  : never;

type Attempt = {
  readonly runId: string;
  readonly address: string;
  readonly folder: string;
  readonly revision: string;
  readonly archive: boolean;
  readonly alreadyAdded: boolean;
  readonly startedAt: string;
  readonly inUseBefore: ReadonlyMap<string, number | null>;
};

class AddFailed extends Error {
  constructor(
    readonly kind: ImportFailure | "saved" | "savedArchive",
    readonly sourceId: string | null,
  ) {
    super("ADD_SKILL_FAILED");
  }
}

export function AddSkillPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const organizationId = scope.organizationId as string;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const organizations = useQuery(organizationsListQueryOptions(api, scope));
  const admin = access.data?.role === "admin";
  const mayAdd = mayAddSkills(access.data?.role);
  const sources = useQuery({
    ...importableSkillSourcesQueryOptions(api, scope),
    enabled: mayAdd,
  });
  const saved = sources.data ?? [];
  const organizationName =
    organizations.data?.items.find((item) => item.id === organizationId)
      ?.name ?? "";

  const [form, setForm] = useState<SourceForm>(EMPTY_SOURCE_FORM);
  const [pickedFrom, setFrom] = useState<From>("git");
  const [newKind, setNewKind] = useState<"git" | "url">("git");
  const pickNew = (kind: "git" | "url") => {
    setNewKind(kind);
    setFrom(kind);
  };
  const [pickedWho, setWho] = useState<Who>("organization");
  const from: From = admin ? pickedFrom : "saved";
  const fromSaved = from === "saved";
  const who: Who = admin ? pickedWho : "personal";
  const [tried, setTried] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [submitted, setSubmitted] = useState({
    address: "",
    folder: "",
    revision: "",
  });
  const importKey = useRef<{ body: string; key: string } | null>(null);
  const finished = useRef<string | null>(null);
  const copy = (key: AddKey, values?: Record<string, string | number>) =>
    translate(`library.skills.add.${key}`, values);
  const change = (patch: Partial<SourceForm>) =>
    setForm((held) => ({ ...held, ...patch }));

  const chosen = saved.find((source) => source.id === form.sourceId);
  const address = fromSaved ? chosen?.locator ?? "" : form.address.trim();
  const archive = fromSaved
    ? (chosen?.sourceType ?? newKind) === "url"
    : from === "url";

  const add = useMutation({
    mutationKey: ["skills.import"],
    mutationFn: async (): Promise<Attempt> => {
      let sourceId = form.sourceId;
      let created: string | null = null;
      if (!fromSaved) {
        const made = await api.createSkillSource({
          organizationId,
          input: {
            sourceType: archive ? "url" : "git",
            url: form.address.trim(),
            name: form.name.trim(),
            license: form.licence.trim(),
          },
          idempotencyKey: crypto.randomUUID(),
        });
        if (!made.ok) {
          const status = failureStatus(made.error);
          const reason = made.error.kind === "problem"
            ? made.error.problem.reason ?? null
            : null;
          throw new AddFailed(
            status === 409
              ? archive ? "savedArchive" : "saved"
              : status === 422
              ? "origin"
              : reason === "SOURCE_HOST_NOT_FOUND"
              ? "hostNotFound"
              : "other",
            null,
          );
        }
        sourceId = made.data.id;
        created = made.data.id;
      }
      const folder = cleanFolder(form.folder);
      const revision = archive ? "" : form.revision.trim();
      const label = archive ? form.label.trim() : "";
      const input = {
        sourceId,
        ...(revision === "" ? {} : { revision }),
        ...(label === "" ? {} : { label }),
        ...(folder === "" ? {} : { path: folder }),
        scope: who,
      };
      const inUseBefore = new Map<string, number | null>();
      let cursor: string | undefined;
      do {
        const read = await api.listSkills({
          organizationId,
          cursor,
          limit: 100,
        });
        if (!read.ok) break;
        for (const skill of read.data.items) {
          inUseBefore.set(skill.id, skill.activeRevision);
        }
        cursor = read.data.nextCursor ?? undefined;
      } while (cursor !== undefined);
      const body = JSON.stringify(input);
      if (importKey.current?.body !== body) {
        importKey.current = { body, key: crypto.randomUUID() };
      }
      const run = await api.importSkill({
        organizationId,
        input,
        idempotencyKey: importKey.current.key,
      });
      if (!run.ok) {
        const status = failureStatus(run.error);
        if (status !== null && status < 500) importKey.current = null;
        const problem = run.error.kind === "problem" ? run.error.problem : null;
        const reason = problem?.reason ?? null;
        throw new AddFailed(
          status === 404 || status === 409
            ? "removed"
            : folderRefused(problem?.code ?? null, problem?.issues)
            ? "folder"
            : importFailureKind(reason, folder, revision, archive),
          created,
        );
      }
      importKey.current = null;
      return {
        runId: run.data.id,
        address,
        folder,
        revision,
        archive,
        alreadyAdded: run.data.status === "completed",
        startedAt: run.data.createdAt,
        inUseBefore,
      };
    },
    onSuccess: setAttempt,
    onError: (error) => {
      if (error instanceof AddFailed && error.sourceId !== null) {
        pickSaved(error.sourceId);
      }
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const result = useQuery({
    queryKey: protectedQueryKey(scope, "skillImports.get", {
      id: attempt?.runId ?? "",
    }),
    queryFn: async ({ signal }) => {
      const read = await api.getSkillImport({
        organizationId,
        id: attempt!.runId,
        signal,
      });
      if (!read.ok) throw read.error;
      return read.data;
    },
    enabled: attempt !== null,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === "completed" || state === "failed" ? false : POLL_MS;
    },
  });
  const outcome = attempt === null ? undefined : result.data;

  function pickSaved(sourceId: string) {
    setFrom("saved");
    change({ sourceId });
  }

  useEffect(() => {
    if (attempt === null || outcome === undefined) return;
    if (finished.current === attempt.runId) return;
    if (outcome.state === "failed") {
      finished.current = attempt.runId;
      if (!fromSaved) {
        const made = saved.find((source) =>
          source.locator === httpsAddress(attempt.address)?.href
        );
        if (made !== undefined) pickSaved(made.id);
      }
      return;
    }
    if (outcome.state !== "completed") return;
    finished.current = attempt.runId;
    const open = async () => {
      if (outcome.skillId === null) {
        void navigate({ to: "/library", search: { tab: "skills" } });
        return;
      }
      const skill = await api.getSkill({
        organizationId,
        id: outcome.skillId,
      });
      if (skill.ok) {
        const versions = await api.listSkillVersions({
          organizationId,
          skillId: outcome.skillId,
        });
        const made = versions.ok
          ? versions.data.items.find((item) => item.id === outcome.versionId)
          : undefined;
        const unchanged = made !== undefined &&
          Date.parse(made.createdAt) < Date.parse(attempt.startedAt);
        const previous = attempt.inUseBefore.get(outcome.skillId) ?? null;
        const switched = previous !== null &&
          previous !== skill.data.activeRevision;
        sayAboutSkill(
          copy(
            attempt.alreadyAdded
              ? "already"
              : !unchanged
              ? "done"
              : switched
              ? "switchedBack"
              : "unchanged",
            {
              name: skill.data.name,
              version: skill.data.activeRevision ?? 0,
              previous: previous ?? 0,
            },
          ),
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      void navigate({
        to: "/library/skills/$skillId",
        params: { skillId: outcome.skillId },
      });
    };
    void open();
  });

  const reading = add.isPending ||
    attempt !== null && outcome?.state !== "failed";
  const failedRun = outcome?.state === "failed" ? outcome.runId : null;
  useEffect(() => {
    if (failedRun === null && !add.isError) return;
    globalThis.document.getElementById(FAILURE_ID)?.focus();
  }, [failedRun, add.isError]);
  const failedKind = add.error instanceof AddFailed
    ? add.error.kind
    : add.isError
    ? "other"
    : outcome?.state === "failed"
    ? importFailureKind(
      outcome.failureCode,
      attempt?.folder ?? "",
      attempt?.revision ?? "",
      attempt?.archive ?? false,
    )
    : null;
  const problems = tried ? sourceProblems(form, fromSaved, archive) : {};
  const problem = (field: keyof SourceForm) => {
    const kind = problems[field];
    if (kind === undefined) return undefined;
    return copy(
      archive && kind === "address"
        ? "problem.archiveAddress"
        : `problem.${kind}`,
      { limit: SOURCE_TEXT_LIMIT },
    );
  };

  const submit = () => {
    if (reading) return;
    setTried(true);
    const [first] = Object.keys(sourceProblems(form, fromSaved, archive));
    if (first !== undefined) {
      globalThis.document.getElementById(`skill-add-${first}`)?.focus();
      return;
    }
    setAttempt(null);
    setSubmitted({
      address,
      folder: cleanFolder(form.folder),
      revision: form.revision.trim(),
    });
    add.mutate();
  };
  const leave = () =>
    void navigate({ to: "/library", search: { tab: "skills" } });

  const text = (
    field: "address" | "name" | "licence" | "revision" | "folder" | "label",
    required: boolean,
    hint?: string,
    label = copy(`field.${field}`),
  ) => (
    <FormField
      error={problem(field)}
      hint={hint}
      htmlFor={`skill-add-${field}`}
      label={label}
      required={required}
    >
      <Input
        aria-describedby={fieldDescription(
          `skill-add-${field}`,
          problem(field),
          hint,
        )}
        aria-invalid={problem(field) !== undefined || undefined}
        autoComplete="off"
        className="pointer-coarse:h-11"
        id={`skill-add-${field}`}
        name={field}
        onChange={(event) => change({ [field]: event.target.value })}
        readOnly={reading}
        required={required}
        type="text"
        value={form[field]}
      />
    </FormField>
  );

  const header = (
    <>
      <ShellSlot name="breadcrumbs">
        <SkillCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            { href: "/library?tab=skills", label: translate("library.title") },
            { label: copy("title") },
          ]}
        />
      </ShellSlot>
      <SkillPageHeader title={copy("title")} />
    </>
  );

  const noSource = mayAdd && !admin && sources.isSuccess && saved.length === 0;
  if (access.isPending || !mayAdd || noSource) {
    return (
      <SkillPageFrame data-testid="skill-add-page">
        {header}
        {access.isPending
          ? (
            <LoadingArea page>
              <Skeleton className="h-9 w-full" />
            </LoadingArea>
          )
          : (
            <NothingHereState
              action={{
                label: copy("back"),
                onClick: leave,
              }}
              title={copy(noSource ? "noSource" : "forbidden")}
              {...(noSource ? { description: copy("noSourceHint") } : {})}
            />
          )}
      </SkillPageFrame>
    );
  }

  const failureValues = {
    ...submitted,
    address: shortAddress(submitted.address),
    host: httpsAddress(submitted.address)?.host ?? "",
  };

  return (
    <SkillPageFrame data-testid="skill-add-page">
      {header}
      {waitsForConnection(sources) ? <OfflineRead /> : null}
      {failedKind === null ? null : (
        <div
          className="flex min-w-0 flex-col gap-4"
          id={FAILURE_ID}
          tabIndex={-1}
        >
          <SkillNotice tone="error" role="alert">
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-sm font-medium">{copy("failedTitle")}</p>
              <p className="text-sm">
                {copy(`failure.${failedKind}`, failureValues)}
              </p>
              {fromSaved && failedKind !== "removed"
                ? <p className="text-sm">{copy("sourceKept")}</p>
                : null}
            </div>
          </SkillNotice>
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-4">
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <SkillPanel>
            <div className="flex min-w-0 flex-col gap-6">
              <div className="flex min-w-0 flex-col gap-4">
                <h2 className="text-base font-semibold">{copy("from")}</h2>
                {!admin ? null : (
                  <RadioGroup
                    className="flex min-w-0 flex-col gap-2"
                    aria-label={copy("from")}
                    disabled={reading}
                    name="skill-add-from"
                    onValueChange={(next) =>
                      next === "saved"
                        ? setFrom("saved")
                        : pickNew(next === "url" ? "url" : "git")}
                    value={fromSaved ? "saved" : from}
                  >
                    <ChoiceOption
                      title={copy("newRepository")}
                      value="git"
                    />
                    <ChoiceOption
                      description={copy("webAddressHint")}
                      title={copy("webAddress")}
                      value="url"
                    />
                    {saved.length === 0 ? null : (
                      <ChoiceOption
                        description={copy("savedCount", {
                          count: saved.length,
                        })}
                        title={copy("savedSource")}
                        value="saved"
                      />
                    )}
                  </RadioGroup>
                )}
                {fromSaved
                  ? (
                    <>
                      <Combobox
                        id="skill-add-sourceId"
                        disabled={reading}
                        error={problem("sourceId")}
                        label={copy("field.source")}
                        onChange={(event) =>
                          change({ sourceId: event.target.value })}
                        options={[
                          { value: "", label: copy("chooseSource") },
                          ...saved.map((source) => ({
                            value: source.id,
                            label: source.name ?? source.locator,
                          })),
                        ]}
                        value={form.sourceId}
                      />
                      {chosen === undefined ? null : (
                        <DetailList>
                          {chosen.name === null ? null : (
                            <DetailItem
                              title={copy(
                                archive ? "field.webAddress" : "field.address",
                              )}
                              description={chosen.locator}
                            />
                          )}
                          {chosen.license
                            ? (
                              <DetailItem
                                title={copy("field.licence")}
                                description={chosen.license}
                              />
                            )
                            : null}
                        </DetailList>
                      )}
                    </>
                  )
                  : (
                    <>
                      {text(
                        "address",
                        true,
                        copy(archive ? "hint.webAddress" : "hint.address"),
                        copy(archive ? "field.webAddress" : "field.address"),
                      )}
                      {text("name", true, copy("hint.name"))}
                      {text("licence", true, copy("hint.licence"))}
                    </>
                  )}
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                <h2 className="text-base font-semibold">{copy("take")}</h2>
                {archive
                  ? text("label", false, copy("hint.label"))
                  : text("revision", true, copy("hint.revision"))}
                {text(
                  "folder",
                  false,
                  copy(archive ? "hint.archiveFolder" : "hint.folder"),
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <h2 className="text-base font-semibold">
                  {translate("library.skills.new.who")}
                </h2>
                <RadioGroup
                  className="flex min-w-0 flex-col gap-2"
                  aria-label={translate("library.skills.new.who")}
                  name="skill-add-who"
                  onValueChange={(next) =>
                    setWho(next === "personal" ? "personal" : "organization")}
                  value={who}
                >
                  <ChoiceOption
                    {...(!admin
                      ? {
                        description: translate(
                          "library.skill.copy.organizationOnlyAdmins",
                        ),
                      }
                      : organizationName === ""
                      ? {}
                      : {
                        description: translate(
                          "library.skill.copy.organizationHint",
                          { organization: organizationName },
                        ),
                      })}
                    disabled={reading || !admin}
                    title={translate("library.skill.scope.organization")}
                    value="organization"
                  />
                  <ChoiceOption
                    description={translate("library.skill.copy.personalHint")}
                    disabled={reading}
                    title={translate("library.skill.scope.personal")}
                    value="personal"
                  />
                </RadioGroup>
              </div>
            </div>
          </SkillPanel>
        </form>

        <SkillPanel>
          <div className="flex min-w-0 flex-col gap-2">
            <h2 className="text-base font-semibold">{copy("happens.title")}</h2>
            {who === "organization" && organizationName === ""
              ? null
              : (
                <p className="text-sm">
                  {copy(
                    who === "personal" ? "happens.forYou" : "happens.forOrg",
                    { organization: organizationName },
                  )}
                </p>
              )}
            <p className="text-sm">
              {copy(
                cleanFolder(form.folder) === ""
                  ? "happens.unnamed"
                  : "happens.named",
                { folder: importedName(form.folder) },
              )}
            </p>
            <p className="text-sm">{copy("happens.inUse")}</p>
            <p className="text-sm">{copy("happens.notRun")}</p>
            <p className="text-sm">{copy("happens.updates")}</p>
          </div>
        </SkillPanel>
        <div className="flex flex-wrap items-center gap-4 justify-end">
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            size="sm"
            onClick={leave}
          >
            {reading ? copy("back") : translate("core.actions.cancel")}
          </Button>
          <Button
            className="pointer-coarse:h-11"
            size="sm"
            aria-busy={reading || undefined}
            disabled={reading}
            onClick={submit}
          >
            {copy(
              reading ? "reading" : failedKind === null ? "submit" : "again",
            )}
          </Button>
        </div>
      </div>
      {reading
        ? (
          <p className="text-sm text-muted-foreground" role="status">
            {copy("canLeave")}
          </p>
        )
        : null}
    </SkillPageFrame>
  );
}
