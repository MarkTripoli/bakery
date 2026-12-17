import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from "react";
import { type PaneSize, SidePanel } from "@/components/workflow/side-panel";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { XIcon } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { ShellViewport } from "../../app/responsive.ts";

export type EditorPanelHost = {
  readonly viewport: ShellViewport;
  readonly size: PaneSize | undefined;
  readonly onSizeChange: (size: PaneSize) => void;
  readonly sheetOpen: boolean;
  readonly onDismiss: () => void;
  readonly needsYou: string | undefined;
  readonly focusTitle: () => boolean;
  readonly toast: ReactNode;
  readonly status?: ReactNode;
};

export function panelTitleElement(panelId: string): HTMLElement | null {
  return document.getElementById(panelId)?.querySelector<HTMLElement>(
    "[data-panel-title]",
  ) ?? null;
}

const SHEET_CLOSE_LABEL = "Close sheet";

export function EditorSheet(
  { children, id, label, onOpenChange, open, side, status, testId, title }: {
    readonly children: ReactNode;
    readonly id?: string;
    readonly status?: ReactNode;
    readonly label: string;
    readonly onOpenChange: (open: boolean) => void;
    readonly open: boolean;
    readonly side: "right" | "bottom";
    readonly testId?: string;
    readonly title: string;
  },
) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        aria-describedby={undefined}
        aria-label={label}
        onCloseAutoFocus={(event) => {
          const target = opener.current;
          if (target === null || !target.isConnected) return;
          event.preventDefault();
          target.focus();
        }}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        }}
        className={side === "right"
          ? "w-full gap-0 overflow-y-auto sm:max-w-md"
          : "max-h-[85dvh] gap-0 overflow-y-auto"}
        data-testid={testId}
        data-ui-component="sheet"
        id={id}
        showCloseButton={false}
        {...{ open }}
        side={side}
      >
        <SheetHeader className="flex-row items-center justify-between gap-2">
          <SheetTitle className="text-base">{title}</SheetTitle>
          <div className="flex items-center gap-2">
            {status}
            <SheetClose asChild>
              <Button
                aria-label={SHEET_CLOSE_LABEL}
                className="pointer-coarse:size-11"
                size="icon-sm"
                variant="ghost"
              >
                <XIcon aria-hidden="true" />
              </Button>
            </SheetClose>
          </div>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

export const EditorPanelContext = createContext<EditorPanelHost | null>(null);

export function EditorPanel(
  { children, footer, hideable = true, id, label, lead, testId, title }: {
    readonly children: ReactNode;
    readonly footer?: ReactNode;
    readonly hideable?: boolean;
    readonly id: string;
    readonly label: string;
    readonly lead?: ReactNode;
    readonly testId?: string;
    readonly title: string;
  },
) {
  const host = useContext(EditorPanelContext);
  const { translate } = useI18n();
  const wide = host?.viewport === "desktop";

  const latest = useRef(host);
  latest.current = host;

  useEffect(() => {
    if (!wide || !latest.current?.focusTitle()) return;
    const panel = document.getElementById(id);
    if (panel?.contains(document.activeElement)) return;
    panelTitleElement(id)?.focus();
  }, [id, title, wide]);

  if (host === null) {
    throw new Error("EditorPanel is rendered outside the editor");
  }

  const body = (
    <div className="flex flex-col gap-4" data-ui-region="editor-panel-body">
      {lead}
      {children}
      {footer}
    </div>
  );

  if (wide) {
    return (
      <SidePanel
        id={id}
        data-hideable={hideable}
        data-testid={testId ?? id}
        heading={
          <h2
            className="text-base font-medium outline-none"
            data-panel-title
            tabIndex={-1}
          >
            {title}
          </h2>
        }
        labels={{
          panel: label,
          resize: translate("library.editor.panel.resize"),
          minimize: translate("library.editor.panel.hide"),
          show: translate("library.editor.panel.show"),
        }}
        {...(host.needsYou === undefined ? {} : { needsYou: host.needsYou })}
        onSizeChange={host.onSizeChange}
        pane="panels"
        {...(host.size === undefined ? {} : {
          size: hideable ? host.size : { ...host.size, minimized: false },
        })}
      >
        {body}
      </SidePanel>
    );
  }

  return (
    <EditorSheet
      label={label}
      onOpenChange={(open) => {
        if (!open) host.onDismiss();
      }}
      open={host.sheetOpen}
      side={host.viewport === "tablet" ? "right" : "bottom"}
      status={host.status}
      testId={testId ?? id}
      id={id}
      title={title}
    >
      {body}
      {host.sheetOpen ? host.toast : null}
    </EditorSheet>
  );
}
