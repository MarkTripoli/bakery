import { Fragment, type ReactNode, useEffect } from "react";
import { PanelRightIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  TASK_SIDE_TOOLS,
  TASK_TOOL_ICON,
  TASK_TOOLS,
  type TaskTool,
} from "./tools.ts";

const FIRST_SIDE_TOOL = TASK_SIDE_TOOLS[0];

function typingInField(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable ||
    target.closest("input, textarea, select") !== null;
}

function ToolDivider() {
  return (
    <Separator
      orientation="vertical"
      data-slot="tool-divider"
      className="mx-1 h-5 self-center"
    />
  );
}

export type ToolPanelProps = Readonly<{
  tool: TaskTool | null;
  onTool: (tool: TaskTool) => void;
  onClose: () => void;
  content: (tool: TaskTool) => ReactNode;
}>;

export function ToolPanel({ content, onClose, onTool, tool }: ToolPanelProps) {
  const { translate: t } = useI18n();
  const desktop = useShellViewport() === "desktop";
  useEffect(() => {
    if (!desktop || tool === null) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (typingInField(event.target)) return;
      if (document.querySelector("dialog[open], [role=dialog]")) return;
      onClose();
    };
    globalThis.addEventListener("keydown", close);
    return () => globalThis.removeEventListener("keydown", close);
  }, [desktop, onClose, tool]);
  if (tool === null) return null;
  const tabs = (
    <Tabs
      value={tool}
      onValueChange={(id) => {
        const next = TASK_TOOLS.find((candidate) => candidate === id);
        if (next) onTool(next);
      }}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <div className="flex shrink-0 flex-col border-b">
        <div className="flex min-h-12 items-center gap-2 px-4 pt-2">
          <h2
            data-slot="tool-panel-title"
            className="min-w-0 flex-1 truncate text-sm font-medium"
          >
            {t(`tasks.tools.${tool}.label`)}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 pointer-coarse:size-11"
            aria-label={t("tasks.tools.close")}
            title={t("tasks.tools.close")}
            onClick={onClose}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </div>
        <TabsList
          variant="line"
          aria-label={t("tasks.tools.heading")}
          className="no-scrollbar h-auto w-full min-w-0 justify-between overflow-x-auto px-2"
        >
          {TASK_TOOLS.map((id) => {
            const Icon = TASK_TOOL_ICON[id];
            return (
              <Fragment key={id}>
                {id === FIRST_SIDE_TOOL ? <ToolDivider /> : null}
                <TabsTrigger
                  value={id}
                  title={t(`tasks.tools.${id}.label`)}
                  className="size-10 flex-none p-0 hover:text-foreground/80 data-active:hover:text-foreground pointer-coarse:size-11 dark:hover:text-foreground/80 dark:data-active:hover:text-foreground"
                >
                  <Icon aria-hidden="true" className="size-4.5" />
                  <span className="sr-only">
                    {t(`tasks.tools.${id}.label`)}
                  </span>
                </TabsTrigger>
              </Fragment>
            );
          })}
        </TabsList>
      </div>
      {TASK_TOOLS.map((id) => (
        <TabsContent
          key={id}
          value={id}
          className="min-h-0 flex-1 flex-col overflow-y-auto p-4 duration-200 fade-in-0 data-[state=active]:flex data-[state=active]:animate-in motion-reduce:animate-none"
        >
          {content(id)}
        </TabsContent>
      ))}
    </Tabs>
  );
  if (desktop) {
    return (
      <aside
        aria-label={t("tasks.tools.heading")}
        data-ui-region="tool-panel"
        data-tool={tool}
        className="flex h-full min-h-0 animate-in flex-col bg-background font-sans text-foreground duration-200 fade-in-0 slide-in-from-right-4 motion-reduce:animate-none"
      >
        {tabs}
      </aside>
    );
  }
  return (
    <Sheet
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        aria-describedby={undefined}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (
            document.querySelector(
              '[data-slot="popover-content"], [data-ui-region="answering-agent-picker"]',
            )
          ) event.preventDefault();
        }}
        data-ui-region="tool-panel"
        data-tool={tool}
        className="gap-0 bg-background p-0 font-sans data-[side=right]:w-full data-[side=right]:sm:max-w-none"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{t("tasks.tools.heading")}</SheetTitle>
        </SheetHeader>
        {tabs}
      </SheetContent>
    </Sheet>
  );
}

export function ToolButtons(
  { onTool, tool }: Readonly<{
    tool: TaskTool | null;
    onTool: (tool: TaskTool | null) => void;
  }>,
) {
  const { translate: t } = useI18n();
  const viewport = useShellViewport();
  if (viewport === "desktop" && tool !== null) return null;
  if (viewport === "phone") {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("tasks.tools.heading")}
        title={t("tasks.tools.heading")}
        aria-haspopup="dialog"
        className="pointer-coarse:size-11"
        data-ui-region="tool-buttons"
        onClick={() => onTool(tool ?? TASK_TOOLS[0])}
      >
        <PanelRightIcon aria-hidden="true" />
      </Button>
    );
  }
  return (
    <div
      role="group"
      aria-label={t("tasks.tools.heading")}
      data-ui-region="tool-buttons"
      className="flex items-center gap-0.5"
    >
      {TASK_TOOLS.map((id) => {
        const Icon = TASK_TOOL_ICON[id];
        return (
          <Fragment key={id}>
            {id === FIRST_SIDE_TOOL ? <ToolDivider /> : null}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t(`tasks.tools.${id}.label`)}
              title={t(`tasks.tools.${id}.hint`)}
              aria-pressed={tool === id}
              className="text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground pointer-coarse:size-11"
              onClick={() => onTool(tool === id ? null : id)}
            >
              <Icon aria-hidden="true" />
            </Button>
          </Fragment>
        );
      })}
    </div>
  );
}
