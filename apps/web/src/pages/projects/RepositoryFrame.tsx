import { type ReactNode, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import {
  applicationQueryOptions,
  effectiveAccessQueryOptions,
  repositoryQueryOptions,
} from "../../api/query.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { PROJECTS_HOME } from "../../shell/breadcrumb-paths.ts";
import { settingsCrumb } from "../../shell/settings-crumb.tsx";
import { ShellSlot } from "../../shell/shell-slots.tsx";
import { EditRepositoryDialog } from "./EditRepositoryDialog.tsx";
import { setupBadge } from "./repository-state.ts";
import { TestNameDialog } from "./TestNameDialog.tsx";
import { useArchiveRepository } from "./use-archive-repository.ts";

export type RepositoryTab = "overview" | "rules";

export function RepositoryBreadcrumbs({ name }: { name?: string }) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <>
      <ShellSlot name="back">
        <UI.Link
          variant="quiet"
          href={PROJECTS_HOME}
          onClick={(event) => {
            event.preventDefault();
            void navigate({ to: PROJECTS_HOME });
          }}
        >
          <UI.IconGlyph name="chevron-left" />
          {translate("projects.list.title" as never)}
        </UI.Link>
      </ShellSlot>
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            settingsCrumb(translate("shell.states.settingsTitle")),
            {
              href: PROJECTS_HOME,
              label: translate("projects.list.title" as never),
            },
            {
              label: name ??
                translate("projects.repository.breadcrumb" as never),
            },
          ]}
        />
      </ShellSlot>
    </>
  );
}

