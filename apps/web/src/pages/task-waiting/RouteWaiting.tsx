import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { LoaderCircleIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice as NoticeBox } from "../task-conversation/Notice.tsx";
import { formatDate, formatNumber } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { type PlacedStep, stepTitleAmong } from "../task-timeline.ts";
import { Chooser } from "./Chooser.tsx";
import {
  cardCopy,
  continuedNotice,
  type Offer,
  outcomeUnknown,
  refusalOf,
  type Target,
  whenText,
} from "./model.ts";

type Notice = Readonly<{ tone: "success" | "warning"; text: string }>;

/**
 * The cards for the steps of a run that wait on a model, the chooser that
 * picks another way to run one, and the notice after a choice (#70, slice 2).
 * Bakery never switches by itself: a card only offers the choice, and the
 * choice is sent once against the exact offer the person saw. When the
 * incident closes the offer goes and the card goes with it, without a notice.
 */
export function RouteWaiting(
  { taskId, runId, offers, steps, failed, retrying, onRetry }: {
    readonly taskId: string;
    readonly runId: string;
    /** The offers old enough to show, oldest first. */
    readonly offers: readonly Offer[];
    readonly steps: readonly PlacedStep[];
    /** The run waits on a model, but the choices could not be read. */
    readonly failed: boolean;
    readonly retrying: boolean;
    readonly onRetry: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const phone = useShellViewport() === "phone";
  const { translate: t, locale, timeZone } = useI18n();
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const alive = useRef(true);
  const opener = useRef<HTMLElement | null>(null);
  const pending = useRef<{ signature: string; key: string } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const when = (iso: string) =>
    whenText(
      iso,
      Date.now(),
      (value, options) => formatDate(value, locale, { timeZone, ...options }),
    );
  const money = (value: number) =>
    formatNumber(value, locale, { style: "currency", currency: "USD" });

  const open = offers.find((offer) => offer.runStepId === openStep) ?? null;

  const closeChooser = () => {
    setOpenStep(null);
    setProblem(null);
    pending.current = null;
    // The card's button takes focus back once the chooser is gone.
    const button = opener.current;
    requestAnimationFrame(() => {
      if (button?.isConnected) button.focus();
    });
  };

  // The offer went while the chooser was open and nothing was being sent: what
  // the person was choosing is gone, so the page says so and the chooser goes.
  useEffect(() => {
    if (openStep === null || working || open !== null) return;
    setOpenStep(null);
    setProblem(null);
    pending.current = null;
    setNotice({ tone: "warning", text: t("tasks.waiting.refused.changed") });
    requestAnimationFrame(() =>
      document.getElementById("task-run-heading")?.focus()
    );
  }, [openStep, working, open, t]);

  const refresh = async () => {
    try {
      await cache.invalidateQueries({
        predicate: ({ queryKey: key }) => {
          if (
            key[0] !== "protected" || key[1] !== scope.sessionGeneration ||
            key[2] !== scope.organizationId
          ) return false;
          const input = key[4];
          if (typeof input !== "object" || input === null) return false;
          return ("id" in input && input.id === taskId) ||
            ("taskId" in input && input.taskId === taskId) ||
            ("runId" in input && input.runId === runId);
        },
      });
    } catch {
      // The page keeps what it has; the next read says what changed.
    }
  };

  const submit = async (target: Target) => {
    const organizationId = scope.organizationId;
    if (open === null || working || organizationId === null) return;
    const input = {
      runStepId: open.runStepId,
      incidentId: open.incidentId,
      incidentGeneration: open.incidentGeneration,
      targetRouteId: target.routeId,
      runVersion: open.runVersion,
    };
    // The same choice sent again after a lost answer reuses its key, so it can
    // never be admitted twice.
    const signature = JSON.stringify(input);
    const key = pending.current?.signature === signature
      ? pending.current.key
      : crypto.randomUUID();
    pending.current = { signature, key };
    setWorking(true);
    setProblem(null);
    const result = await api.admitRouteContinuation({
      organizationId,
      runId,
      input,
      idempotencyKey: key,
    });
    if (!alive.current) return;
    setWorking(false);
    if (result.ok) {
      closeChooser();
      setNotice({ tone: "success", text: continuedNotice(t, target) });
      await refresh();
      return;
    }
    // Only a definite answer ends the key; a lost one keeps it for the retry.
    if (!outcomeUnknown(result.error)) pending.current = null;
    const refusal = refusalOf(result.error);
    if (refusal.where === "page") {
      closeChooser();
      setNotice({ tone: "warning", text: t(refusal.key) });
    } else {
      setProblem(t(refusal.key));
    }
    if (refusal.reload) void refresh();
  };

  // Nothing to show is nothing drawn: an empty stack still takes a full gap in
  // the run section.
  if (offers.length === 0 && !failed && notice === null) return null;

  return (
    <div className="flex flex-col gap-3" data-testid="route-waiting">
      {failed && offers.length === 0
        ? (
          <WaitingCard
            action={
              <Button
                data-testid="route-waiting-retry"
                variant="outline"
                className="pointer-coarse:h-11"
                aria-busy={retrying || undefined}
                disabled={retrying}
                onClick={onRetry}
              >
                {retrying && (
                  <LoaderCircleIcon
                    aria-hidden="true"
                    className="animate-spin"
                  />
                )}
                {t("tasks.waiting.chooser.retry")}
              </Button>
            }
            title={t("tasks.waiting.unknownTitle")}
          >
            <p className="text-sm text-foreground/70">
              {t("tasks.waiting.second")}
            </p>
            <p data-testid="route-waiting-load-failed" className="text-sm">
              {t("tasks.waiting.loadFailed")}
            </p>
          </WaitingCard>
        )
        : null}
      {offers.map((offer) => {
        const copy = cardCopy(
          offer,
          t,
          when,
          (key) => stepTitleAmong(t, steps, key),
        );
        const isOpen = openStep === offer.runStepId;
        return (
          <div className="flex flex-col gap-3" key={offer.runStepId}>
            <WaitingCard
              action={copy.button === null ? undefined : (
                <Button
                  aria-expanded={isOpen}
                  data-testid="route-waiting-choose"
                  disabled={working}
                  variant="outline"
                  className="pointer-coarse:h-11"
                  onClick={(event) => {
                    if (isOpen) {
                      closeChooser();
                      return;
                    }
                    opener.current = event.currentTarget;
                    setProblem(null);
                    pending.current = null;
                    setOpenStep(offer.runStepId);
                  }}
                >
                  {isOpen ? t("tasks.waiting.chooseClose") : copy.button}
                </Button>
              )}
              stepKey={offer.stepKey}
              title={copy.title}
            >
              <p className="text-sm">{copy.text}</p>
              <p className="text-sm text-foreground/70">{copy.second}</p>
            </WaitingCard>
            {isOpen && open !== null
              ? (
                <Chooser
                  key={`${open.runStepId}:${open.incidentGeneration}:${open.runVersion}`}
                  money={money}
                  offer={open}
                  stepName={stepTitleAmong(t, steps, open.stepKey)}
                  onContinue={(target) => void submit(target)}
                  onKeep={closeChooser}
                  phone={phone}
                  problem={problem}
                  t={t}
                  working={working}
                />
              )
              : null}
          </div>
        );
      })}
      {notice === null ? null : (
        <NoticeBox
          data-testid="route-waiting-notice"
          tone={notice.tone === "warning" ? "warning" : "information"}
          action={
            <Button
              size="icon-sm"
              variant="ghost"
              className="pointer-coarse:size-11"
              aria-label={t("core.actions.dismiss")}
              onClick={() => setNotice(null)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          }
        >
          {notice.text}
        </NoticeBox>
      )}
    </div>
  );
}

function WaitingCard(
  { title, action, stepKey, children }: Readonly<{
    title: ReactNode;
    action?: ReactNode;
    stepKey?: string;
    children: ReactNode;
  }>,
) {
  return (
    <div
      data-testid="route-waiting-card"
      data-step-key={stepKey}
      data-tone="warning"
      role="status"
      className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-foreground sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 gap-2">
        <TriangleAlertIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
        />
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-sm font-medium">{title}</h3>
          {children}
        </div>
      </div>
      {action === undefined ? null : <div className="shrink-0">{action}</div>}
    </div>
  );
}
