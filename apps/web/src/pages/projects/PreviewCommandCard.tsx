import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { RepositoryResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { repositoryPreviewCommandQueryOptions } from "../../api/query.ts";
import { isNetworkFailure } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import { PreviewCommandSheet } from "./PreviewCommandSheet.tsx";
import { PreviewCommandToast } from "./PreviewCommandToast.tsx";
import {
  type DefaultRead,
  defaultReadOf,
  effectiveCommandOf,
  loadStateOf,
} from "./preview-command-state.ts";

import { useRepositoryPreviewCommand } from "./use-repository-preview-command.ts";

const NONE_MESSAGE: Readonly<Record<DefaultRead, string>> = {
  read: "projects.repository.preview.none",
  unreadable: "projects.repository.preview.noneUnreadable",
  unseen: "projects.repository.preview.noneUnseen",
};

export const PREVIEW_COMMAND_CARD = "repository-preview-command";

export function PreviewCommandCard(
  { repository, canManage }: Readonly<{
    repository: RepositoryResponse;
    canManage: boolean;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const query = useQuery({
    ...repositoryPreviewCommandQueryOptions(api, scope, repository.id),
    enabled: scope.organizationId !== null,
  });
  const writes = useRepositoryPreviewCommand(repository.id);
  const archived = repository.archivedAt !== null;
  const editable = canManage && !archived;
  const disconnected = useOffline();
  const state = loadStateOf(query);
  const saved = query.data;

  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = () => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    focusAfterPaint(() => opener.current);
  };

  const date = (value: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      day: "numeric",
      month: "short",
      timeZone,
    }).format(new Date(value));

  const detail = saved === undefined
    ? null
    : saved.commandSource === "default"
    ? translate("projects.repository.preview.defaultFrom" as never, {
      file: saved.defaultSource ?? "package.json",
    })
    : saved.commandSource === "custom" && saved.updatedAt !== null
    ? translate(
      (saved.updatedByName === null
        ? "projects.repository.preview.customOn"
        : "projects.repository.preview.customBy") as never,
      { name: saved.updatedByName ?? "", date: date(saved.updatedAt) },
    )
    : null;

  const useDefault = () => {
    if (saved === undefined) return;
    void writes.save({ command: null, port: saved.port }, saved.version);
  };

  const noCommand = saved?.commandSource === "none";
  const defaultRead = saved === undefined ? "read" : defaultReadOf(saved);
  const phone = useShellViewport() === "phone";
  const changeActions = editable && saved !== undefined && !noCommand
    ? (
      <UI.Inline gap="spacious" variant="stack">
        <UI.Button variant="secondary" onClick={show}>
          {translate("projects.repository.preview.change" as never)}
        </UI.Button>
        {saved.commandSource === "custom" && saved.defaultCommand !== null
          ? (
            <UI.Button
              variant="secondary"
              disabled={writes.pending}
              onClick={useDefault}
            >
              {translate("projects.repository.preview.useDefault" as never, {
                command: saved.defaultCommand,
              })}
            </UI.Button>
          )
          : null}
      </UI.Inline>
    )
    : undefined;
  return (
    <>
      <UI.ListSection
        flush
        data-testid={PREVIEW_COMMAND_CARD}
        title={translate("projects.repository.preview.title" as never)}
        description={translate("projects.repository.preview.intro" as never)}
        variant="list"
        actions={phone ? undefined : changeActions}
      >
        {state === "loading"
          ? (
            <LoadingArea>
              <UI.Stack
                aria-busy="true"
                aria-label={translate(
                  "projects.repository.preview.loading" as never,
                )}
                data-testid="preview-command-loading"
                gap="compact"
                role="status"
              >
                <UI.Skeleton shape="row" />
              </UI.Stack>
            </LoadingArea>
          )
          : saved === undefined &&
              (disconnected || isNetworkFailure(query.error))
          ? <OfflineRead />
          : state === "error" || saved === undefined
          ? (
            <UI.InlineNotice tone="error" role="alert">
              {translate("projects.repository.preview.error" as never)}{" "}
              <UI.Button variant="text" onClick={() => void query.refetch()}>
                {translate("projects.repository.preview.retry" as never)}
              </UI.Button>
            </UI.InlineNotice>
          )
          : (
            <UI.Stack gap="compact">
              {noCommand
                ? (
                  <UI.Text variant="muted" data-testid="preview-command-none">
                    {translate(NONE_MESSAGE[defaultRead] as never)}
                  </UI.Text>
                )
                : (
                  <UI.StackedRow
                    flush
                    data-testid="preview-command-row"
                    title={
                      <UI.DataText variant="code" state="wrapped">
                        {effectiveCommandOf(saved)}
                      </UI.DataText>
                    }
                    titleLines="wrap"
                    status={saved.commandSource === "default"
                      ? (
                        <UI.Badge tone="neutral">
                          {translate(
                            "projects.repository.preview.default" as never,
                          )}
                        </UI.Badge>
                      )
                      : undefined}
                  >
                    {detail === null
                      ? null
                      : <UI.Text variant="muted">{detail}</UI.Text>}
                    <UI.Text variant="muted" data-testid="preview-command-port">
                      {saved.port === null
                        ? translate(
                          "projects.repository.preview.port.auto" as never,
                        )
                        : translate(
                          "projects.repository.preview.port.set" as never,
                          {
                            port: String(saved.port),
                          },
                        )}
                    </UI.Text>
                  </UI.StackedRow>
                )}
              {phone ? changeActions : null}
              {defaultRead !== "unreadable" ? null : (
                <UI.InlineNotice
                  tone="information"
                  data-testid="preview-command-unreadable"
                >
                  {translate("projects.repository.preview.unreadable" as never)}
                </UI.InlineNotice>
              )}
              {writes.failure === null
                ? null
                : (
                  <UI.InlineNotice role="alert" tone="error">
                    {translate(
                      `projects.repository.preview.failure.${writes.failure}` as never,
                    )}
                  </UI.InlineNotice>
                )}
              {editable
                ? (noCommand
                  ? (
                    <UI.Inline gap="compact">
                      <UI.Button variant="primary" onClick={show}>
                        {translate(
                          "projects.repository.preview.setCommand" as never,
                        )}
                      </UI.Button>
                    </UI.Inline>
                  )
                  : null)
                : (
                  <UI.Text variant="muted" data-testid="preview-command-note">
                    {translate(
                      (archived
                        ? "projects.repository.preview.archived"
                        : "projects.repository.preview.adminOnly") as never,
                    )}
                  </UI.Text>
                )}
            </UI.Stack>
          )}
      </UI.ListSection>
      {open && saved !== undefined
        ? (
          <PreviewCommandSheet
            repository={repository}
            saved={saved}
            onReload={async () => (await query.refetch()).data}
            onClose={close}
            onReset={setNotice}
          />
        )
        : null}
      <PreviewCommandToast
        message={notice}
        onDismiss={() => setNotice(null)}
      />
    </>
  );
}