export function RepositoryFrame(
  { children, repositoryId, status, tab, testId }: {
    children: ReactNode;
    repositoryId: string;
    status?: ReactNode;
    tab: RepositoryTab;
    testId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const navigate = useNavigate();
  const phone = useShellViewport() === "phone";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const repository = useQuery(repositoryQueryOptions(api, scope, repositoryId));
  const current = repository.data;
  const application = useQuery({
    ...applicationQueryOptions(api, scope, current?.applicationId ?? ""),
    enabled: current !== undefined,
  });
  const archiveChange = useArchiveRepository(current);
  const [menuOpen, setMenuOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  const title = current === undefined
    ? translate("projects.repository.breadcrumb" as never)
    : `${current.owner}/${current.name}`;
  const archived = current !== undefined && current.archivedAt !== null;
  const setup = current === undefined ? null : setupBadge(current);
  const closeDialog = (close: (open: boolean) => void) => {
    close(false);
    focusAfterPaint(() => opener.current);
  };

  const actions = current === undefined
    ? null
    : (
      <UI.Inline gap="compact" data-trailing-popover={phone ? "start" : ""}>
        <UI.Link
          variant="button"
          href={`https://github.com/${current.owner}/${current.name}`}
          target="_blank"
          rel="noreferrer"
        >
          {translate("projects.repository.openExternal" as never)}
          <UI.VisuallyHidden>
            {translate("projects.repository.openExternal.newTab" as never)}
          </UI.VisuallyHidden>
        </UI.Link>
        <UI.Popover
          label={translate("projects.repository.moreNamed" as never, {
            name: title,
          })}
          variant="interactive"
          open={menuOpen}
          onOpenChange={setMenuOpen}
          triggerAppearance="toolbar"
          trigger={
            <>
              {translate("projects.repository.more" as never)}
              <UI.VisuallyHidden>
                {translate("projects.repository.moreAbout" as never, {
                  name: title,
                })}
              </UI.VisuallyHidden>
            </>
          }
        >
          <UI.Menu
            aria-label={translate("projects.repository.moreNamed" as never, {
              name: title,
            })}
            items={[
              ...(canManage && !archived
                ? [{
                  id: "edit",
                  label: translate("projects.repository.edit.menu" as never),
                }]
                : []),
              {
                id: "test",
                label: translate("projects.repository.test.menu" as never),
              },
              ...(canManage
                ? [{
                  id: archived ? "restore" : "archive",
                  label: translate(
                    (archived
                      ? "projects.repository.restore"
                      : "projects.repository.archive") as never,
                  ),
                }]
                : []),
            ]}
            onSelect={(id) => {
              const trigger = document.querySelector<HTMLElement>(
                `[data-testid="${testId}"] .ui-popover__trigger`,
              );
              setMenuOpen(false);
              if (id === "edit") {
                opener.current = trigger;
                setSaved(false);
                setEditing(true);
              } else if (id === "test") {
                opener.current = trigger;
                setTesting(true);
              } else if (id === "archive") {
                opener.current = trigger;
                archiveChange.clearFailure();
                setArchiving(true);
              } else if (id === "restore") {
                void archiveChange.run(false);
              }
            }}
          />
        </UI.Popover>
      </UI.Inline>
    );

  const subtitle = (
    <UI.Stack gap="compact">
      <UI.Text variant="muted">
        {translate(
          (application.data === undefined
            ? "projects.repository.subtitle.branch"
            : "projects.repository.subtitle") as never,
          {
            application: application.data?.name ?? "",
            branch: current?.defaultBranch ?? "",
          },
        )}
      </UI.Text>
      {setup === null && status === undefined ? null : (
        <UI.Inline gap="compact">
          {setup !== null
            ? (
              <UI.Badge tone="neutral">
                {translate(`projects.list.badge.${setup}` as never)}
              </UI.Badge>
            )
            : status}
        </UI.Inline>
      )}
    </UI.Stack>
  );

  return (
    <>
      <RepositoryBreadcrumbs name={current === undefined ? undefined : title} />
      <UI.SettingsContent data-testid={testId} variant="wide">
        <UI.PageHeader
          variant="list"
          flush
          heroActions
          title={title}
          subtitle={current === undefined ? undefined : subtitle}
          actions={actions}
        />
        {saved
          ? (
            <UI.InlineNotice tone="success" role="status">
              {translate("projects.repository.edit.saved" as never)}
            </UI.InlineNotice>
          )
          : null}
        <UI.Tabs
          aria-label={translate("projects.repository.tabs.label" as never)}
          variant="route"
          selectedId={tab}
          onSelect={(id) =>
            void navigate(
              id === "rules"
                ? {
                  to: "/projects/repositories/$repositoryId/rules",
                  params: { repositoryId },
                }
                : {
                  to: "/projects/repositories/$repositoryId",
                  params: { repositoryId },
                  search: { check: undefined, settings: undefined },
                },
            )}
          tabs={[
            {
              id: "overview",
              label: translate("projects.repository.tabs.overview" as never),
              content: tab === "overview" ? children : null,
            },
            {
              id: "rules",
              label: translate("projects.repository.rules" as never),
              content: tab === "rules" ? children : null,
            },
          ]}
        />
        {current !== undefined && testing
          ? (
            <TestNameDialog
              repository={current}
              onClose={() => closeDialog(setTesting)}
            />
          )
          : null}
        {current !== undefined && editing
          ? (
            <EditRepositoryDialog
              repository={current}
              onClose={() => closeDialog(setEditing)}
              onSaved={() => {
                setSaved(true);
                closeDialog(setEditing);
              }}
            />
          )
          : null}
        {archiving
          ? (
            <UI.AlertDialog
              open
              onOpenChange={(open) => {
                if (!open) closeDialog(setArchiving);
              }}
              state={archiveChange.pending ? "confirming" : "open"}
              title={translate(
                "projects.repository.archiveDialog.title" as never,
                { name: title },
              )}
              cancelAction={
                <UI.Button
                  variant="secondary"
                  onClick={() => closeDialog(setArchiving)}
                >
                  {translate("core.actions.cancel" as never)}
                </UI.Button>
              }
              confirmAction={
                <UI.Button
                  variant="primary"
                  disabled={archiveChange.pending}
                  onClick={() =>
                    void archiveChange.run(true).then((done) => {
                      if (done) setArchiving(false);
                    })}
                >
                  {translate(
                    "projects.repository.archiveDialog.confirm" as never,
                  )}
                </UI.Button>
              }
            >
              <UI.Stack gap="compact">
                <UI.Text>
                  {translate("projects.repository.archiveDialog.body" as never)}
                </UI.Text>
                <UI.Text variant="muted">
                  {translate(
                    "projects.repository.archiveDialog.restore" as never,
                  )}
                </UI.Text>
                {archiveChange.failure !== null
                  ? (
                    <UI.InlineNotice tone="error">
                      {translate(
                        `projects.list.failure.${archiveChange.failure}` as never,
                      )}
                    </UI.InlineNotice>
                  )
                  : null}
              </UI.Stack>
            </UI.AlertDialog>
          )
          : null}
      </UI.SettingsContent>
    </>
  );
}
