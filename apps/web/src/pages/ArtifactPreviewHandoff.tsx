import { type ComponentProps, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { useQuery } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import {
  type ArtifactPreviewGrantResponse,
  type ArtifactVersionResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { artifactPreviewAvailabilityQueryOptions } from "../api/query.ts";
/**
 * What the visitor sees of one preview. The grant secret exists only while
 * `ready`: it lives in this component's memory and in one hidden form field,
 * is never stored, cached, logged or put in a URL, and is dropped as soon as
 * the form is submitted or the 30 seconds pass.
 */
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { isPreviewableMediaType } from "./artifact-media.ts";

function HandoffForm(
  { action, fields, autoSubmit = false, ...props }:
    & Omit<
      ComponentProps<"form">,
      "action" | "children" | "hidden" | "method"
    >
    & {
      readonly action: string;
      readonly fields: Readonly<Record<string, string>>;
      readonly autoSubmit?: boolean;
    },
) {
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (!autoSubmit || submitted.current) return;
    submitted.current = true;
    form.current?.submit();
  }, [autoSubmit]);
  return (
    <form
      className="sr-only"
      {...props}
      action={action}
      data-slot="handoff-form"
      data-state="default"
      data-variant="default"
      method="post"
      ref={form}
    >
      {Object.entries(fields).map(([name, value]) => (
        <Input key={name} name={name} type="hidden" value={value} />
      ))}
    </form>
  );
}

export type PreviewHandoffState =
  | { readonly kind: "idle" }
  | { readonly kind: "preparing" }
  | {
    readonly kind: "ready";
    readonly grant: ArtifactPreviewGrantResponse;
    readonly secondsLeft: number;
  }
  | { readonly kind: "opened"; readonly grant: GrantReference }
  | { readonly kind: "expired"; readonly grant: GrantReference }
  | { readonly kind: "revoked" }
  | { readonly kind: "failed" }
  | { readonly kind: "closeFailed"; readonly grant: GrantReference };

type GrantReference = Pick<
  ArtifactPreviewGrantResponse,
  "grantId" | "revisionPath"
>;

export type PreviewHandoffViewProps = {
  /** Runs after the browser has taken the form data for its own submit. */
  readonly state: PreviewHandoffState;
  readonly revision: number;
  readonly onPrepare: () => void;
  readonly onClose: () => void;
  readonly onSubmitted: () => void;
  readonly busyClosing: boolean;
};

const HANDOFF_FORM_ID = "artifact-preview-handoff-form";
export function ArtifactPreviewHandoffView(props: PreviewHandoffViewProps) {
  const { translate } = useI18n();
  const { state } = props;
  const reference: GrantReference | null = state.kind === "ready" ||
      state.kind === "opened" || state.kind === "expired" ||
      state.kind === "closeFailed"
    ? state.grant
    : null;
  return (
    <div
      // A real form POST in a new browsing context: the visitor's own click
      // submits it, so popup blockers stay quiet and the grant travels in
      // the request body, never in a URL. No `noreferrer`: the exchange
      // needs the Origin header to prove the post came from this page. The
      // opener link is severed anyway, because the preview response sets
      // `Cross-Origin-Opener-Policy: same-origin` and lives on another
      // origin, so the new tab lands in its own browsing context group.
      className="flex flex-col items-start gap-2"
      data-testid="artifact-preview-handoff"
    >
      {state.kind === "ready"
        ? (
          <>
            <HandoffForm
              action={state.grant.exchangeUrl}
              data-testid="artifact-preview-form"
              fields={{ grant: state.grant.grant }}
              id={HANDOFF_FORM_ID}
              onSubmit={props.onSubmitted}
              target="_blank"
            />
            <Button
              type="submit"
              form={HANDOFF_FORM_ID}
              data-testid="artifact-preview-open"
            >
              {translate("artifact.handoff.open")}
            </Button>
          </>
        )
        : state.kind === "preparing"
        ? (
          <Button
            aria-busy="true"
            disabled
            variant="outline"
            data-testid="artifact-preview-prepare"
          >
            <Loader2Icon aria-hidden="true" className="animate-spin" />
            {translate("artifact.handoff.preparing")}
          </Button>
        )
        : (
          <Button
            variant="outline"
            data-testid="artifact-preview-prepare"
            onClick={props.onPrepare}
          >
            {translate("artifact.handoff.prepare")}
          </Button>
        )}
      {state.kind === "ready"
        ? (
          <p
            className="text-xs text-foreground/70"
            role="timer"
            aria-live="off"
          >
            {translate("artifact.handoff.ready", {
              seconds: state.secondsLeft,
            })}
          </p>
        )
        : null}
      {state.kind === "opened"
        ? (
          <ArtifactNotice tone="information">
            {translate("artifact.handoff.opened")}
          </ArtifactNotice>
        )
        : null}
      {state.kind === "expired"
        ? (
          <ArtifactNotice tone="warning">
            {translate("artifact.handoff.expired")}
          </ArtifactNotice>
        )
        : null}
      {state.kind === "revoked"
        ? (
          <ArtifactNotice tone="success">
            {translate("artifact.handoff.revoked")}
          </ArtifactNotice>
        )
        : null}
      {state.kind === "failed"
        ? (
          <ArtifactNotice tone="error">
            {translate("artifact.handoff.failed")}
          </ArtifactNotice>
        )
        : null}
      {state.kind === "closeFailed"
        ? (
          <ArtifactNotice tone="error">
            {translate("artifact.handoff.closeFailed")}
          </ArtifactNotice>
        )
        : null}
      {reference
        ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-busy={props.busyClosing || undefined}
              disabled={props.busyClosing}
              variant="outline"
              data-testid="artifact-preview-close"
              onClick={props.onClose}
            >
              {props.busyClosing
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {translate("artifact.handoff.close")}
            </Button>
            <InlineLink
              className="text-sm"
              data-testid="artifact-preview-revision-link"
              href={reference.revisionPath}
            >
              {translate("artifact.handoff.revisionLink", {
                revision: props.revision,
              })}
            </InlineLink>
          </div>
        )
        : null}
    </div>
  );
}

