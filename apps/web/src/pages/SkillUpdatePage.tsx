import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { NothingHereState } from "@/components/states";
import {
  DataText,
  SkillCrumbs,
  SkillNotice,
  SkillPageFrame,
  SkillPageHeader,
  SkillPanel,
} from "@/components/skills/skill-layout";
import { ChevronRightIcon } from "lucide-react";
import type {
  ApiFailure,
  SkillImportRun,
  SkillResponse,
  SkillSourceCheck,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  skillQueryOptions,
  skillSourceCheckQueryOptions,
  skillSourceQueryOptions,
  skillUsedByQueryOptions,
  skillVersionsQueryOptions,
} from "../api/query.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { sayAboutSkill } from "./library/SkillActions.tsx";
import {
  updateFailureKind,
  useCheckedWhen,
  useSourceProblemSentence,
} from "./library/SkillSourceCheckControl.tsx";
import {
  type FileChange as Change,
  fileChanges,
  nextRevision,
  shortRevision,
  type TakeRefusal,
  takeRefusal,
  versionHolding,
} from "./library/skill-update-state.ts";
import { fileSize, usedByGroups } from "./library/skills-state.ts";
import { useCanChangeSkill } from "./library/useCanChangeSkill.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const POLL_MS = 1500;

const OMITTED = {
  binary: "library.skills.update.binary",
  too_large: "library.skills.update.tooLarge",
  mode_only: "library.skills.update.modeOnly",
} as const;

const TONES = {
  added: "secondary",
  changed: "outline",
  removed: "destructive",
} as const;

const REFUSALS = {
  moved: "library.skills.update.moved",
  changed: "library.skills.update.skillChanged",
  installed: "library.skills.update.takeFailed",
  held: "library.skills.update.heldAlready",
  unavailable: "library.skills.update.takeFailed",
  forbidden: "library.skills.update.forbiddenNow",
  offline: "library.skills.update.offline",
  failed: "library.skills.update.takeFailed",
} as const satisfies Record<TakeRefusal, string>;

