import { type ReactNode, useEffect } from "react";
import {
  FileDiffIcon,
  FileTextIcon,
  type LucideIcon,
  MessageSquareIcon,
  MonitorIcon,
  PanelRightIcon,
  SmartphoneIcon,
  SquareTerminalIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "cn";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { TASK_TOOLS, type TaskTool } from "./tools.ts";

const TOOL_ICON: Readonly<Record<TaskTool, LucideIcon>> = {
  chat: MessageSquareIcon,
  preview: MonitorIcon,
  simulator: SmartphoneIcon,
  changes: FileDiffIcon,
  artifacts: FileTextIcon,
  run: SquareTerminalIcon,
};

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
      <div className="flex min-h-14 shrink-0 items-center gap-2 border-b px-3">
        <TabsList
          variant="line"
          aria-label={t("tasks.tools.heading")}
          className={desktop
            ? "no-scrollbar min-w-0 justify-start overflow-x-auto"
            : "h-auto w-auto min-w-0 flex-1 justify-between"}
        >
          {TASK_TOOLS.map((id) => {
            const Icon = TOOL_ICON[id];
            return (
              <TabsTrigger
                key={id}
                value={id}
                title={desktop ? undefined : t(`tasks.tools.${id}.label`)}
                className={cn(
                  "hover:text-foreground/80 data-active:hover:text-foreground dark:hover:text-foreground/80 dark:data-active:hover:text-foreground",
                  desktop ? "flex-none" : "size-11 flex-none p-0",
                )}
              >
                {desktop
                  ? null
                  : <Icon aria-hidden="true" className="size-5" />}
                <span className={desktop ? undefined : "sr-only"}>
                  {t(`tasks.tools.${id}.label`)}
                </span>
              </TabsTrigger>
            );
          })}
        </TabsList>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto pointer-coarse:size-11"
          aria-label={t("tasks.tools.close")}
          title={t("tasks.tools.close")}
          onClick={onClose}
        >
          <XIcon aria-hidden="true" />
        </Button>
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
              '[data-ui-region="tool-panel"] .ui-popover__content, [data-ui-region="answering-agent-picker"]',
            )
          ) event.preventDefault();
        }}
        data-ui-region="tool-panel"
        data-tool={tool}
        className="gap-0 p-0 font-sans data-[side=right]:w-full data-[side=right]:sm:max-w-none"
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
        const Icon = TOOL_ICON[id];
        return (
          <Button
            key={id}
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
        );
      })}
    </div>
  );
}
