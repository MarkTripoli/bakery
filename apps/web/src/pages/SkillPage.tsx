import { type ReactNode, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2Icon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { NothingHereState } from "@/components/states";
import {
  DataText,
  DetailItem,
  DetailList,
  SkillCrumbs,
  SkillNotice,
  SkillPageFrame,
  SkillPageHeader,
  SkillPanel,
} from "@/components/skills/skill-layout";
import { HelpTip } from "@/components/help-tip";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import type {
  SkillResponse,
  SkillUsage,
  SkillVersionResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  skillDraftQueryOptions,
  skillQueryOptions,
  skillSourceQueryOptions,
  skillUsedByQueryOptions,
  skillUseGrantsQueryOptions,
  skillVersionsQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, isForbiddenFailure } from "../app/async-state.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { SkillToast, useSkillActions } from "./library/SkillActions.tsx";
import { SkillFileView } from "./library/SkillFileView.tsx";
import { SkillGrantRow } from "./library/SkillGrantRow.tsx";
import { SkillSourceCheckControl } from "./library/SkillSourceCheckControl.tsx";
import {
  UpdateAgentsDialog,
  type UpdateOutcome,
  UpdateOutcomeNotice,
  useAgentVersionsInUse,
  UsedByName,
  useUpdateAgents,
} from "./library/SkillUsedByUpdate.tsx";
import { SkillUseVersion } from "./library/SkillUseVersion.tsx";
import {
  skillLinkWellFormed,
  skillReadNotFound,
} from "./library/skill-read-failure.ts";
import { useCanChangeSkill } from "./library/useCanChangeSkill.ts";
import { useOrganizationInSentence } from "./library/useOrganizationName.ts";
import {
  agentsBehind,
  copiedWords,
  fileSize,
  fingerprint,
  licenseShownInFiles,
  manifestFiles,
  middleTruncated,
  pinnedRevisions,
  scopeWords,
  skillOrigin,
  sourceKindWords,
  usedByGroups,
  versionStatusWords,
  type Words,
  workflowsBehind,
} from "./library/skills-state.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

function CardError(
  { message, onRetry }: {
    readonly message: string;
    readonly onRetry: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <SkillNotice
      tone="error"
      action={
        <Button
          className="pointer-coarse:h-11"
          variant="outline"
          size="sm"
          onClick={onRetry}
        >
          {translate("library.retry")}
        </Button>
      }
    >
      {message}
    </SkillNotice>
  );
}

function Explained(
  { text, label, help }: {
    readonly text: string;
    readonly label: string;
    readonly help: string;
  },
) {
  return (
    <div className="flex items-start gap-2" data-line="help">
      <p className="m-0 min-w-0 text-sm text-muted-foreground">{text}</p>
      <span className="flex h-5 shrink-0 items-center">
        <HelpTip label={label}>{help}</HelpTip>
      </span>
    </div>
  );
}

function Card(
  { id, title, children }: {
    readonly id: string;
    readonly title: string;
    readonly children: ReactNode;
  },
) {
  return (
    <SkillPanel data-testid={id} title={title}>
      {children}
    </SkillPanel>
  );
}

/**
 * The skill's versions, read a page at a time. The Files card needs the one in
 * use, so pages are read on until it is found.
 */
function useVersions(skill: SkillResponse) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const versions = useInfiniteQuery(
    skillVersionsQueryOptions(api, scope, skill.id),
  );
  const items: SkillVersionResponse[] =
    versions.data?.pages.flatMap((page) => page.items) ?? [];
  const active = skill.activeVersionId === null
    ? null
    : items.find((version) => version.id === skill.activeVersionId) ?? null;
  const looking = skill.activeVersionId !== null && active === null &&
    versions.hasNextPage && !versions.isFetchingNextPage;
  useEffect(() => {
    if (looking) void versions.fetchNextPage();
  }, [looking, versions]);
  return { versions, items, active };
}

