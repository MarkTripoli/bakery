import { type ReactNode, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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

/** A card's own small failure: what did not load, and Try again. */
function CardError(
  { message, onRetry }: {
    readonly message: string;
    readonly onRetry: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.InlineNotice
      tone="error"
      action={
        <UI.Button variant="secondary" onClick={onRetry}>
          {translate("library.retry")}
        </UI.Button>
      }
    >
      {message}
    </UI.InlineNotice>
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
    <UI.Inline data-line="help" gap="compact">
      <UI.Text variant="muted">{text}</UI.Text>
      <UI.HelpTip label={label}>{help}</UI.HelpTip>
    </UI.Inline>
  );
}

/** One card of the skill page. */
function Card(
  { id, title, children }: {
    readonly id: string;
    readonly title: string;
    readonly children: ReactNode;
  },
) {
  return (
    <UI.Panel data-testid={id}>
      <UI.PanelHead title={title} />
      {children}
    </UI.Panel>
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
        <UI.Text variant="muted">
          {translate("library.skill.files.none")}
        </UI.Text>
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
              <UI.Skeleton shape="row" />
            </LoadingArea>
          )
          : (
            <UI.Text variant="muted">
              {translate("library.skill.files.missing")}
            </UI.Text>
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
      <UI.Text variant="muted">
        {translate("library.skill.files.of", {
          number: active.revision,
        })}
      </UI.Text>
      <UI.Text variant="muted">
        {translate(
          skill.scope === "personal"
            ? "library.skill.files.versionsKeptPrivate"
            : "library.skill.files.versionsKept",
        )}
      </UI.Text>
      <UI.DescriptionList labels="quiet">
        <UI.DescriptionItem
          title={translate("library.skill.files.instructions")}
          description={files.entry === null
            ? active.entryPath
            : (
              <UI.Stack gap="compact">
                <UI.Stack gap="none">
                  <UI.DataText title={files.entry.path}>
                    {middleTruncated(files.entry.path)}
                  </UI.DataText>
                  <UI.Text variant="caption">{line(files.entry)}</UI.Text>
                </UI.Stack>
                <SkillFileView
                  versionId={active.id}
                  file={files.entry}
                  instructions
                />
              </UI.Stack>
            )}
        />
        {files.others.length === 0 ? null : (
          <UI.DescriptionItem
            title={translate("library.skill.files.others")}
            description={
              <UI.Stack
                aria-label={translate("library.skill.files.others")}
                gap="compact"
                role="list"
              >
                {files.others.map((file) => (
                  <div key={file.path} role="listitem">
                    <UI.Stack gap="compact">
                      <UI.Stack gap="none">
                        <UI.Inline gap="compact">
                          <UI.Button
                            variant="text"
                            title={file.path}
                            aria-label={middleTruncated(file.path) === file.path
                              ? undefined
                              : file.path}
                            aria-expanded={opened === file.path}
                            onClick={() =>
                              setOpened(
                                opened === file.path ? null : file.path,
                              )}
                          >
                            {middleTruncated(file.path)}
                          </UI.Button>
                        </UI.Inline>
                        <UI.Text variant="caption">{line(file)}</UI.Text>
                      </UI.Stack>
                      {opened === file.path
                        ? <SkillFileView versionId={active.id} file={file} />
                        : null}
                    </UI.Stack>
                  </div>
                ))}
              </UI.Stack>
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
            <UI.DescriptionItem
              title={translate("library.skill.files.license")}
              description={files.license}
            />
          )}
      </UI.DescriptionList>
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
    <UI.Stack gap="tight" data-testid="skill-draft-row">
      <UI.Text variant="strong">
        {draft.data.baseRevision === null
          ? translate("library.skills.editor.draftNew")
          : translate("library.skills.editor.draftBased", {
            number: draft.data.baseRevision,
          })}
      </UI.Text>
    </UI.Stack>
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
            <UI.Skeleton shape="row" />
          </LoadingArea>
        )
        : ordered.length === 0
        ? (
          <UI.Text variant="muted">
            {translate("library.skill.versions.empty")}
          </UI.Text>
        )
        : (
          <UI.Stack
            aria-label={translate("library.skill.versions.title")}
            gap="compact"
            role="list"
          >
            {ordered.map((version) => (
              <div
                data-version={version.id}
                key={version.id}
                role="listitem"
                tabIndex={-1}
              >
                <UI.Stack gap="compact">
                  <UI.Stack gap="none">
                    <UI.Inline gap="compact">
                      <UI.Text>
                        {version.label === null
                          ? translate("library.skills.version", {
                            number: version.revision,
                          })
                          : translate("library.skill.versions.labelled", {
                            number: version.revision,
                            label: version.label,
                          })}
                      </UI.Text>
                      {version.id === skill.activeVersionId
                        ? (
                          <UI.Badge tone="success">
                            {translate("library.skill.versions.inUse")}
                          </UI.Badge>
                        )
                        : null}
                    </UI.Inline>
                    <UI.Text variant="caption">
                      {translate("library.skill.versions.meta", {
                        status: words(versionStatusWords(version.status)),
                        date: when(version.publishedAt ?? version.createdAt),
                        fingerprint: fingerprint(version.digest),
                      })}
                    </UI.Text>
                  </UI.Stack>
                  {canChange && version.status === "published" &&
                      version.id !== skill.activeVersionId
                    ? <SkillUseVersion skill={skill} version={version} />
                    : null}
                </UI.Stack>
              </div>
            ))}
          </UI.Stack>
        )}
      {versions.hasNextPage && !versions.isError
        ? (
          <UI.Button
            loading={versions.isFetchingNextPage}
            onClick={() => void versions.fetchNextPage()}
            variant="secondary"
          >
            {translate("library.skill.more")}
          </UI.Button>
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
      <UI.DescriptionItem
        title={kind === "agents" &&
            behind.length >= 2
          ? (
            <UI.Inline gap="compact">
              <span>{label}</span>
              <UI.Button
                onClick={() => ask(behind)}
                variant="text"
              >
                {translate("library.skill.usedBy.updateAll", {
                  count: behind.length,
                  version: given,
                })}
              </UI.Button>
            </UI.Inline>
          )
          : label}
        description={
          <UI.Stack aria-label={label} gap="standard" role="list">
            {rows.map((row) => (
              <div key={row.versionId} role="listitem">
                <UI.Inline variant="trailing">
                  <UI.Stack gap="tight">
                    <UI.Text>
                      <UsedByName row={row} />
                    </UI.Text>
                    <UI.Text variant="muted">{detailOf(row)}</UI.Text>
                  </UI.Stack>
                  {behind.includes(row)
                    ? (
                      <UI.Button
                        aria-label={translate(
                          "library.skill.usedBy.updateNamed",
                          { name: row.definitionName },
                        )}
                        onClick={() => ask([row])}
                        variant="secondary"
                      >
                        {translate("library.skill.usedBy.update")}
                      </UI.Button>
                    )
                    : null}
                </UI.Inline>
              </div>
            ))}
            {kind === "workflows" && workflowBehind
              ? (
                <UI.Text variant="muted">
                  {translate("library.skill.usedBy.workflowsBehind")}
                </UI.Text>
              )
              : null}
          </UI.Stack>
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
            <UI.Skeleton shape="row" />
          </LoadingArea>
        )
        : groups.agents.length === 0 && groups.workflows.length === 0
        ? (
          <UI.Text variant="muted">
            {translate("library.skill.usedBy.empty")}
          </UI.Text>
        )
        : (
          <UI.DescriptionList labels="quiet">
            {group("agents", groups.agents)}
            {group("workflows", groups.workflows)}
          </UI.DescriptionList>
        )}
      {usedBy.hasNextPage && !usedBy.isError
        ? (
          <UI.Button
            loading={usedBy.isFetchingNextPage}
            onClick={() => void usedBy.fetchNextPage()}
            variant="secondary"
          >
            {translate("library.skill.more")}
          </UI.Button>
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
            <UI.Skeleton shape="row" />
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
          <UI.Stack gap="compact">
            <Explained
              text={translate("library.skill.access.shared")}
              label={translate("library.skill.access.helpLabel")}
              help={translate("library.skill.access.help")}
            />
            <UI.Stack
              aria-label={translate("library.skill.access.title")}
              gap="compact"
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
            </UI.Stack>
          </UI.Stack>
        )}
      {shareCopy === null ? null : (
        <UI.Inline>
          <UI.Button variant="quiet" onClick={shareCopy}>
            {translate("library.skill.access.share")}
          </UI.Button>
        </UI.Inline>
      )}
      {grants.hasNextPage && !grants.isError
        ? (
          <UI.Button
            loading={grants.isFetchingNextPage}
            onClick={() => void grants.fetchNextPage()}
            variant="secondary"
          >
            {translate("library.skill.more")}
          </UI.Button>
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
        <UI.Skeleton shape="row" />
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
    return <UI.Text>{translate(words.key, words.values)}</UI.Text>;
  }
  // The reader can open the original: its name is a link to its page. The whole
  // sentence stays one translation; the name is set apart and put back as the link.
  const MARK = "\u2063";
  const [before, after] = translate(words.key, { ...words.values, name: MARK })
    .split(MARK);
  const href = `/library/skills/${skillId}`;
  return (
    <UI.Text>
      {before}
      <UI.Link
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
      </UI.Link>
      {after ?? ""}
    </UI.Text>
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
        <UI.Skeleton shape="row" />
      </LoadingArea>
    );
  }
  const data = source.data;
  const kind = sourceKindWords(data.sourceType);
  if (data.locator.startsWith("bakery://")) {
    return (
      <UI.Stack gap="compact">
        <UI.Text>{translate("library.skill.origin.written")}</UI.Text>
        {data.license === null ? null : (
          <UI.DescriptionList labels="quiet">
            <UI.DescriptionItem
              title={translate("library.skill.origin.license")}
              description={data.license}
            />
          </UI.DescriptionList>
        )}
      </UI.Stack>
    );
  }
  const versionId = skill.activeVersionId;
  const checkable = canChange && versionId !== null &&
    data.sourceType !== "local_bundle";
  const details = (
    <UI.DescriptionList labels="quiet">
      <UI.DescriptionItem
        title={translate("library.skill.origin.kind")}
        description={data.name === null
          ? translate(kind.key)
          : translate("library.skill.origin.kindNamed", {
            kind: translate(kind.key),
            name: data.name,
          })}
      />
      <UI.DescriptionItem
        title={translate("library.skill.origin.address")}
        description={<UI.DataText>{data.locator}</UI.DataText>}
      />
      {data.publisher === null ? null : (
        <UI.DescriptionItem
          title={translate("library.skill.origin.publisher")}
          description={data.publisher}
        />
      )}
      {data.license === null ? null : (
        <UI.DescriptionItem
          title={translate("library.skill.origin.license")}
          description={data.license}
        />
      )}
      <UI.DescriptionItem
        title={translate("library.skill.origin.checked")}
        description={data.lastCheckedAt === null
          ? translate("library.skill.origin.neverChecked")
          : new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone,
          }).format(new Date(data.lastCheckedAt))}
      />
    </UI.DescriptionList>
  );
  return checkable
    ? (
      <UI.Stack gap="standard">
        {details}
        <SkillSourceCheckControl
          address={data.locator}
          skill={{ ...skill, activeVersionId: versionId }}
          archive={data.sourceType === "url"}
        />
      </UI.Stack>
    )
    : details;
}