export function ArtifactPreviewHandoff(
  { version }: { readonly version: ArtifactVersionResponse },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const [state, setState] = useState<PreviewHandoffState>({ kind: "idle" });
  const [notConfigured, setNotConfigured] = useState(false);
  const [busyClosing, setBusyClosing] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const previewable = !version.purgedAt &&
    isPreviewableMediaType(version.mediaType);
  const availability = useQuery({
    ...artifactPreviewAvailabilityQueryOptions(api, scope),
    enabled: scope.organizationId !== null && previewable,
  });

  useEffect(() => () => controller.current?.abort(), []);
  const readyGrant = state.kind === "ready" ? state.grant : null;
  useEffect(() => {
    if (!readyGrant) return;
    const tick = () => {
      const remaining = Math.ceil(
        (new Date(readyGrant.expiresAt).getTime() - Date.now()) / 1000,
      );
      if (remaining <= 0) {
        setState({
          kind: "expired",
          grant: {
            grantId: readyGrant.grantId,
            revisionPath: readyGrant.revisionPath,
          },
        });
        return;
      }
      setState((current) =>
        current.kind === "ready" && current.secondsLeft !== remaining
          ? { ...current, secondsLeft: remaining }
          : current
      );
    };
    const timer = globalThis.setInterval(tick, 500);
    return () => globalThis.clearInterval(timer);
  }, [readyGrant]);

  if (
    !previewable || availability.data === undefined ||
    !availability.data.available
  ) return null;
  if (notConfigured) {
    return (
      <p
        className="text-xs text-foreground/70"
        data-testid="artifact-preview-unavailable"
      >
        {translate("artifact.handoff.notConfigured")}
      </p>
    );
  }

  const prepare = async () => {
    if (scope.organizationId === null || state.kind === "preparing") return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setState({ kind: "preparing" });
    const result = await api.createArtifactPreview({
      organizationId: scope.organizationId,
      versionId: version.id,
      signal: abort.signal,
    });
    if (abort.signal.aborted) return;
    if (!result.ok) {
      const problem = result.error.kind === "problem"
        ? result.error.problem
        : null;
      if (problem?.reason === "preview_origin_not_configured") {
        setNotConfigured(true);
      }
      setState({ kind: "failed" });
      return;
    }
    const grant = result.data;
    setState({
      kind: "ready",
      grant,
      secondsLeft: Math.max(
        1,
        Math.ceil((new Date(grant.expiresAt).getTime() - Date.now()) / 1000),
      ),
    });
  };

  const close = async () => {
    const reference = state.kind === "ready" || state.kind === "opened" ||
        state.kind === "expired" || state.kind === "closeFailed"
      ? state.grant
      : null;
    if (reference === null || scope.organizationId === null || busyClosing) {
      return;
    }
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    setBusyClosing(true);
    const result = await api.revokeArtifactPreview({
      organizationId: scope.organizationId,
      grantId: reference.grantId,
      idempotencyKey: crypto.randomUUID(),
      signal: abort.signal,
    });
    if (abort.signal.aborted) return;
    setBusyClosing(false);
    setState(
      result.ok ? { kind: "revoked" } : {
        kind: "closeFailed",
        // After the browser has built the form data for its own submit, drop
        // the secret from this page; a task keeps React from unmounting the
        // hidden field before the submission reads it.
        grant: {
          grantId: reference.grantId,
          revisionPath: reference.revisionPath,
        },
      },
    );
  };

  return (
    <ArtifactPreviewHandoffView
      state={state}
      revision={version.revision}
      busyClosing={busyClosing}
      onPrepare={() => void prepare()}
      onClose={() => void close()}
      onSubmitted={() => {
        globalThis.setTimeout(() =>
          setState((current) =>
            current.kind === "ready"
              ? {
                kind: "opened",
                grant: {
                  grantId: current.grant.grantId,
                  revisionPath: current.grant.revisionPath,
                },
              }
              : current
          ), 0);
      }}
    />
  );
}