function FilesCard(
  { skill, state }: {
    readonly skill: SkillResponse;
    readonly state: ReturnType<typeof useVersions>;
  },
) {
  const { translate, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { versions, active } = state;
  const title = translate("library.skill.files.title");
  // Where it came from says the source's licence, so this card says the skill's
  // own only when it has something that card does not (see licenseShownInFiles).
  const origin = skillOrigin(skill);
  const source = useQuery({
    ...skillSourceQueryOptions(
      api,
      scope,
      origin.kind === "source" ? origin.sourceId : "",
    ),
    enabled: origin.kind === "source",
  });
  const [opened, setOpened] = useState<string | null>(null);
  if (skill.activeVersionId === null) {
    return (
      <Card id="skill-files" title={title}>
        <p className="text-sm text-muted-foreground">
          {translate("library.skill.files.none")}
        </p>
      </Card>
    );
  }
  if (versions.isError) {
    return (
      <Card id="skill-files" title={title}>
        <CardError
          message={translate("library.skill.files.error")}
          onRetry={() => void versions.refetch()}
        />
      </Card>
    );
  }
  if (active === null) {
    return (
      <Card id="skill-files" title={title}>
        {versions.isPending || versions.hasNextPage
          ? (
            <LoadingArea>
              <Skeleton className="h-9 w-full" />
            </LoadingArea>
          )
          : (
            <p className="text-sm text-muted-foreground">
              {translate("library.skill.files.missing")}
            </p>
          )}
      </Card>
    );
  }
  const files = manifestFiles(active);
  const line = (file: { mediaType: string; sizeBytes: number }) =>
    file.mediaType === ""
      ? fileSize(file.sizeBytes, locale)
      : translate("library.skill.files.line", {
        size: fileSize(file.sizeBytes, locale),
        type: file.mediaType,
      });
  return (
    <Card id="skill-files" title={title}>
      <p className="text-sm text-muted-foreground">
        {translate("library.skill.files.of", {
          number: active.revision,
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {translate(
          skill.scope === "personal"
            ? "library.skill.files.versionsKeptPrivate"
            : "library.skill.files.versionsKept",
        )}
      </p>
      <DetailList>
        <DetailItem
          title={translate("library.skill.files.instructions")}
          description={files.entry === null
            ? active.entryPath
            : (
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 flex-col gap-0">
                  <DataText title={files.entry.path}>
                    {middleTruncated(files.entry.path)}
                  </DataText>
                  <p className="text-xs text-muted-foreground">
                    {line(files.entry)}
                  </p>
                </div>
                <SkillFileView
                  versionId={active.id}
                  file={files.entry}
                  instructions
                />
              </div>
            )}
        />
        {files.others.length === 0 ? null : (
          <DetailItem
            title={translate("library.skill.files.others")}
            description={
              <div
                className="flex min-w-0 flex-col gap-2"
                aria-label={translate("library.skill.files.others")}
                role="list"
              >
                {files.others.map((file) => (
                  <div key={file.path} role="listitem">
                    <div className="flex min-w-0 flex-col gap-2">
                      <div className="flex min-w-0 flex-col gap-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            className="pointer-coarse:h-11"
                            variant="link"
                            size="sm"
                            title={file.path}
                            aria-label={middleTruncated(file.path) ===
                                file.path
                              ? undefined
                              : file.path}
                            aria-expanded={opened === file.path}
                            onClick={() =>
                              setOpened(
                                opened === file.path ? null : file.path,
                              )}
                          >
                            {middleTruncated(file.path)}
                          </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {line(file)}
                        </p>
                      </div>
                      {opened === file.path
                        ? <SkillFileView versionId={active.id} file={file} />
                        : null}
                    </div>
                  </div>
                ))}
              </div>
            }
          />
        )}
        {!licenseShownInFiles(
            files.license,
            origin.kind !== "source"
              ? "none"
              : source.isError
              ? "failed"
              : source.data === undefined
              ? "loading"
              : { license: source.data.license },
          )
          ? null
          : (
            <DetailItem
              title={translate("library.skill.files.license")}
              description={files.license}
            />
          )}
      </DetailList>
    </Card>
  );
}

function DraftRow({ skill }: { readonly skill: SkillResponse }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const canChange = useCanChangeSkill(skill) === true;
  const draft = useQuery({
    ...skillDraftQueryOptions(api, scope, skill.id),
    enabled: canChange && scope.organizationId !== null,
    retry: false,
  });
  if (!canChange || draft.data === undefined) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="skill-draft-row">
      <p className="text-sm font-medium">
        {draft.data.baseRevision === null
          ? translate("library.skills.editor.draftNew")
          : translate("library.skills.editor.draftBased", {
            number: draft.data.baseRevision,
          })}
      </p>
    </div>
  );
}

function VersionsCard(
  { skill, state }: {
    readonly skill: SkillResponse;
    readonly state: ReturnType<typeof useVersions>;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const canChange = useCanChangeSkill(skill) === true;
  const { versions, items } = state;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const words = (entry: Words) => translate(entry.key, entry.values);
  const ordered = [...items].sort((a, b) => b.revision - a.revision);
  return (
    <Card
      id="skill-versions"
      title={translate("library.skill.versions.title")}
    >
      <Explained
        text={translate("library.skill.versions.fingerprintLine")}
        label={translate("library.skill.versions.fingerprintHelpLabel")}
        help={translate("library.skill.versions.fingerprintHelp")}
      />
      <DraftRow skill={skill} />
      {versions.isError
        ? (
          <CardError
            message={translate("library.skill.versions.error")}
            onRetry={() => void versions.refetch()}
          />
        )
        : versions.isPending
        ? (
          <LoadingArea>
            <Skeleton className="h-9 w-full" />
          </LoadingArea>
        )
        : ordered.length === 0
        ? (
          <p className="text-sm text-muted-foreground">
            {translate("library.skill.versions.empty")}
          </p>
        )
        : (
          <div
            className="flex min-w-0 flex-col gap-2"
            aria-label={translate("library.skill.versions.title")}
            role="list"
          >
            {ordered.map((version) => (
              <div
                data-version={version.id}
                key={version.id}
                role="listitem"
                tabIndex={-1}
              >
                <div className="flex min-w-0 flex-col gap-2">
                  <div className="flex min-w-0 flex-col gap-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm">
                        {version.label === null
                          ? translate("library.skills.version", {
                            number: version.revision,
                          })
                          : translate("library.skill.versions.labelled", {
                            number: version.revision,
                            label: version.label,
                          })}
                      </p>
                      {version.id === skill.activeVersionId
                        ? (
                          <Badge className="bg-success/10 text-success">
                            {translate("library.skill.versions.inUse")}
                          </Badge>
                        )
                        : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {translate("library.skill.versions.meta", {
                        status: words(versionStatusWords(version.status)),
                        date: when(version.publishedAt ?? version.createdAt),
                        fingerprint: fingerprint(version.digest),
                      })}
                    </p>
                  </div>
                  {canChange && version.status === "published" &&
                      version.id !== skill.activeVersionId
                    ? <SkillUseVersion skill={skill} version={version} />
                    : null}
                </div>
              </div>
            ))}
          </div>
        )}
      {versions.hasNextPage && !versions.isError
        ? (
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            size="sm"
            disabled={versions.isFetchingNextPage}
            aria-busy={versions.isFetchingNextPage || undefined}
            onClick={() => void versions.fetchNextPage()}
          >
            {versions.isFetchingNextPage
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("library.skill.more")}
          </Button>
        )
        : null}
    </Card>
  );
}

function UsedByCard(
  { skill, versions }: {
    readonly skill: SkillResponse;
    readonly versions: readonly SkillVersionResponse[];
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  const usedBy = useInfiniteQuery(
    skillUsedByQueryOptions(api, scope, skill.id),
  );
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const items = usedBy.data?.pages.flatMap((page) => page.items) ?? [];
  const groups = usedByGroups(items);
  const canUpdate = access.data?.role === "admin";
  const inUse = useAgentVersionsInUse(items, canUpdate);
  const behind = canUpdate ? agentsBehind(items, inUse, skill, versions) : [];
  const workflowBehind = workflowsBehind(items, skill, versions).length > 0;
  const [asked, setAsked] = useState<readonly SkillUsage[] | null>(null);
  const [outcome, setOutcome] = useState<
    { readonly result: UpdateOutcome; readonly total: number } | null
  >(null);
  const [problem, setProblem] = useState<UpdateOutcome["problem"]>(null);
  const update = useUpdateAgents(skill);
  const confirm = async () => {
    if (asked === null) return;
    const result = await update.mutateAsync(asked);
    if (result.updated.length === 0 && result.changed.length === 0) {
      setProblem(result.problem);
      return;
    }
    setProblem(null);
    setAsked(null);
    setOutcome({ result, total: asked.length });
  };
  const ask = (rows: readonly SkillUsage[]) => {
    setProblem(null);
    setOutcome(null);
    setAsked(rows);
  };
  const given = skill.activeRevision ?? 0;
  const detailOf = (row: SkillUsage) => {
    const pinned = pinnedRevisions(row, versions);
    return pinned.length === 0
      ? translate("library.skill.usedBy.line", { revision: row.revision })
      : translate("library.skill.usedBy.linePins", {
        revision: row.revision,
        count: pinned.length,
        list: new Intl.ListFormat(locale, {
          style: "long",
          type: "conjunction",
        }).format(pinned.map(String)),
      });
  };
  const group = (kind: "agents" | "workflows", rows: SkillUsage[]) => {
    const label = translate(
      kind === "agents"
        ? "library.skill.usedBy.agents"
        : "library.skill.usedBy.workflows",
    );
    return rows.length === 0 ? null : (
      <DetailItem
        title={kind === "agents" &&
            behind.length >= 2
          ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>{label}</span>
              <Button
                className="pointer-coarse:h-11"
                variant="link"
                size="sm"
                onClick={() => ask(behind)}
              >
                {translate("library.skill.usedBy.updateAll", {
                  count: behind.length,
                  version: given,
                })}
              </Button>
            </div>
          )
          : label}
        description={
          <div
            className="flex min-w-0 flex-col gap-4"
            aria-label={label}
            role="list"
          >
            {rows.map((row) => (
              <div key={row.versionId} role="listitem">
                <div className="flex flex-wrap items-start gap-4 justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="text-sm">
                      <UsedByName row={row} />
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {detailOf(row)}
                    </p>
                  </div>
                  {behind.includes(row)
                    ? (
                      <Button
                        className="pointer-coarse:h-11"
                        variant="outline"
                        size="sm"
                        aria-label={translate(
                          "library.skill.usedBy.updateNamed",
                          { name: row.definitionName },
                        )}
                        onClick={() => ask([row])}
                      >
                        {translate("library.skill.usedBy.update")}
                      </Button>
                    )
                    : null}
                </div>
              </div>
            ))}
            {kind === "workflows" && workflowBehind
              ? (
                <p className="text-sm text-muted-foreground">
                  {translate("library.skill.usedBy.workflowsBehind")}
                </p>
              )
              : null}
          </div>
        }
      />
    );
  };
  return (
    <Card id="skill-used-by" title={translate("library.skill.usedBy.title")}>
      {outcome === null ? null : (
        <UpdateOutcomeNotice
          outcome={outcome.result}
          total={outcome.total}
        />
      )}
      {usedBy.isError
        ? (
          <CardError
            message={translate("library.skill.usedBy.error")}
            onRetry={() => void usedBy.refetch()}
          />
        )
        : usedBy.isPending
        ? (
          <LoadingArea>
            <Skeleton className="h-9 w-full" />
          </LoadingArea>
        )
        : groups.agents.length === 0 && groups.workflows.length === 0
        ? (
          <p className="text-sm text-muted-foreground">
            {translate("library.skill.usedBy.empty")}
          </p>
        )
        : (
          <DetailList>
            {group("agents", groups.agents)}
            {group("workflows", groups.workflows)}
          </DetailList>
        )}
      {usedBy.hasNextPage && !usedBy.isError
        ? (
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            size="sm"
            disabled={usedBy.isFetchingNextPage}
            aria-busy={usedBy.isFetchingNextPage || undefined}
            onClick={() => void usedBy.fetchNextPage()}
          >
            {usedBy.isFetchingNextPage
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("library.skill.more")}
          </Button>
        )
        : null}
      {asked === null ? null : (
        <UpdateAgentsDialog
          onClose={() => setAsked(null)}
          onConfirm={() =>
            void confirm()}
          pending={update.isPending}
          problem={problem}
          rows={asked}
          skill={skill}
        />
      )}
    </Card>
  );
}

/** A private skill only. Only its owner may read the grants; anyone else is not shown the card. */
function AccessCard(
  { skill, versions, shareCopy }: {
    readonly skill: SkillResponse;
    readonly versions: readonly SkillVersionResponse[];
    readonly shareCopy: (() => void) | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const grants = useInfiniteQuery(
    skillUseGrantsQueryOptions(api, scope, skill.id),
  );
  if (grants.isError && isForbiddenFailure(grants.error)) return null;
  const items = grants.data?.pages.flatMap((page) => page.items) ?? [];
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const revisionOf = (id: string) =>
    versions.find((version) => version.id === id)?.revision ?? null;
  return (
    <Card id="skill-access" title={translate("library.skill.access.title")}>
      {grants.isError
        ? (
          <CardError
            message={translate("library.skill.access.error")}
            onRetry={() => void grants.refetch()}
          />
        )
        : grants.isPending
        ? (
          <LoadingArea>
            <Skeleton className="h-9 w-full" />
          </LoadingArea>
        )
        : items.length === 0
        ? (
          <Explained
            text={translate("library.skill.access.empty")}
            label={translate("library.skill.access.helpLabel")}
            help={translate("library.skill.access.help")}
          />
        )
        : (
          <div className="flex min-w-0 flex-col gap-2">
            <Explained
              text={translate("library.skill.access.shared")}
              label={translate("library.skill.access.helpLabel")}
              help={translate("library.skill.access.help")}
            />
            <div
              className="flex min-w-0 flex-col gap-2"
              aria-label={translate("library.skill.access.title")}
              role="list"
            >
              {items.map((grant) => (
                <SkillGrantRow
                  key={grant.id}
                  grant={grant}
                  skill={skill}
                  revision={revisionOf(grant.skillVersionId)}
                  since={when(grant.createdAt)}
                />
              ))}
            </div>
          </div>
        )}
      {shareCopy === null
        ? null
        : (
          <div className="flex flex-wrap items-center gap-4">
            <Button
              className="pointer-coarse:h-11"
              variant="ghost"
              size="sm"
              onClick={shareCopy}
            >
              {translate("library.skill.access.share")}
            </Button>
          </div>
        )}
      {grants.hasNextPage && !grants.isError
        ? (
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            size="sm"
            disabled={grants.isFetchingNextPage}
            aria-busy={grants.isFetchingNextPage || undefined}
            onClick={() => void grants.fetchNextPage()}
          >
            {grants.isFetchingNextPage
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("library.skill.more")}
          </Button>
        )
        : null}
    </Card>
  );
}

function CopiedLine(
  { skillId, versionId }: {
    readonly skillId: string;
    readonly versionId: string | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const navigate = useNavigate();
  const original = useQuery(skillQueryOptions(api, scope, skillId));
  // The original's versions name the revision the copy was made from.
  const versions = useInfiniteQuery({
    ...skillVersionsQueryOptions(api, scope, skillId, 100),
    enabled: original.isSuccess && versionId !== null,
  });
  if (original.isPending) {
    return (
      <LoadingArea>
        <Skeleton className="h-9 w-full" />
      </LoadingArea>
    );
  }
  const revision = versionId === null
    ? null
    : versions.data?.pages.flatMap((page) => page.items)
      .find((version) => version.id === versionId)?.revision ?? null;
  const words = copiedWords(original.data?.name ?? null, revision);
  const name = original.data?.name ?? null;
  if (name === null) {
    return <p className="text-sm">{translate(words.key, words.values)}</p>;
  }
  // The reader can open the original: its name is a link to its page. The whole
  // sentence stays one translation; the name is set apart and put back as the link.
  const MARK = "\u2063";
  const [before, after] = translate(words.key, { ...words.values, name: MARK })
    .split(MARK);
  const href = `/library/skills/${skillId}`;
  return (
    <p className="text-sm">
      {before}
      <a
        className="font-medium text-primary underline-offset-4 hover:underline"
        href={href}
        onClick={(event) => {
          event.preventDefault();
          void navigate({
            to: "/library/skills/$skillId",
            params: { skillId },
          });
        }}
      >
        {name}
      </a>
      {after ?? ""}
    </p>
  );
}

function SourceDetails(
  { sourceId, skill }: {
    readonly sourceId: string;
    readonly skill: SkillResponse;
  },
) {
  const canChange = useCanChangeSkill(skill) === true;
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const source = useQuery(skillSourceQueryOptions(api, scope, sourceId));
  if (source.isError) {
    return (
      <CardError
        message={translate("library.skill.origin.error")}
        onRetry={() => void source.refetch()}
      />
    );
  }
  if (source.isPending) {
    return (
      <LoadingArea>
        <Skeleton className="h-9 w-full" />
      </LoadingArea>
    );
  }
  const data = source.data;
  const kind = sourceKindWords(data.sourceType);
  if (data.locator.startsWith("bakery://")) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-sm">{translate("library.skill.origin.written")}</p>
        {data.license === null ? null : (
          <DetailList>
            <DetailItem
              title={translate("library.skill.origin.license")}
              description={data.license}
            />
          </DetailList>
        )}
      </div>
    );
  }
  const versionId = skill.activeVersionId;
  const checkable = canChange && versionId !== null &&
    data.sourceType !== "local_bundle";
  const details = (
    <DetailList>
      <DetailItem
        title={translate("library.skill.origin.kind")}
        description={data.name === null
          ? translate(kind.key)
          : translate("library.skill.origin.kindNamed", {
            kind: translate(kind.key),
            name: data.name,
          })}
      />
      <DetailItem
        title={translate("library.skill.origin.address")}
        description={<DataText>{data.locator}</DataText>}
      />
      {data.publisher === null ? null : (
        <DetailItem
          title={translate("library.skill.origin.publisher")}
          description={data.publisher}
        />
      )}
      {data.license === null ? null : (
        <DetailItem
          title={translate("library.skill.origin.license")}
          description={data.license}
        />
      )}
      <DetailItem
        title={translate("library.skill.origin.checked")}
        description={data.lastCheckedAt === null
          ? translate("library.skill.origin.neverChecked")
          : new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone,
          }).format(new Date(data.lastCheckedAt))}
      />
    </DetailList>
  );
  return checkable
    ? (
      <div className="flex min-w-0 flex-col gap-4">
        {details}
        <SkillSourceCheckControl
          address={data.locator}
          skill={{ ...skill, activeVersionId: versionId }}
          archive={data.sourceType === "url"}
        />
      </div>
    )
    : details;
}

function OriginCard({ skill }: { readonly skill: SkillResponse }) {
  const { translate } = useI18n();
  const origin = skillOrigin(skill);
  return (
    <Card id="skill-origin" title={translate("library.skill.origin.title")}>
      {origin.kind === "written"
        ? <p className="text-sm">{translate("library.skill.origin.written")}</p>
        : origin.kind === "copied"
        ? <CopiedLine skillId={origin.skillId} versionId={origin.versionId} />
        : <SourceDetails skill={skill} sourceId={origin.sourceId} />}
    </Card>
  );
}

function SkillView({ skill }: { readonly skill: SkillResponse }) {
  const { actions, below, shareCopy } = useSkillActions(skill);
  return (
    <>
      <SkillHeader skill={skill} actions={actions} below={below} />
      <SkillBody skill={skill} shareCopy={shareCopy} />
    </>
  );
}

function SkillBody(
  { skill, shareCopy }: {
    readonly skill: SkillResponse;
    readonly shareCopy: (() => void) | null;
  },
) {
  const state = useVersions(skill);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <FilesCard skill={skill} state={state} />
      <VersionsCard skill={skill} state={state} />
      <UsedByCard skill={skill} versions={state.items} />
      {skill.scope === "personal"
        ? (
          <AccessCard
            skill={skill}
            versions={state.items}
            shareCopy={shareCopy}
          />
        )
        : null}
      <OriginCard skill={skill} />
    </div>
  );
}

function SkillHeader(
  { skill, actions, below }: {
    readonly skill: SkillResponse;
    readonly actions: ReactNode;
    readonly below: ReactNode;
  },
) {
  const { translate } = useI18n();
  const organizationName = useOrganizationInSentence();
  const canChange = useCanChangeSkill(skill);
  const words = (entry: Words) => translate(entry.key, entry.values);
  const { locale, timeZone } = useI18n();
  return (
    <>
      <SkillPageHeader
        title={skill.name}
        actions={actions}
        subtitle={
          <div className="flex min-w-0 flex-col gap-2">
            {skill.activeRevision === null
              ? null
              : (
                <p className="text-sm text-muted-foreground">
                  {translate("library.skill.lead", {
                    number: skill.activeRevision,
                    date: new Intl.DateTimeFormat(locale, {
                      dateStyle: "medium",
                      timeZone,
                    }).format(new Date(skill.updatedAt)),
                  })}
                </p>
              )}
            {skill.description === null || skill.description === ""
              ? null
              : (
                <p className="text-sm text-muted-foreground">
                  {skill.description}
                </p>
              )}
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {words(scopeWords(skill.scope))}
              </Badge>
              <HelpTip
                label={translate("library.skill.scope.helpLabel", {
                  scope: words(scopeWords(skill.scope)),
                })}
              >
                {translate(`library.skill.scope.help.${skill.scope}`, {
                  organization: organizationName,
                })}
              </HelpTip>
              {skill.enabled ? null : (
                <Badge variant="outline">
                  {translate("library.skills.badge.turnedOff")}
                </Badge>
              )}
            </div>
            {skill.scope === "organization" && canChange === false
              ? (
                <p className="text-sm text-muted-foreground">
                  {translate("library.skill.organizationReadOnly")}
                </p>
              )
              : null}
          </div>
        }
      />
      {below}
    </>
  );
}

/**
 * One skill (design-ux #74, revision 3, slice 1), read only: its files as the
 * version in use lists them, its versions, what uses it, who may use a private
 * one, and where it came from. Changing a skill is a later slice.
 */
export function SkillPage({ skillId }: { readonly skillId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const wellFormed = skillLinkWellFormed(skillId);
  const options = skillQueryOptions(api, scope, skillId);
  const read = useQuery({
    ...options,
    enabled: wellFormed && options.enabled,
  });
  const refuses = useAccessRefusal();
  const skill = read.data;

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <SkillCrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          { href: "/library?tab=skills", label: translate("library.title") },
          {
            label: skill === undefined
              ? translate("library.skill.back")
              : skill.name,
          },
        ]}
      />
    </ShellSlot>
  );
  const heading = (
    <SkillPageHeader
      title={translate("library.skill.back")}
    />
  );
  const back = () =>
    void navigate(leaveDeadEnd({ to: "/library", search: { tab: "skills" } }));

  if (wellFormed && read.isPending) {
    return (
      <>
        <SkillToast />
        {breadcrumbs}
        <SkillPageFrame wide data-testid="skill-page">
          {heading}
          <LoadingArea page>
            <div className="flex min-w-0 flex-col gap-4" aria-busy="true">
              <p className="text-sm text-muted-foreground" role="status">
                {translate("library.skill.loading")}
              </p>
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          </LoadingArea>
        </SkillPageFrame>
      </>
    );
  }
  if (read.isError || skill === undefined) {
    const refused = read.isError && refuses(read.error);
    const missing = !refused && skillReadNotFound(skillId, read.error);
    const offline = asyncKindForError(read.error) === "offline";
    return (
      <>
        <SkillToast />
        {breadcrumbs}
        <SkillPageFrame wide data-testid="skill-page">
          {heading}
          {refused
            ? <NoAccess page={translate("library.title")} />
            : missing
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
        </SkillPageFrame>
      </>
    );
  }

  return (
    <>
      <SkillToast />
      {breadcrumbs}
      <SkillPageFrame wide data-testid="skill-page">
        <SkillView key={skill.id} skill={skill} />
      </SkillPageFrame>
    </>
  );
}
