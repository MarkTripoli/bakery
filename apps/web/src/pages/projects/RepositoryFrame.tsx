import { type ReactNode, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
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
        <InlineLink
          className="inline-flex items-center gap-1 text-foreground no-underline"
          href={PROJECTS_HOME}
          onClick={(event) => {
            event.preventDefault();
            void navigate({ to: PROJECTS_HOME });
          }}
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          {translate("projects.list.title" as never)}
        </InlineLink>
      </ShellSlot>
      <ShellSlot name="breadcrumbs">
        <Breadcrumbs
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
  const menuTrigger = useRef<HTMLButtonElement | null>(null);

  const title = current === undefined
    ? translate("projects.repository.breadcrumb" as never)
    : `${current.owner}/${current.name}`;
  const archived = current !== undefined && current.archivedAt !== null;
  const setup = current === undefined ? null : setupBadge(current);
  const closeDialog = (close: (open: boolean) => void) => {
    close(false);
    focusAfterPaint(() => opener.current);
  };

  const menuItems = [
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
  ];
  const choose = (id: string) => {
    const trigger = menuTrigger.current;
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
  };

  const actions = current === undefined
    ? null
    : (
      <div
        className="flex flex-wrap items-center gap-2"
        data-trailing-popover={phone ? "start" : ""}
      >
        <Button asChild variant="outline">
          <a
            href={`https://github.com/${current.owner}/${current.name}`}
            target="_blank"
            rel="noreferrer"
          >
            {translate("projects.repository.openExternal" as never)}
            <span className="sr-only">
              {translate("projects.repository.openExternal.newTab" as never)}
            </span>
          </a>
        </Button>
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger asChild>
            <Button type="button" ref={menuTrigger} variant="outline">
              {translate("projects.repository.more" as never)}
              <span className="sr-only">
                {translate("projects.repository.moreAbout" as never, {
                  name: title,
                })}
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align={phone ? "start" : "end"}
            aria-label={translate("projects.repository.moreNamed" as never, {
            name: title,
          })}
            className="w-auto min-w-48 p-1"
          >
            <ul className="flex flex-col">
              {menuItems.map((item) => (
                <li key={item.id}>
                  <Button type="button"
                    variant="ghost"
                    className="w-full justify-start"
                    onClick={() => choose(item.id)}
                  >
                    {item.label}
                  </Button>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      </div>
    );

  const subtitle = (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {translate(
          (application.data === undefined
            ? "projects.repository.subtitle.branch"
            : "projects.repository.subtitle") as never,
          {
            application: application.data?.name ?? "",
            branch: current?.defaultBranch ?? "",
          },
        )}
      </p>
      {setup === null && status === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {setup !== null
            ? (
              <Badge variant="secondary">
                {translate(`projects.list.badge.${setup}` as never)}
              </Badge>
            )
            : status}
        </div>
      )}
    </div>
  );

  return (
    <>
      <RepositoryBreadcrumbs name={current === undefined ? undefined : title} />
      <SettingsContent data-testid={testId} variant="wide">
        <PageHeader
          variant="list"
          flush
          heroActions
          title={title}
          subtitle={current === undefined ? undefined : subtitle}
          actions={actions}
        />
        {saved
          ? (
            <ArtifactNotice tone="success">
              {translate("projects.repository.edit.saved" as never)}
            </ArtifactNotice>
          )
          : null}
        <Tabs
          value={tab}
          onValueChange={(id) =>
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
        >
          <TabsList
            aria-label={translate("projects.repository.tabs.label" as never)}
            variant="line"
          >
            <TabsTrigger value="overview">
              {translate("projects.repository.tabs.overview" as never)}
            </TabsTrigger>
            <TabsTrigger value="rules">
              {translate("projects.repository.rules" as never)}
            </TabsTrigger>
          </TabsList>
          <TabsContent className="flex min-w-0 flex-col gap-4" value={tab}>
            {children}
          </TabsContent>
        </Tabs>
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
            <ArtifactAlertDialog
              open
              onOpenChange={(open) => {
                if (!open) closeDialog(setArchiving);
              }}
              busy={archiveChange.pending}
              title={translate(
                "projects.repository.archiveDialog.title" as never,
                { name: title },
              )}
              cancelAction={
                <Button type="button"
                  variant="outline"
                  onClick={() => closeDialog(setArchiving)}
                >
                  {translate("core.actions.cancel" as never)}
                </Button>
              }
              confirmAction={
                <Button type="button"
                  disabled={archiveChange.pending}
                  aria-busy={archiveChange.pending || undefined}
                  onClick={() =>
                    void archiveChange.run(true).then((done) => {
                      if (done) setArchiving(false);
                    })}
                >
                  {translate(
                    "projects.repository.archiveDialog.confirm" as never,
                  )}
                </Button>
              }
            >
              <p>
                {translate("projects.repository.archiveDialog.body" as never)}
              </p>
              <p className="text-muted-foreground">
                {translate(
                  "projects.repository.archiveDialog.restore" as never,
                )}
              </p>
              {archiveChange.failure !== null
                ? (
                  <ArtifactNotice tone="error">
                    {translate(
                      `projects.list.failure.${archiveChange.failure}` as never,
                    )}
                  </ArtifactNotice>
                )
                : null}
            </ArtifactAlertDialog>
          )
          : null}
      </SettingsContent>
    </>
  );
}
