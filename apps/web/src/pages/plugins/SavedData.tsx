import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DataText, Notice, Panel } from "@/components/page-layout";
import { HelpTip } from "@/components/help-tip";
import { LoadingRows } from "@/components/states";
import type { SavedDataItem, SavedDataPage } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  pluginSavedDataQueryOptions,
  SAVED_DATA_PAGE,
} from "../../api/query.ts";
import { isForbiddenFailure } from "../../app/async-state.ts";
import { useCursorPages } from "../../app/cursor-pages/useCursorPages.ts";
import { formatBytes } from "../../app/plugins.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function SavedData(
  { installId, name, phone }: {
    readonly installId: string;
    readonly name: string;
    readonly phone: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { locale, timeZone, translate } = useI18n();
  const first = useQuery(pluginSavedDataQueryOptions(api, scope, installId));
  const pages = useCursorPages<SavedDataItem>(
    first,
    installId,
    async (cursor): Promise<SavedDataPage> => {
      const result = await api.plugins.savedData({
        organizationId: scope.organizationId as string,
        installId,
        cursor,
        limit: SAVED_DATA_PAGE,
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
  );
  const when = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(value));
  const size = (item: SavedDataItem) => formatBytes(item.sizeBytes, locale);

  const panel = (body: ReactNode) => (
    <Panel
      title={translate("settings.plugins.saved.heading")}
      action={
        <HelpTip label={translate("settings.plugins.saved.heading")}>
          {translate("settings.plugins.saved.help")}
        </HelpTip>
      }
    >
      {body}
    </Panel>
  );

  if (first.isPending) {
    return (
      <div className="flex flex-col gap-4" data-testid="plugin-saved">
        {panel(
          <LoadingRows
            label={translate("settings.plugins.saved.loading")}
            rows={3}
          />,
        )}
      </div>
    );
  }
  if (first.isError) {
    return (
      <div className="flex flex-col gap-4" data-testid="plugin-saved">
        {panel(
          isForbiddenFailure(first.error)
            ? (
              <p className="text-sm text-muted-foreground">
                {translate("settings.plugins.saved.forbidden")}
              </p>
            )
            : (
              <Notice
                tone="error"
                role="alert"
                action={
                  <Button
                    variant="outline"
                    className="pointer-coarse:h-11"
                    onClick={() => void first.refetch()}
                  >
                    {translate("settings.plugins.saved.retry")}
                  </Button>
                }
              >
                <p>{translate("settings.plugins.saved.failed")}</p>
              </Notice>
            ),
        )}
      </div>
    );
  }

  const items = pages.items;
  const total = items.reduce((sum, item) => sum + item.sizeBytes, 0);
  if (items.length === 0) {
    return (
      <div className="flex flex-col gap-4" data-testid="plugin-saved">
        {panel(
          <p className="text-sm text-muted-foreground">
            {translate("settings.plugins.saved.none")}
          </p>,
        )}
      </div>
    );
  }
  const list = phone
    ? (
      <div
        className="flex flex-col divide-y"
        role="list"
        aria-label={translate("settings.plugins.saved.heading")}
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="listitem"
            className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0"
          >
            <DataText>{item.key}</DataText>
            <p className="text-xs text-muted-foreground">
              {translate("settings.plugins.saved.rowLine", {
                group: item.namespace,
                size: size(item),
                when: when(item.updatedAt),
              })}
            </p>
          </div>
        ))}
      </div>
    )
    : (
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">
          {translate("settings.plugins.saved.heading")}
        </caption>
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th scope="col" className="w-[20%] py-2 pr-4 font-medium">
              {translate("settings.plugins.saved.group")}
            </th>
            <th scope="col" className="w-[40%] py-2 pr-4 font-medium">
              {translate("settings.plugins.saved.name")}
            </th>
            <th scope="col" className="w-[15%] py-2 pr-4 font-medium">
              {translate("settings.plugins.saved.size")}
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              {translate("settings.plugins.saved.lastSaved")}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {items.map((item) => (
            <tr key={item.id}>
              <td className="py-2 pr-4 align-middle">{item.namespace}</td>
              <td className="py-2 pr-4 align-middle">
                <DataText>{item.key}</DataText>
              </td>
              <td className="py-2 pr-4 align-middle">{size(item)}</td>
              <td className="py-2 text-right align-middle">
                {when(item.updatedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <div className="flex flex-col gap-2" data-testid="plugin-saved">
      {panel(list)}
      <p className="text-sm text-muted-foreground">
        {pages.hasNext
          ? translate("settings.plugins.saved.captionMore", {
            count: items.length,
            total: formatBytes(total, locale),
            name,
          })
          : items.length === 1
          ? translate("settings.plugins.saved.caption.one", {
            total: formatBytes(total, locale),
            name,
          })
          : translate("settings.plugins.saved.caption", {
            count: items.length,
            total: formatBytes(total, locale),
            name,
          })}
      </p>
      {pages.moreError
        ? (
          <Notice tone="error" role="alert">
            {translate("settings.plugins.saved.moreFailed")}
          </Notice>
        )
        : null}
      {pages.hasNext
        ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              disabled={pages.loadingMore}
              onClick={pages.moreError ? pages.retryMore : pages.loadMore}
            >
              {translate("settings.plugins.saved.showMore")}
            </Button>
          </div>
        )
        : null}
    </div>
  );
}
