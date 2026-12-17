import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type PaneSize, SidePanel } from "@/components/workflow/side-panel";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
  readonly covered: boolean;
  readonly toast: ReactNode;
  readonly status?: ReactNode;
};

export function panelTitleElement(panelId: string): HTMLElement | null {
  return document.getElementById(panelId)?.querySelector<HTMLElement>(
    "[data-panel-title]",
  ) ?? null;
}

type PanelBody = {
  readonly element: HTMLDivElement;
  lastFocused: HTMLElement | null;
};

function panelBody(): PanelBody {
  const element = document.createElement("div");
  element.className = "flex flex-col gap-4";
  element.dataset.uiRegion = "editor-panel-body";
  const body: PanelBody = { element, lastFocused: null };
  element.addEventListener("focusin", (event) => {
    body.lastFocused = event.target instanceof HTMLElement
      ? event.target
      : null;
  });
  return body;
}

function openerOf(
  panelId: string,
  remembered: HTMLElement | null,
): HTMLElement | null {
  if (remembered?.isConnected) return remembered;
  return document.querySelector<HTMLElement>(
    `[aria-haspopup="dialog"][aria-controls="${CSS.escape(panelId)}"]`,
  );
}

function focusWasDropped(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

function moveBody(body: PanelBody, host: HTMLElement): void {
  if (body.element.parentNode === host) return;
  host.appendChild(body.element);
  const kept = body.lastFocused;
  if (kept !== null && body.element.contains(kept) && focusWasDropped()) {
    kept.focus({ preventScroll: true });
  }
}

function escapeOwnedElsewhere(target: EventTarget | null): boolean {
  return target instanceof Element &&
    target.closest("[data-escape-owner]") !== null;
}

export function EditorSheet(
  {
    children,
    id,
    label,
    modal = true,
    onOpenChange,
    open,
    side,
    status,
    testId,
    title,
  }: {
    readonly children: ReactNode;
    readonly id?: string;
    readonly status?: ReactNode;
    readonly label: string;
    readonly modal?: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly open: boolean;
    readonly side: "right" | "bottom";
    readonly testId?: string;
    readonly title: string;
  },
) {
  const { translate } = useI18n();
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Sheet modal={modal} onOpenChange={onOpenChange} open={open}>
      <SheetContent
        aria-describedby={undefined}
        aria-label={label}
        onCloseAutoFocus={(event) => {
          const target = id === undefined
            ? opener.current?.isConnected ? opener.current : null
            : openerOf(id, opener.current);
          if (target === null) return;
          event.preventDefault();
          target.focus();
        }}
        onOpenAutoFocus={(event) => {
          const active = document.activeElement;
          if (
            event.currentTarget instanceof Element &&
            event.currentTarget.contains(active)
          ) {
            return;
          }
          opener.current = active instanceof HTMLElement ? active : null;
        }}
        onInteractOutside={(event) => {
          if (!modal) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (escapeOwnedElsewhere(event.target)) event.preventDefault();
        }}
        className={side === "right"
          ? "w-full gap-0 overflow-y-auto sm:max-w-md"
          : "max-h-[85dvh] gap-0 overflow-y-auto data-[side=bottom]:data-open:slide-in-from-bottom-0"}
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
                aria-label={translate("library.editor.panel.close")}
                className="pointer-coarse:size-11"
                size="icon-sm"
                type="button"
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
  const sheetShown = !wide && host?.sheetOpen === true;
  const sheetModal = useRef({ shown: false, modal: true });
  if (sheetModal.current.shown !== sheetShown) {
    sheetModal.current = { shown: sheetShown, modal: !host?.covered };
  }
  const [panel] = useState(panelBody);
  const mount = panel.element;
  const place = useCallback((node: HTMLDivElement | null) => {
    if (node !== null) moveBody(panel, node);
  }, [panel]);

  useEffect(() => {
    if (!wide || !latest.current?.focusTitle()) return;
    const panel = document.getElementById(id);
    if (panel?.contains(document.activeElement)) return;
    panelTitleElement(id)?.focus();
  }, [id, title, wide]);

  if (host === null) {
    throw new Error("EditorPanel is rendered outside the editor");
  }

  const body = createPortal(
    <>
      {lead}
      {children}
      {footer}
    </>,
    mount,
  );
  const slot = <div className="contents" ref={place} />;

  if (wide) {
    return (
      <>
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
          {slot}
        </SidePanel>
        {body}
      </>
    );
  }

  return (
    <>
      <EditorSheet
        id={id}
        label={label}
        modal={sheetModal.current.modal}
        onOpenChange={(open) => {
          if (!open) host.onDismiss();
        }}
        open={host.sheetOpen}
        side={host.viewport === "tablet" ? "right" : "bottom"}
        status={host.status}
        testId={testId ?? id}
        title={title}
      >
        {slot}
        {host.sheetOpen ? host.toast : null}
      </EditorSheet>
      {body}
    </>
  );
}
