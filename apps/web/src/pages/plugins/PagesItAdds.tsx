import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/page-layout";
import type { PluginPageEntry } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function PagesItAdds(
  { installId, on, pages, phone }: {
    readonly installId: string;
    readonly on: boolean;
    readonly pages: readonly PluginPageEntry[];
    readonly phone: boolean;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const open = (page: PluginPageEntry) => (
    <Button
      aria-label={translate("settings.plugins.pages.openLabel", {
        title: page.title,
      })}
      className="pointer-coarse:h-11"
      onClick={() =>
        void navigate({ to: `/plugins/${installId}/${page.pageId}` })}
      variant="outline"
    >
      {translate("settings.plugins.pages.open")}
    </Button>
  );
  const listed = on && pages.length > 0;
  const rows = phone
    ? (
      <div
        className="flex flex-col divide-y"
        role="list"
        aria-label={translate("settings.plugins.pages.title")}
      >
        {pages.map((page) => (
          <div
            key={page.pageId}
            role="listitem"
            className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
          >
            <span className="min-w-0 text-sm font-medium break-words">
              {page.title}
            </span>
            {open(page)}
          </div>
        ))}
      </div>
    )
    : (
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">
          {translate("settings.plugins.pages.title")}
        </caption>
        <thead className="sr-only">
          <tr>
            <th scope="col" className="w-[70%]">
              {translate("settings.plugins.pages.column")}
            </th>
            <th scope="col">{translate("settings.plugins.column.action")}</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {pages.map((page) => (
            <tr key={page.pageId}>
              <td className="w-[70%] py-3 pr-4 align-middle">{page.title}</td>
              <td className="py-3 text-right align-middle">{open(page)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <div data-testid="plugin-pages" className="flex flex-col gap-2">
      <Panel title={translate("settings.plugins.pages.title")}>
        {!on
          ? (
            <p className="text-sm text-muted-foreground">
              {translate("settings.plugins.pages.hidden")}
            </p>
          )
          : pages.length === 0
          ? (
            <p className="text-sm">
              {translate("settings.plugins.pages.none")}
            </p>
          )
          : rows}
      </Panel>
      {listed
        ? (
          <p className="text-sm text-muted-foreground">
            {translate("settings.plugins.pages.help")}
          </p>
        )
        : null}
    </div>
  );
}
