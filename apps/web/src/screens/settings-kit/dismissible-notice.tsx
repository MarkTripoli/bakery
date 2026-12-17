import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { XIcon } from "lucide-react";
import { Notice, type NoticeTone } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";

const AUTO_DISMISS_MS = 6000;

export function DismissibleNotice(
  {
    tone = "success",
    dismissLabel,
    onDismiss,
    autoDismiss = false,
    children,
    ...props
  }:
    & Omit<ComponentProps<typeof Notice>, "tone" | "action" | "children">
    & Readonly<{
      tone?: NoticeTone;
      dismissLabel?: string;
      onDismiss: () => void;
      autoDismiss?: boolean;
      children: ReactNode;
    }>,
) {
  const { translate } = useI18n();
  const [held, setHeld] = useState(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!autoDismiss || held) return;
    const timer = globalThis.setTimeout(
      () => dismiss.current(),
      AUTO_DISMISS_MS,
    );
    return () => globalThis.clearTimeout(timer);
  }, [autoDismiss, held]);
  const hold = autoDismiss
    ? {
      onBlur: () => setHeld(false),
      onFocus: () => setHeld(true),
      onPointerEnter: () => setHeld(true),
      onPointerLeave: () => setHeld(false),
    }
    : {};
  return (
    <Notice
      {...props}
      {...hold}
      action={
        <Button
          aria-label={dismissLabel ?? translate("core.actions.dismiss")}
          onClick={onDismiss}
          className="pointer-coarse:size-11"
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <XIcon aria-hidden="true" />
        </Button>
      }
      tone={tone}
    >
      {children}
    </Notice>
  );
}
