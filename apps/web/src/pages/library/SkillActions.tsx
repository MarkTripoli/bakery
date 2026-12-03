import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { ApiFailure, SkillResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  skillDraftQueryOptions,
  skillUsedByQueryOptions,
  skillUseGrantsQueryOptions,
} from "../../api/query.ts";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { clip, copyName, NAME_LIMIT } from "./copy-workflow.ts";
import { stoppedUsersPhase } from "./stopped-users.ts";
import { useCanChangeSkill } from "./useCanChangeSkill.ts";
import {
  useOrganizationInSentence,
  useOrganizationName,
} from "./useOrganizationName.ts";

const toastStore = (() => {
  let message: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => message,
    set: (next: string | null) => {
      message = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();

export function sayAboutSkill(message: string): void {
  toastStore.set(message);
}

export function clearSkillToast(): void {
  toastStore.set(null);
}

export function SkillToast() {
  const message = useSyncExternalStore(toastStore.subscribe, toastStore.get);
  if (message === null) return null;
  return (
    <UI.Toast
      data-testid="skill-toast"
      tone="success"
      onDismiss={() => toastStore.set(null)}
    >
      {message}
    </UI.Toast>
  );
}

type Dialog = "copy" | "rename" | "off" | null;
type Failure =
  | "forbidden"
  | "nameTaken"
  | "nameRejected"
  | "conflict"
  | "offline"
  | "unpublished"
  | "failed";

function failureOf(error: unknown): Failure {
  if (asyncKindForError(error) === "offline") return "offline";
  const refusal = error as Partial<ApiFailure>;
  if (
    refusal.kind === "problem" &&
    refusal.problem?.reason === "skill_has_no_published_version"
  ) return "unpublished";
  switch (failureStatus(error)) {
    case 403:
      return "forbidden";
    case 409:
      return "nameTaken";
    case 412:
      return "conflict";
    case 422:
      return "nameRejected";
    default:
      return "failed";
  }
}

export function useSkillActions(
  skill: SkillResponse,
): {
  readonly actions: ReactNode;
  readonly below: ReactNode;
  readonly shareCopy: (() => void) | null;
} {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const offline = useConnectivity() === "offline";
  const phone = useShellViewport() === "phone";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const organizationId = scope.organizationId as string;
  const organizationName = useOrganizationName();
  const organizationInSentence = useOrganizationInSentence();
  const admin = access.data?.role === "admin";
  const canChange = useCanChangeSkill(skill) === true;

  const [dialog, setDialog] = useState<Dialog>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [name, setName] = useState("");
  const [copyScope, setCopyScope] = useState<"organization" | "personal">(
    admin ? "organization" : "personal",
  );
  const [nameTyped, setNameTyped] = useState(false);
  const suggestedName = (scope: "organization" | "personal") =>
    copyName(
      skill.name,
      scope === "personal"
        ? translate("library.skill.copy.mySuffix" as never)
        : organizationName === null
        ? translate("library.copy.suffix" as never)
        : `(${organizationName})`,
    );
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const intent = useRef<string | null>(null);
  const key = () => (intent.current ??= crypto.randomUUID());

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
  const copy = useMutation({
    mutationKey: ["skills.copy"],
    mutationFn: async (
      input: { name: string; scope: "organization" | "personal" },
    ) => {
      const result = await api.copySkill({
        organizationId,
        id: skill.id,
        ...input,
        idempotencyKey: key(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: refresh,
  });
  const update = useMutation({
    mutationKey: ["skills.update"],
    mutationFn: async (input: { name?: string; enabled?: boolean }) => {
      const result = await api.updateSkill({
        organizationId,
        id: skill.id,
        input,
        version: skill.version,
        idempotencyKey: key(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: refresh,
  });
  const pending = copy.isPending || update.isPending;

  const open = (
    next: Exclude<Dialog, null>,
    preferred: "organization" | "personal" = admin
      ? "organization"
      : "personal",
  ) => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    intent.current = null;
    setFailure(null);
    setTried(false);
    if (next === "copy") {
      setName(suggestedName(preferred));
      setNameTyped(false);
      setCopyScope(preferred);
    }
    if (next === "rename") setName(skill.name);
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
    focusAfterPaint(() => opener.current);
  };
  const run = async (change: () => Promise<unknown>, done: () => void) => {
    setFailure(null);
    try {
      await change();
      intent.current = null;
      done();
    } catch (error) {
      const next = failureOf(error);
      const status = failureStatus(error);
      if (status !== null && status < 500) intent.current = null;
      setFailure(next);
    }
  };

  const empty = name.trim() === "";
  const copyAndGo = async () => {
    setTried(true);
    if (empty) return;
    setFailure(null);
    try {
      const made = await copy.mutateAsync({
        name: name.trim(),
        scope: copyScope,
      });
      intent.current = null;
      toastStore.set(translate("library.skill.copied", { name: made.name }));
      setDialog(null);
      void navigate({
        to: "/library/skills/$skillId",
        params: { skillId: made.id },
      });
    } catch (error) {
      const status = failureStatus(error);
      if (status !== null && status < 500) intent.current = null;
      setFailure(failureOf(error));
    }
  };
  const renameNow = () => {
    setTried(true);
    if (empty || name.trim() === skill.name) return;
    void run(() => update.mutateAsync({ name: name.trim() }), close);
  };

  const failureLine = failure === null || failure === "nameTaken" ||
      failure === "nameRejected"
    ? null
    : (
      <UI.InlineNotice tone="error" role="alert">
        {translate(
          `library.skill.failure.${failure}` as never,
          { name: skill.name },
        )}
      </UI.InlineNotice>
    );
  const nameError = tried && empty
    ? translate("library.skill.nameEmpty")
    : failure === "nameTaken"
    ? translate("library.skill.nameTaken")
    : failure === "nameRejected"
    ? translate("library.skill.nameRejected")
    : undefined;

  const copyButton = (
    <UI.Button
      variant={canChange ? "secondary" : "primary"}
      disabled={offline || pending}
      onClick={() => open("copy")}
    >
      {translate("library.skill.makeCopy")}
    </UI.Button>
  );
  const menuItems = [
    {
      id: "rename",
      label: translate("library.skill.rename"),
      disabled: offline || pending,
    },
    {
      id: "copy",
      label: translate("library.skill.makeCopy"),
      disabled: offline || pending,
    },
    {
      id: skill.enabled ? "off" : "on",
      label: translate(
        skill.enabled ? "library.skill.turnOff" : "library.skill.turnOn",
      ),
      disabled: offline || pending,
    },
  ];
  const more = (
    <UI.Popover
      label={translate("library.skill.moreNamed", { name: skill.name })}
      variant="interactive"
      open={menuOpen}
      onOpenChange={setMenuOpen}
      triggerAppearance="toolbar"
      align={phone ? "start" : "end"}
      trigger={translate("library.skill.actions.more")}
    >
      <UI.Menu
        aria-label={translate("library.skill.moreNamed", { name: skill.name })}
        items={menuItems}
        onSelect={(id) => {
          setMenuOpen(false);
          if (id === "rename") open("rename");
          else if (id === "copy") open("copy");
          else if (id === "off") open("off");
          else if (id === "on") {
            void run(
              () => update.mutateAsync({ enabled: true }),
              () =>
                toastStore.set(
                  translate("library.skill.turnedOn", { name: skill.name }),
                ),
            );
          }
        }}
      />
    </UI.Popover>
  );
  const draftOptions = skillDraftQueryOptions(api, scope, skill.id);
  const draftRead = useQuery({
    ...draftOptions,
    enabled: canChange && scope.organizationId !== null,
    retry: false,
  });
  const [opening, setOpening] = useState(false);
  const startEditing = async () => {
    clearSkillToast();
    if (draftRead.data === undefined) {
      setOpening(true);
      const result = await api.openSkillDraft({ organizationId, id: skill.id });
      setOpening(false);
      if (!result.ok) {
        setFailure(failureOf(result.error));
        return;
      }
      queryClient.setQueryData(draftOptions.queryKey, result.data);
    }
    void navigate({
      to: "/library/skills/$skillId/edit",
      params: { skillId: skill.id },
    });
  };
  const editButton = (
    <UI.Button
      variant="primary"
      disabled={offline || pending || opening || draftRead.isPending}
      loading={opening}
      onClick={() => void startEditing()}
    >
      {translate(
        draftRead.data === undefined
          ? "library.skills.edit"
          : "library.skills.continueEditing",
      )}
    </UI.Button>
  );
  const bar = (
    <UI.Inline gap="compact" data-testid="skill-actions">
      {canChange ? <>{editButton}{more}</> : copyButton}
    </UI.Inline>
  );

  const below = (
    <>
      {skill.scope === "global"
        ? (
          <UI.InlineNotice tone="information" data-testid="skill-shared-note">
            {translate("library.skill.sharedNote")}
          </UI.InlineNotice>
        )
        : null}
      {dialog === null ? failureLine : null}
      {dialog === "copy"
        ? (
          <UI.Dialog
            open
            onOpenChange={(next) => !next && !pending && close()}
            state={pending ? "submitting" : "open"}
            title={translate("library.skill.copy.title")}
            variant="form"
          >
            <form
              noValidate
              data-testid="skill-copy-form"
              onSubmit={(event) => {
                event.preventDefault();
                void copyAndGo();
              }}
            >
              <UI.Stack gap="standard">
                <UI.Stack
                  gap="tight"
                  role="radiogroup"
                  aria-label={translate("library.skill.copy.who")}
                >
                  <UI.Text variant="strong">
                    {translate("library.skill.copy.who")}
                  </UI.Text>
                  <UI.Stack gap="none">
                    <UI.Radio
                      checked={copyScope === "organization"}
                      disabled={!admin || pending}
                      name="skill-copy-scope"
                      onChange={() => {
                        setCopyScope("organization");
                        if (!nameTyped) setName(suggestedName("organization"));
                      }}
                      value="organization"
                    >
                      {translate("library.skill.scope.organization")}
                    </UI.Radio>
                    <UI.Text variant="hint">
                      {admin
                        ? translate("library.skill.copy.organizationHint", {
                          organization: organizationInSentence,
                        })
                        : translate(
                          "library.skill.copy.organizationOnlyAdmins",
                        )}
                    </UI.Text>
                  </UI.Stack>
                  <UI.Stack gap="none">
                    <UI.Radio
                      checked={copyScope === "personal"}
                      disabled={pending}
                      name="skill-copy-scope"
                      onChange={() => {
                        setCopyScope("personal");
                        if (!nameTyped) setName(suggestedName("personal"));
                      }}
                      value="personal"
                    >
                      {translate("library.skill.scope.personal")}
                    </UI.Radio>
                    <UI.Text variant="hint">
                      {translate("library.skill.copy.personalHint")}
                    </UI.Text>
                  </UI.Stack>
                </UI.Stack>
                <UI.Field
                  label={translate("library.skill.name")}
                  htmlFor="skill-copy-name"
                  required
                  error={nameError}
                >
                  <UI.TextInput
                    id="skill-copy-name"
                    name="name"
                    type="text"
                    autoComplete="off"
                    value={name}
                    invalid={nameError !== undefined || undefined}
                    onChange={(value) => {
                      setName(clip(value, NAME_LIMIT));
                      setNameTyped(true);
                      if (
                        failure === "nameTaken" || failure === "nameRejected"
                      ) {
                        setFailure(null);
                      }
                    }}
                  />
                </UI.Field>
                {failureLine}
                <UI.Inline gap="compact">
                  <UI.Button
                    variant="secondary"
                    disabled={pending}
                    onClick={close}
                  >
                    {translate("core.actions.cancel")}
                  </UI.Button>
                  <UI.Button type="submit" variant="primary" disabled={pending}>
                    {translate("library.skill.makeCopy")}
                  </UI.Button>
                </UI.Inline>
              </UI.Stack>
            </form>
          </UI.Dialog>
        )
        : null}
      {dialog === "rename"
        ? (
          <UI.Dialog
            open
            onOpenChange={(next) => !next && !pending && close()}
            state={pending ? "submitting" : "open"}
            title={translate("library.skill.rename")}
            variant="form"
          >
            <form
              noValidate
              data-testid="skill-rename-form"
              onSubmit={(event) => {
                event.preventDefault();
                renameNow();
              }}
            >
              <UI.Stack gap="standard">
                <UI.Field
                  label={translate("library.skill.name")}
                  htmlFor="skill-rename-name"
                  hint={translate("library.skill.rename.hint")}
                  required
                  error={nameError}
                >
                  <UI.TextInput
                    id="skill-rename-name"
                    name="name"
                    type="text"
                    autoComplete="off"
                    value={name}
                    invalid={nameError !== undefined || undefined}
                    onChange={(value) => {
                      setName(clip(value, NAME_LIMIT));
                      if (
                        failure === "nameTaken" || failure === "nameRejected"
                      ) {
                        setFailure(null);
                      }
                    }}
                  />
                </UI.Field>
                {failureLine}
                <UI.Inline gap="compact">
                  <UI.Button
                    variant="secondary"
                    disabled={pending}
                    onClick={close}
                  >
                    {translate("core.actions.cancel")}
                  </UI.Button>
                  <UI.Button type="submit" variant="primary" disabled={pending}>
                    {translate("library.skill.rename")}
                  </UI.Button>
                </UI.Inline>
              </UI.Stack>
            </form>
          </UI.Dialog>
        )
        : null}
      {dialog === "off"
        ? (
          <UI.AlertDialog
            open
            data-actions-layout="stack"
            onOpenChange={(next) => !next && !pending && close()}
            state={update.isPending ? "confirming" : "open"}
            title={translate("library.skill.turnOff.title", {
              name: skill.name,
            })}
            cancelAction={
              <UI.Button variant="secondary" onClick={close}>
                {translate("core.actions.cancel")}
              </UI.Button>
            }
            confirmAction={
              <UI.Button
                variant="primary"
                disabled={pending}
                onClick={() =>
                  void run(() => update.mutateAsync({ enabled: false }), close)}
              >
                {translate("library.skill.turnOff")}
              </UI.Button>
            }
          >
            <UI.Stack gap="compact">
              <UI.Text>{translate("library.skill.turnOff.body")}</UI.Text>
              <StoppedUsers skill={skill} />
              {failureLine}
            </UI.Stack>
          </UI.AlertDialog>
        )
        : null}
    </>
  );
  const shareCopy = admin && !offline && skill.activeVersionId !== null
    ? () => open("copy", "organization")
    : null;
  return { actions: bar, below, shareCopy };
}

function StoppedUsers({ skill }: { readonly skill: SkillResponse }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const usedBy = useInfiniteQuery(
    skillUsedByQueryOptions(api, scope, skill.id, 100),
  );
  const grants = useInfiniteQuery({
    ...skillUseGrantsQueryOptions(api, scope, skill.id, 100),
    enabled: skill.scope === "personal" && scope.organizationId !== null,
  });
  const reads = skill.scope === "personal" ? [usedBy, grants] : [usedBy];
  const phase = stoppedUsersPhase(scope.organizationId, reads);
  if (phase === "unknown") {
    return (
      <UI.Text variant="muted">
        {translate("library.skill.turnOff.unknown")}
      </UI.Text>
    );
  }
  if (phase === "loading") {
    return (
      <LoadingArea>
        <UI.Skeleton shape="row" />
      </LoadingArea>
    );
  }
  const used = usedBy.data!.pages.flatMap((page) => page.items);
  const named = (kind: "agent" | "workflow") =>
    used.filter((item) => item.kind === kind).map((item) =>
      [item.definitionId, item.definitionName] as const
    );
  const agents = new Map(named("agent"));
  const workflows = new Map([
    ...named("workflow"),
    ...(grants.data?.pages.flatMap((page) => page.items) ?? [])
      .map((grant) => [grant.workflowId, grant.workflowName] as const),
  ]);
  const more = reads.some((read) => read.hasNextPage);
  if (agents.size === 0 && workflows.size === 0 && !more) {
    return (
      <UI.Text variant="muted">
        {translate(
          skill.scope === "personal"
            ? "library.skill.turnOff.nonePrivate"
            : "library.skill.turnOff.none",
        )}
      </UI.Text>
    );
  }
  const group = (label: string, names: ReadonlyMap<string, string>) =>
    names.size === 0 ? null : (
      <UI.Stack gap="none">
        <UI.Text variant="muted">{label}</UI.Text>
        <UI.Stack gap="none" role="list" aria-label={label}>
          {[...names].map(([id, name]) => (
            <div key={id} role="listitem">
              <UI.Text variant="strong">{name}</UI.Text>
            </div>
          ))}
        </UI.Stack>
      </UI.Stack>
    );
  return (
    <UI.Stack gap="compact">
      <UI.Text>{translate("library.skill.turnOff.users")}</UI.Text>
      {group(translate("library.skill.usedBy.agents"), agents)}
      {group(translate("library.skill.usedBy.workflows"), workflows)}
      {more
        ? (
          <UI.Text variant="muted">
            {translate("library.skill.turnOff.more")}
          </UI.Text>
        )
        : null}
    </UI.Stack>
  );
}
