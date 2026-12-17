import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SessionNowLine } from "@/components/session-now-line";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type SessionNowState =
  | {
    readonly kind: "working";
    readonly toolName?: string;
    readonly since?: string;
    readonly stepName?: string;
    readonly onSelect?: () => void;
  }
  | {
    readonly kind: "waiting";
    readonly stepName?: string;
    readonly onSelect?: () => void;
  }
  | { readonly kind: "failed"; readonly reason?: string }
  | {
    readonly kind: "lost";
    readonly lastUpdate?: string;
    readonly since?: string;
    readonly onTryNow?: () => void;
  }
  | { readonly kind: "idle" };

const TRY_NOW_AFTER_MS = 10_000;
function elapsed(since: string, now: number, locale: string | undefined) {
  const seconds = Math.max(
    0,
    Math.round((now - new Date(since).getTime()) / 1_000),
  );
  const unit = seconds < 60 ? "second" : seconds < 3_600 ? "minute" : "hour";
  const value = unit === "second"
    ? seconds
    : unit === "minute"
    ? Math.floor(seconds / 60)
    : Math.floor(seconds / 3_600);
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "narrow",
  }).format(value);
}
export function SessionNow({ state }: { state: SessionNowState }) {
  const { locale, translate } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const ticking = (state.kind === "working" && state.since !== undefined) ||
    (state.kind === "lost" && state.since !== undefined);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [ticking]);

  switch (state.kind) {
    case "working": {
      const what = state.toolName
        ? translate("session.thread.tool.running", { name: state.toolName })
        : translate("session.thread.now.working");
      return (
        <SessionNowLine
          tone="active"
          edge={state.since === undefined
            ? undefined
            : elapsed(state.since, now, locale)}
          onSelect={state.onSelect}
        >
          {state.stepName
            ? translate("session.thread.now.step", {
              step: state.stepName,
              what,
            })
            : what}
        </SessionNowLine>
      );
    }
    case "waiting": {
      const what = translate("session.thread.now.waiting");
      return (
        <SessionNowLine tone="idle" onSelect={state.onSelect}>
          {state.stepName
            ? translate("session.thread.now.step", {
              step: state.stepName,
              what,
            })
            : what}
        </SessionNowLine>
      );
    }
    case "failed":
      return (
        <SessionNowLine tone="danger" icon="close">
          <strong>{translate("session.thread.now.failed")}</strong>
          {state.reason ? ` ${state.reason}` : null}
        </SessionNowLine>
      );
    case "lost": {
      const canRetry = state.onTryNow !== undefined &&
        (state.since === undefined ||
          now - new Date(state.since).getTime() >= TRY_NOW_AFTER_MS);
      return (
        <SessionNowLine
          tone="warning"
          icon="warning"
          action={canRetry
            ? (
              <Button variant="ghost" size="sm" onClick={state.onTryNow}>
                {translate("session.feed.tryNow")}
              </Button>
            )
            : undefined}
        >
          {state.lastUpdate
            ? translate("session.thread.now.lost", { when: state.lastUpdate })
            : translate("session.feed.disconnected")}
        </SessionNowLine>
      );
    }
    case "idle":
      return null;
  }
}
