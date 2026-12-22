import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PageFrame } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { PageHero } from "@/components/ui/page-hero";
import {
  EmptyState,
  FailedState,
  LoadingRows,
  NoAccessState,
} from "@/components/ui/list-state";
import { useBakeryApi } from "../api/context.tsx";
import { storageFileAtVersionQueryOptions } from "../api/query.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import { failureStatus } from "../app/async-state.ts";
import { useAccessRefusal } from "../app/no-access.tsx";

export function FileVersionPage({ versionId }: { readonly versionId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const found = useQuery(
    storageFileAtVersionQueryOptions(api, scope, versionId),
  );
  const target = found.data;
  const refuses = useAccessRefusal();
  useEffect(() => {
    if (target === undefined) return;
    const parent = target.file.path.slice(0, target.file.path.lastIndexOf("/"));
    void navigate({
      to: "/files/$",
      params: { _splat: parent.slice(1) },
      search: target.isCurrent
        ? { file: target.file.id }
        : { file: target.file.id, tab: "versions", version: target.revision },
      replace: true,
    });
  }, [target, navigate]);
  return (
    <>
      <ShellActiveNavigation id="files" />
      <PageFrame data-testid="file-version-page">
        <PageHero
          lead={translate("files.description")}
          title={translate("files.title")}
        />
        {found.isError && refuses(found.error)
          ? (
            <div data-testid="no-access">
              <NoAccessState
                body={translate("shell.states.noAccessDescription")}
                title={translate("shell.states.noAccessTitle", {
                  page: translate("files.title"),
                })}
              />
            </div>
          )
          : found.isError && failureStatus(found.error) !== 404
          ? (
            <FailedState
              body={translate("files.errorBody")}
              onRetry={() => void found.refetch()}
              retryLabel={translate("files.retry")}
              title={translate("files.panel.error")}
            />
          )
          : found.isError
          ? (
            <EmptyState
              action={
                <Button
                  onClick={() => void navigate(leaveDeadEnd({ to: "/files" }))}
                  variant="outline"
                >
                  {translate("files.notFound.action")}
                </Button>
              }
              body={translate("files.version.notFound.description")}
              title={translate("files.version.notFound.title")}
            />
          )
          : (
            <LoadingArea page>
              <LoadingRows
                label={translate("files.version.finding")}
                rows={1}
              />
            </LoadingArea>
          )}
      </PageFrame>
    </>
  );
}