function OriginCard({ skill }: { readonly skill: SkillResponse }) {
  const { translate } = useI18n();
  const origin = skillOrigin(skill);
  return (
    <Card id="skill-origin" title={translate("library.skill.origin.title")}>
      {origin.kind === "written"
        ? <UI.Text>{translate("library.skill.origin.written")}</UI.Text>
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
    <UI.Stack gap="standard">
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
    </UI.Stack>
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
      <UI.PageHeader
        variant="list"
        flush
        heroActions
        title={skill.name}
        actions={actions}
        subtitle={
          <UI.Stack gap="compact">
            {skill.activeRevision === null ? null : (
              <UI.Text variant="muted">
                {translate("library.skill.lead", {
                  number: skill.activeRevision,
                  date: new Intl.DateTimeFormat(locale, {
                    dateStyle: "medium",
                    timeZone,
                  }).format(new Date(skill.updatedAt)),
                })}
              </UI.Text>
            )}
            {skill.description === null || skill.description === ""
              ? null
              : <UI.Text variant="muted">{skill.description}</UI.Text>}
            <UI.Inline gap="compact">
              <UI.Badge>{words(scopeWords(skill.scope))}</UI.Badge>
              <UI.HelpTip
                label={translate("library.skill.scope.helpLabel", {
                  scope: words(scopeWords(skill.scope)),
                })}
              >
                {translate(`library.skill.scope.help.${skill.scope}`, {
                  organization: organizationName,
                })}
              </UI.HelpTip>
              {skill.enabled ? null : (
                <UI.Badge tone="warning">
                  {translate("library.skills.badge.turnedOff")}
                </UI.Badge>
              )}
            </UI.Inline>
            {skill.scope === "organization" && canChange === false
              ? (
                <UI.Text variant="muted">
                  {translate("library.skill.organizationReadOnly")}
                </UI.Text>
              )
              : null}
          </UI.Stack>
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
      <UI.Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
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
    <UI.PageHeader
      variant="list"
      flush
      title={translate("library.skill.back")}
    />
  );
  const back = () =>
    void navigate(leaveDeadEnd({ to: "/library", search: { tab: "skills" } }));

  if (wellFormed && read.isPending) {
    return (
      <>
        {breadcrumbs}
        <UI.SettingsContent data-testid="skill-page" variant="wide">
          {heading}
          <LoadingArea page>
            <UI.Stack gap="standard" aria-busy="true">
              <UI.Text variant="muted" role="status">
                {translate("library.skill.loading")}
              </UI.Text>
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </LoadingArea>
        </UI.SettingsContent>
      </>
    );
  }
  if (read.isError || skill === undefined) {
    const refused = read.isError && refuses(read.error);
    const missing = !refused && skillReadNotFound(skillId, read.error);
    const offline = asyncKindForError(read.error) === "offline";
    return (
      <>
        {breadcrumbs}
        <UI.SettingsContent data-testid="skill-page" variant="wide">
          {heading}
          {refused
            ? <NoAccess page={translate("library.title")} />
            : missing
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
        </UI.SettingsContent>
      </>
    );
  }

  return (
    <>
      {breadcrumbs}
      <UI.SettingsContent data-testid="skill-page" variant="wide">
        <SkillToast />
        <SkillView key={skill.id} skill={skill} />
      </UI.SettingsContent>
    </>
  );
}
