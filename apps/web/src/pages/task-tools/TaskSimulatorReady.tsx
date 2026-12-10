import { useEffect, useId, useRef, useState } from "react";
import * as UI from "@bakery/ui";
import { formatDate } from "@bakery/i18n";
import type { PreviewStartResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { useFrameGrant } from "./use-preview-grant.ts";
import {
  type SimulatorRunFailure,
  screenshotUrlOf,
} from "./task-simulator-state.ts";
import {
  RunFailureNotice,
  useSimulatorMessage,
} from "./TaskSimulatorViews.tsx";

export function SimulatorReady(
  { start, stopping, failure, onStop }: Readonly<{
    start: PreviewStartResponse;
    stopping: boolean;
    failure: { kind: SimulatorRunFailure; action: "start" | "stop" } | null;
    onStop: () => void;
  }>,
) {
  const message = useSimulatorMessage();
  const { locale, timeZone } = useI18n();
  const frameName = `simulator-${useId().replaceAll(":", "")}`;
  const previewId = start.previewId ?? "";
  const [attempt, setAttempt] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [exchanged, setExchanged] = useState(false);
  const [broken, setBroken] = useState(false);
  const [shownAt, setShownAt] = useState<Date | null>(null);
  const [lastShown, setLastShown] = useState<string | null>(null);
  const grant = useFrameGrant(previewId, attempt);
  const grantId = grant.kind === "ready" ? grant.grant.grantId : null;
  const armed = useRef(false);
  useEffect(() => {
    armed.current = grantId !== null;
    setExchanged(false);
  }, [grantId]);
  const device = start.device ?? message("ready.deviceFallback");
  const src = grant.kind === "ready" && exchanged && !broken
    ? screenshotUrlOf(grant.grant.previewUrl, refresh)
    : null;
  const unavailable = grant.kind === "failed" || broken;
  const retry = () => {
    setBroken(false);
    setExchanged(false);
    setAttempt(attempt + 1);
  };
  const status = shownAt === null
    ? message("ready.loading")
    : message("ready.status", {
      time: formatDate(shownAt, locale, { timeZone, timeStyle: "short" }),
    });
  return (
    <UI.Stack gap="compact" data-ui-region="tool-simulator-ready">
      <UI.Inline gap="compact" variant="trailing">
        <UI.Inline gap="compact">
          <UI.IconGlyph name="phone" />
          <UI.Text variant="strong">{device}</UI.Text>
        </UI.Inline>
        <UI.Inline gap="compact">
          <UI.Tooltip content={message("ready.refresh")}>
            <UI.IconButton
              label={message("ready.refresh")}
              variant="compact"
              disabled={stopping || src === null}
              onClick={() => setRefresh(refresh + 1)}
            >
              <UI.IconGlyph name="refresh" />
            </UI.IconButton>
          </UI.Tooltip>
          <UI.Button
            variant="quiet"
            disabled={stopping}
            onClick={onStop}
          >
            {message(stopping ? "stopping" : "stop")}
          </UI.Button>
        </UI.Inline>
      </UI.Inline>
      {unavailable && !stopping ? null : (
        <UI.StatusDot
          tone={stopping ? "neutral" : "success"}
          size="small"
          role="status"
        >
          {stopping ? message("ready.stopping") : status}
        </UI.StatusDot>
      )}
      <RunFailureNotice failure={failure} action="stop" />
      {unavailable
        ? (
          <UI.InlineNotice
            role="alert"
            tone="error"
            action={
              <UI.Button variant="text" onClick={retry}>
                {message("tryAgain")}
              </UI.Button>
            }
          >
            {message("ready.grantFailed")}
          </UI.InlineNotice>
        )
        : null}
      {unavailable && lastShown === null ? null : (
        <UI.DeviceScreen
          fit="container"
          alt={message("ready.frame", { device })}
          src={src ?? lastShown}
          state={stopping || unavailable ? "dimmed" : "default"}
          onLoad={() => {
            setShownAt(new Date());
            setLastShown(src);
          }}
          onError={() => setBroken(true)}
        />
      )}
      <UI.VisuallyHidden aria-hidden="true">
        <UI.PreviewFrame
          name={frameName}
          title={message("ready.exchange")}
          tabIndex={-1}
          onLoad={() => {
            if (armed.current) setExchanged(true);
          }}
        />
      </UI.VisuallyHidden>
      {grant.kind === "ready"
        ? (
          <UI.HandoffForm
            key={grant.grant.grantId}
            action={grant.grant.exchangeUrl}
            fields={{ grant: grant.grant.grant }}
            target={frameName}
            autoSubmit
          />
        )
        : null}
    </UI.Stack>
  );
}
