import { useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircleIcon } from "lucide-react";
import { DataText } from "@/components/page-layout";
import { LoadFailedState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { createBakeryClient } from "@bakery/contracts/client";
import {
  type ApiFailure,
  authProblemCode,
  toApiFailure,
} from "../api/client.ts";
import {
  rememberCurrentReturnTo,
  SIGN_IN_PATH,
} from "../app/auth-required.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

const NIL_INVITATION_ID = "00000000-0000-0000-0000-000000000000";

const client = createBakeryClient({ baseUrl: "" });

export function ApiBoundaryFixture() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const operation = useMutation({
    meta: { report: false },
    mutationFn: () =>
      client.actions["organizationInvitations.recipientGet"]({
        id: NIL_INVITATION_ID,
      }),
    retry: false,
  });
  const failure: ApiFailure | null = operation.error === null
    ? null
    : toApiFailure(operation.error);
  const problem = failure?.kind === "problem" ? failure.problem : null;
  const authRequired = failure !== null &&
    authProblemCode(failure) === "AUTH_REQUIRED";

  useEffect(() => {
    if (!authRequired) return;
    rememberCurrentReturnTo();
    void navigate({ to: SIGN_IN_PATH });
  }, [authRequired, navigate]);

  return (
    <div data-testid="synthetic-fixture" className="flex flex-col gap-6">
      <Badge variant="secondary" className="self-start">
        {translate("shell.states.fixtureLabel")}
      </Badge>
      <h1
        tabIndex={-1}
        className="m-0 text-2xl font-semibold tracking-tight text-foreground"
      >
        {translate("shell.states.fixtureApiBoundary")}
      </h1>
      <Button
        className="self-start"
        aria-busy={operation.isPending || undefined}
        disabled={operation.isPending}
        onClick={() => operation.mutate()}
      >
        {operation.isPending
          ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
          : null}
        {translate("core.actions.open")}
      </Button>
      {failure && !authRequired
        ? (
          <LoadFailedState
            data-testid="api-boundary-error"
            description={
              <span className="flex flex-col gap-2">
                <span>
                  {failure.kind === "network"
                    ? translate("shell.health.offline")
                    : translate("problems.UNKNOWN.description")}
                </span>
                {problem
                  ? (
                    <>
                      <DataText data-testid="api-boundary-code">
                        {problem.code}
                      </DataText>
                      <DataText data-testid="api-boundary-request-id">
                        {translate("problems.UNKNOWN.requestId", {
                          requestId: problem.requestId,
                        })}
                      </DataText>
                      <DataText>
                        {translate("problems.UNKNOWN.traceId", {
                          traceId: problem.traceId,
                        })}
                      </DataText>
                    </>
                  )
                  : null}
              </span>
            }
            title={translate("problems.UNKNOWN.title")}
          />
        )
        : null}
    </div>
  );
}