function FileChange(
  { file, first }: { readonly file: Change; readonly first: boolean },
) {
  const { translate, locale } = useI18n();
  const size = (bytes: number | null) =>
    bytes === null ? null : fileSize(bytes, locale);
  const before = size(file.installedSizeBytes);
  const after = size(file.latestSizeBytes);
  const sizes = before !== null && after !== null && before !== after
    ? translate("library.skills.update.sizes", { before, after })
    : after ?? before ?? "";
  return (
    <div data-file={file.path} role="listitem">
      <Collapsible defaultOpen={first} className="border-b py-2">
        <CollapsibleTrigger className="group flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md py-1 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90"
          />
          <DataText>{file.path}</DataText>
          <Badge variant={TONES[file.change]}>
            {translate(`library.skills.update.${file.change}`)}
          </Badge>
          <DataText className="text-muted-foreground">{sizes}</DataText>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-2">
          {file.diff === null
            ? (
              <p className="text-sm text-muted-foreground">
                {translate(OMITTED[file.diffOmitted ?? "binary"])}
              </p>
            )
            : (
              <UI.CodeBlock
                aria-label={translate("library.skills.update.diffOf", {
                  file: file.path,
                })}
                code={file.diff}
                role="region"
                state="overflowing"
                language="diff"
              />
            )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function Consequences(
  { skill, next, existing }: {
    readonly skill: SkillResponse;
    readonly next: number | null;
    readonly existing: number | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const usedBy = useInfiniteQuery(
    skillUsedByQueryOptions(api, scope, skill.id),
  );
  const groups = usedByGroups(
    usedBy.data?.pages.flatMap((page) => page.items) ?? [],
  );
  const used = groups.agents.length + groups.workflows.length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h2 className="text-base font-medium">
        {translate("library.skills.update.aside.title")}
      </h2>
      <p className="text-sm">
        {existing !== null
          ? translate("library.skills.update.aside.existing", {
            number: existing,
          })
          : next === null
          ? translate("library.skills.update.aside.unknownVersion")
          : translate("library.skills.update.aside.version", { number: next })}
      </p>
      {used && skill.activeRevision !== null
        ? (
          <p className="text-sm">
            {translate(
              skill.scope === "personal"
                ? "library.skills.update.aside.keepPrivate"
                : "library.skills.update.aside.keep",
              {
                agents: groups.agents.length,
                workflows: groups.workflows.length,
                number: skill.activeRevision,
              },
            )}
          </p>
        )
        : null}
    </div>
  );
}

function Review(
  { skill, check, address, archive, onStale }: {
    readonly archive: boolean;
    readonly skill: SkillResponse;
    readonly check: SkillSourceCheck & { readonly latestRevision: string };
    readonly address: string;
    readonly onStale: () => Promise<unknown>;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const organizationId = scope.organizationId as string;
  const versions = useInfiniteQuery(
    skillVersionsQueryOptions(api, scope, skill.id, 100),
  );
  const listed = versions.data?.pages.flatMap((page) => page.items) ?? [];
  const next = nextRevision(listed);
  const existing = versionHolding(
    listed,
    check.latestRevision,
    skill.activeVersionId,
  );
  const [unchanged, setUnchanged] = useState(false);
  const arrive = async (number: number) => {
    sayAboutSkill(translate("library.skills.update.done", { number }));
    await navigate({
      to: "/library/skills/$skillId",
      params: { skillId: skill.id },
    });
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
  };
  const switchTo = useMutation<SkillResponse, ApiFailure, string>({
    mutationKey: ["skills.setActiveVersion"],
    mutationFn: async (versionId) => {
      const result = await api.setSkillActiveVersion({
        organizationId,
        id: skill.id,
        versionId,
        version: skill.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (taken) => void arrive(taken.activeRevision ?? 0),
    onError: (error) => {
      if (takeRefusal(error) === "changed") void onStale();
    },
  });
  const [runId, setRunId] = useState<string | null>(null);
  const intent = useRef<string | null>(null);
  const finished = useRef<string | null>(null);
  const back = () =>
    void navigate({
      to: "/library/skills/$skillId",
      params: { skillId: skill.id },
    });
  const take = useMutation<SkillImportRun, ApiFailure>({
    mutationKey: ["skills.takeSourceUpdate"],
    mutationFn: async () => {
      const result = await api.takeSkillSourceUpdate({
        organizationId,
        id: skill.id,
        revision: check.latestRevision,
        version: skill.version,
        idempotencyKey: intent.current ??= crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onMutate: () => setRunId(null),
    onSuccess: (run) => {
      intent.current = null;
      setRunId(run.id);
    },
    onError: (error) => {
      if (error.kind === "problem" && error.problem.status < 500) {
        intent.current = null;
      }
      const refusal = takeRefusal(error);
      if (refusal === "installed") back();
      if (
        refusal === "moved" || refusal === "changed" || refusal === "held"
      ) void onStale();
    },
  });
  const run = useQuery({
    queryKey: protectedQueryKey(scope, "skillImports.get", {
      id: runId ?? "",
    }),
    queryFn: async ({ signal }) => {
      const read = await api.getSkillImport({
        organizationId,
        id: runId!,
        signal,
      });
      if (!read.ok) throw read.error;
      return read.data;
    },
    enabled: runId !== null,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === "completed" || state === "failed" ? false : POLL_MS;
    },
  });
  const outcome = runId === null ? undefined : run.data;
  useEffect(() => {
    if (outcome?.state !== "completed" || finished.current === runId) return;
    finished.current = runId;
    const open = async () => {
      const read = await api.getSkill({ organizationId, id: skill.id });
      if (read.ok && read.data.activeVersionId === skill.activeVersionId) {
        setUnchanged(true);
        setRunId(null);
        return;
      }
      await arrive((read.ok ? read.data.activeRevision : next) ?? 0);
    };
    void open();
  });
  const taking = take.isPending || switchTo.isPending ||
    runId !== null && outcome?.state !== "failed";
  const failed = outcome?.state === "failed"
    ? translate(
      `library.skills.add.failure.${
        updateFailureKind(
          outcome.failureCode,
          check.latestRevision,
          archive,
        )
      }`,
      {
        address,
        host: URL.canParse(address) ? new URL(address).host : address,
        revision: shortRevision(check.latestRevision),
      },
    )
    : take.isError
    ? translate(REFUSALS[takeRefusal(take.error)])
    : switchTo.isError
    ? translate(REFUSALS[takeRefusal(switchTo.error)])
    : unchanged
    ? translate("library.skills.update.unchanged", {
      number: skill.activeRevision ?? 0,
    })
    : null;
  const changes = fileChanges(check.changes);
  return (
    <div
      className="flex min-w-0 flex-col gap-4"
      data-testid="skill-update-review"
    >
      <SkillPanel>
        <div className="flex min-w-0 flex-col gap-4">
          {failed === null ? null : (
            <SkillNotice role="alert" tone="error">
              {failed}
            </SkillNotice>
          )}
          <h2 className="text-base font-medium">
            {check.changesTruncated
              ? translate("library.skills.update.truncated", {
                count: changes.length,
              })
              : translate("library.skills.update.files", {
                count: changes.length,
              })}
          </h2>
          <div className="flex min-w-0 flex-col gap-2" role="list">
            {changes.map((file, index) => (
              <FileChange file={file} first={index === 0} key={file.path} />
            ))}
          </div>
          {skill.enabled ? null : (
            <SkillNotice tone="warning">
              {translate("library.skills.update.turnedOff")}
            </SkillNotice>
          )}
          {taking
            ? (
              <p className="text-sm text-muted-foreground" role="status">
                {translate("library.skills.update.taking")}
              </p>
            )
            : null}
        </div>
      </SkillPanel>
      <SkillPanel>
        <Consequences
          existing={existing?.revision ?? null}
          next={next}
          skill={skill}
        />
      </SkillPanel>
      <div className="flex flex-wrap items-center gap-4 justify-end">
        <Button
          className="pointer-coarse:h-11"
          variant="outline"
          size="sm"
          disabled={taking}
          onClick={back}
        >
          {translate("library.skills.update.notNow")}
        </Button>
        <Button
          className="pointer-coarse:h-11"
          size="sm"
          disabled={!skill.enabled || versions.isPending || taking}
          aria-busy={taking || undefined}
          onClick={() => {
            if (taking) return;
            setUnchanged(false);
            if (existing === null) take.mutate();
            else switchTo.mutate(existing.id);
          }}
        >
          {translate("library.skills.update.take")}
        </Button>
      </div>
    </div>
  );
}

function UpdateBody({ skill }: { readonly skill: SkillResponse }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const when = useCheckedWhen();
  const problemSentence = useSourceProblemSentence();
  const source = useQuery({
    ...skillSourceQueryOptions(api, scope, skill.sourceId ?? ""),
    enabled: skill.sourceId !== null,
  });
  const check = useQuery({
    ...skillSourceCheckQueryOptions(
      api,
      scope,
      skill.id,
      skill.activeVersionId ?? "",
    ),
    enabled: skill.sourceId !== null && skill.activeVersionId !== null,
    gcTime: 0,
  });
  const address = source.data?.locator ?? "";
  const leave = () =>
    void navigate({
      to: "/library/skills/$skillId",
      params: { skillId: skill.id },
    });
  const back = (
    <Button
      className="pointer-coarse:h-11"
      variant="outline"
      size="sm"
      onClick={leave}
    >
      {translate("library.skills.update.notNow")}
    </Button>
  );
  const retry = (
    <Button
      className="pointer-coarse:h-11"
      variant="outline"
      size="sm"
      onClick={() => void check.refetch()}
    >
      {translate("library.skills.update.checkAgain")}
    </Button>
  );
  const title = translate("library.skills.update.title", { name: skill.name });
  const frame = (children: ReactNode, subtitle?: string) => (
    <>
      <SkillPageHeader
        subtitle={subtitle}
        title={title}
      />
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </>
  );
  if (skill.sourceId === null || skill.activeVersionId === null) {
    return frame(
      <NothingHereState
        action={{
          label: translate("library.skills.update.notNow"),
          onClick: leave,
        }}
        title={translate("library.skills.update.noSource")}
      />,
    );
  }
  if (check.isPending || source.isPending) {
    return frame(
      <LoadingArea page>
        <p className="text-sm text-muted-foreground" role="status">
          {translate("library.skills.update.reading")}
        </p>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </LoadingArea>,
    );
  }
  if (check.isError) {
    return frame(
      <LoadFailed
        error={check.error}
        action={retry}
        description={translate("library.error.description")}
        title={translate("library.skills.update.checkFailed")}
      />,
    );
  }
  const result = check.data;
  const subtitle = result.latestRevision === null
    ? undefined
    : translate("library.skills.update.subtitle", {
      number: skill.activeRevision ?? 0,
      installed: shortRevision(result.installedRevision),
      latest: shortRevision(result.latestRevision),
      time: when(result.lastCheckedAt),
    });
  if (result.status === "unreachable") {
    return frame(
      <>
        <SkillNotice role="status" tone="warning">
          {problemSentence(
            result,
            address,
            source.data?.sourceType === "url",
          )} {translate("library.skills.update.stillWorks")}
        </SkillNotice>
        <div className="flex flex-wrap items-center gap-2">
          {back}
          {retry}
        </div>
      </>,
    );
  }
  if (result.status === "current" || result.latestRevision === null) {
    return frame(
      <>
        <p className="text-sm" role="status">
          {translate("library.skills.update.current", {
            revision: shortRevision(result.requestedRevision),
            time: when(result.lastCheckedAt),
          })}
        </p>
        <div className="flex flex-wrap items-center gap-4">{back}</div>
      </>,
    );
  }
  return frame(
    <Review
      address={address}
      archive={source.data?.sourceType === "url"}
      check={{ ...result, latestRevision: result.latestRevision }}
      onStale={() => queryClient.invalidateQueries({ queryKey: ["protected"] })}
      skill={skill}
    />,
    subtitle,
  );
}

export function SkillUpdatePage({ skillId }: { readonly skillId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const read = useQuery(skillQueryOptions(api, scope, skillId));
  const skill = read.data;
  const canChange = useCanChangeSkill(skill);
  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <SkillCrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          { href: "/library?tab=skills", label: translate("library.title") },
          {
            href: `/library/skills/${skillId}`,
            label: skill?.name ?? translate("library.skill.back"),
          },
          { label: translate("library.skills.update.crumb") },
        ]}
      />
    </ShellSlot>
  );
  const heading = (
    <SkillPageHeader
      title={translate("library.skills.update.crumb")}
    />
  );
  const body = read.isError
    ? (
      <LoadFailed
        error={read.error}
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
        description={translate("library.error.description")}
        title={translate("library.skill.error")}
      />
    )
    : skill === undefined || canChange === undefined
    ? (
      <LoadingArea page>
        <Skeleton className="h-9 w-full" />
      </LoadingArea>
    )
    : !canChange
    ? (
      <NothingHereState
        action={{
          label: translate("library.skills.update.notNow"),
          onClick: () =>
            void navigate({
              to: "/library/skills/$skillId",
              params: { skillId },
            }),
        }}
        description={translate("library.skills.update.forbidden.description")}
        title={translate("library.skills.update.forbidden.title")}
      />
    )
    : <UpdateBody key={skill.id} skill={skill} />;
  return (
    <>
      {breadcrumbs}
      <SkillPageFrame data-testid="skill-update-page">
        {skill !== undefined && canChange === true ? null : heading}
        {body}
      </SkillPageFrame>
    </>
  );
}
