import { createContext, type ReactNode, useContext } from "react";
import {
  ArrowLeftIcon,
  DownloadIcon,
  ExternalLinkIcon,
  Maximize2Icon,
  Minimize2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export const PanelWide = createContext<
  Readonly<{ wide: boolean; toggle: () => void }> | null
>(null);

export type PanelDetailProps = Readonly<{
  title: string;
  onBack: () => void;
  fullPage: Readonly<{ href: string; newTab?: boolean }>;
  onDownload?: () => void;
  children: ReactNode;
}>;

export function PanelDetail(
  { children, fullPage, onBack, onDownload, title }: PanelDetailProps,
) {
  const { translate: t } = useI18n();
  const width = useContext(PanelWide);
  const desktop = useShellViewport() === "desktop";
  return (
    <section
      data-ui-region="panel-detail"
      aria-label={title}
      className="flex min-h-0 flex-1 flex-col gap-3"
    >
      <div className="flex min-h-11 items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 pointer-coarse:size-11"
          aria-label={t("tasks.tools.detail.back")}
          title={t("tasks.tools.detail.back")}
          onClick={onBack}
        >
          <ArrowLeftIcon aria-hidden="true" />
        </Button>
        <h3
          data-slot="panel-detail-title"
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={title}
        >
          {title}
        </h3>
        {onDownload
          ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0 pointer-coarse:size-11"
              aria-label={t("tasks.tools.detail.download")}
              title={t("tasks.tools.detail.download")}
              onClick={onDownload}
            >
              <DownloadIcon aria-hidden="true" />
            </Button>
          )
          : null}
        {desktop && width !== null
          ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              aria-pressed={width.wide}
              aria-label={t(
                width.wide
                  ? "tasks.tools.detail.narrow"
                  : "tasks.tools.detail.widen",
              )}
              title={t(
                width.wide
                  ? "tasks.tools.detail.narrow"
                  : "tasks.tools.detail.widen",
              )}
              onClick={width.toggle}
            >
              {width.wide
                ? <Minimize2Icon aria-hidden="true" />
                : <Maximize2Icon aria-hidden="true" />}
            </Button>
          )
          : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      <Button
        asChild
        variant="outline"
        size="sm"
        className="self-start pointer-coarse:h-11"
      >
        <a
          href={fullPage.href}
          data-slot="open-full-page"
          {...(fullPage.newTab
            ? { target: "_blank", rel: "noopener noreferrer" }
            : {})}
        >
          {fullPage.newTab
            ? t("tasks.tools.detail.openNewTab")
            : t("tasks.tools.detail.openFullPage")}
          <ExternalLinkIcon aria-hidden="true" />
        </a>
      </Button>
    </section>
  );
}
