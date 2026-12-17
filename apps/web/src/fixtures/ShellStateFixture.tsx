import { useRouterState } from "@tanstack/react-router";
import { LoaderCircleIcon } from "lucide-react";
import { Notice } from "@/components/page-layout";
import { LoadFailedState, NothingHereState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type ShellFixtureState,
  shellFixtureStates,
} from "../routes/route-states.ts";

function currentFixtureState(pathname: string): ShellFixtureState {
  const state = pathname.split("/").at(-1);
  return shellFixtureStates.includes(state as ShellFixtureState)
    ? state as ShellFixtureState
    : "error";
}

export function ShellStateFixture() {
  const { translate } = useI18n();
  const state = useRouterState({
    select: (routerState) => currentFixtureState(routerState.location.pathname),
  });
  const title = state === "loading"
    ? translate("shell.states.loadingTitle")
    : state === "empty"
    ? translate("shell.states.emptyTitle")
    : state === "forbidden"
    ? translate("shell.states.forbiddenTitle")
    : state === "conflict"
    ? translate("shell.states.conflictTitle")
    : state === "stale"
    ? translate("shell.states.staleTitle")
    : state === "offline"
    ? translate("shell.states.offlineTitle")
    : state === "reconnecting"
    ? translate("shell.states.reconnectingTitle")
    : state === "busy"
    ? translate("shell.states.busyTitle")
    : state === "long-copy"
    ? translate("shell.states.worstCaseTitle")
    : translate("shell.states.errorTitle");

  return (
    <div data-testid="synthetic-fixture" className="flex flex-col gap-6">
      <Badge variant="secondary" className="self-start">
        {translate("shell.states.fixtureLabel")}
      </Badge>
      <h1
        tabIndex={-1}
        className="m-0 text-2xl font-semibold tracking-tight text-foreground"
      >
        {title}
      </h1>
      {state === "loading"
        ? (
          <>
            <Skeleton
              data-state="loading"
              className="h-4 w-3/4 motion-reduce:animate-none"
            />
            <Skeleton
              data-state="loading"
              className="h-40 w-full motion-reduce:animate-none"
            />
          </>
        )
        : state === "empty"
        ? (
          <NothingHereState
            description={translate("shell.states.emptyDescription")}
            title={translate("shell.states.emptyTitle")}
          />
        )
        : state === "error"
        ? (
          <LoadFailedState
            description={translate("shell.states.errorDescription")}
            title={translate("shell.states.errorTitle")}
          />
        )
        : state === "forbidden"
        ? (
          <LoadFailedState
            description={translate("shell.states.forbiddenDescription")}
            title={translate("shell.states.forbiddenTitle")}
          />
        )
        : state === "conflict"
        ? (
          <Notice
            action={
              <Button variant="outline">
                {translate("core.actions.retry")}
              </Button>
            }
            tone="warning"
          >
            {translate("shell.states.conflictDescription")}
          </Notice>
        )
        : state === "stale"
        ? (
          <Notice tone="warning">
            {translate("shell.states.staleDescription")}
          </Notice>
        )
        : state === "offline"
        ? (
          <Notice tone="error">
            {translate("shell.states.offlineDescription")}
          </Notice>
        )
        : state === "reconnecting"
        ? (
          <Notice tone="information">
            {translate("shell.states.reconnectingDescription")}
          </Notice>
        )
        : state === "busy"
        ? (
          <Button className="self-start" aria-busy="true" disabled>
            <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
            {translate("core.actions.open")}
          </Button>
        )
        : state === "long-copy"
        ? (
          <p className="m-0 text-sm break-words text-foreground">
            {translate("shell.states.worstCaseDescription")}
          </p>
        )
        : (
          <p className="m-0 text-sm text-foreground">
            {translate("shell.states.errorDescription")}
          </p>
        )}
    </div>
  );
}
