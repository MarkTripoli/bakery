import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Loader2Icon } from "lucide-react";
import { AppToast } from "@/components/app-toast";
import { fieldDescription, FormField } from "@/components/form-field";
import { SkillNotice } from "@/components/skills/skill-layout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactAlertDialog } from "../ArtifactPublish.tsx";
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

function SkillMenu(
  { label, items, onSelect }: {
    readonly label: string;
    readonly items: readonly {
      readonly id: string;
      readonly label: ReactNode;
      readonly disabled: boolean;
    }[];
    readonly onSelect: (id: string) => void;
  },
) {
  return (
    <nav aria-label={label}>
      <ul className="m-0 flex list-none flex-col p-0">
        {items.map((item) => (
          <li key={item.id}>
            <Button
              className="h-auto min-h-8 w-full justify-start px-2 py-1.5 text-left font-normal whitespace-normal pointer-coarse:min-h-11"
              disabled={item.disabled}
              onClick={() => onSelect(item.id)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {item.label}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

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
  const { translate } = useI18n();
  const message = useSyncExternalStore(toastStore.subscribe, toastStore.get);
  if (message === null) return null;
  return (
    <AppToast
      data-testid="skill-toast"
      tone="success"
      message={message}
      dismissLabel={translate("core.actions.dismiss")}
      onDismiss={() => toastStore.set(null)}
    />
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
      <SkillNotice tone="error" role="alert">
        {translate(
          `library.skill.failure.${failure}` as never,
          { name: skill.name },
        )}
      </SkillNotice>
    );
  const nameError = tried && empty
    ? translate("library.skill.nameEmpty")
    : failure === "nameTaken"
    ? translate("library.skill.nameTaken")
    : failure === "nameRejected"
    ? translate("library.skill.nameRejected")
    : undefined;

  const copyButton = (
    <Button
      variant={canChange ? "outline" : "default"}
      disabled={offline || pending}
      onClick={() => open("copy")}
    >
      {translate("library.skill.makeCopy")}
    </Button>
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
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <Button className="pointer-coarse:h-11" type="button" variant="outline">
          {translate("library.skill.actions.more")}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={phone ? "start" : "end"}
        aria-label={translate("library.skill.moreNamed", { name: skill.name })}
        className="w-auto min-w-48 max-w-80 p-1"
      >
        <SkillMenu
          label={translate("library.skill.moreNamed", { name: skill.name })}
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
      </PopoverContent>
    </Popover>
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
    <Button
      aria-busy={opening || undefined}
      disabled={offline || pending || opening || draftRead.isPending}
      onClick={() => void startEditing()}
    >
      {opening
        ? <Loader2Icon aria-hidden="true" className="animate-spin" />
        : null}
      {translate(
        draftRead.data === undefined
          ? "library.skills.edit"
          : "library.skills.continueEditing",
      )}
    </Button>
  );
  const bar = (
    <div
      className="flex flex-wrap items-center gap-2"
      data-testid="skill-actions"
    >
      {canChange ? <>{editButton}{more}</> : copyButton}
    </div>
  );

  const below = (
    <>
      {skill.scope === "global"
        ? (
          <SkillNotice tone="information" data-testid="skill-shared-note">
            {translate("library.skill.sharedNote")}
          </SkillNotice>
        )
        : null}
      {dialog === null ? failureLine : null}
      {dialog === "copy"
        ? (
          <Dialog
            open
            onOpenChange={(next) => !next && !pending && close()}
          >
            <DialogContent
              aria-busy={pending || undefined}
              aria-describedby={undefined}
              className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            >
              <DialogHeader>
                <DialogTitle>
                  {translate("library.skill.copy.title")}
                </DialogTitle>
              </DialogHeader>
              <form
                noValidate
                data-testid="skill-copy-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void copyAndGo();
                }}
              >
                <div className="flex flex-col gap-4">
                  <RadioGroup
                    className="flex flex-col gap-1"
                    aria-label={translate("library.skill.copy.who")}
                    name="skill-copy-scope"
                    value={copyScope}
                    onValueChange={(value) => {
                      const next = value === "organization"
                        ? "organization"
                        : "personal";
                      setCopyScope(next);
                      if (!nameTyped) setName(suggestedName(next));
                    }}
                  >
                    <p className="text-sm font-medium">
                      {translate("library.skill.copy.who")}
                    </p>
                    <div className="flex flex-col">
                      <Label className="flex items-center gap-2 text-sm font-normal">
                        <RadioGroupItem
                          disabled={!admin || pending}
                          value="organization"
                        />
                        {translate("library.skill.scope.organization")}
                      </Label>
                      <p className="text-xs text-foreground/70">
                        {admin
                          ? translate("library.skill.copy.organizationHint", {
                            organization: organizationInSentence,
                          })
                          : translate(
                            "library.skill.copy.organizationOnlyAdmins",
                          )}
                      </p>
                    </div>
                    <div className="flex flex-col">
                      <Label className="flex items-center gap-2 text-sm font-normal">
                        <RadioGroupItem disabled={pending} value="personal" />
                        {translate("library.skill.scope.personal")}
                      </Label>
                      <p className="text-xs text-foreground/70">
                        {translate("library.skill.copy.personalHint")}
                      </p>
                    </div>
                  </RadioGroup>
                  <FormField
                    label={translate("library.skill.name")}
                    htmlFor="skill-copy-name"
                    required
                    error={nameError}
                  >
                    <Input
                      id="skill-copy-name"
                      name="name"
                      type="text"
                      autoComplete="off"
                      value={name}
                      aria-invalid={nameError !== undefined || undefined}
                      aria-describedby={fieldDescription(
                        "skill-copy-name",
                        nameError,
                        undefined,
                      )}
                      onChange={(event) => {
                        setName(clip(event.target.value, NAME_LIMIT));
                        setNameTyped(true);
                        if (
                          failure === "nameTaken" || failure === "nameRejected"
                        ) {
                          setFailure(null);
                        }
                      }}
                    />
                  </FormField>
                  {failureLine}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={close}
                    >
                      {translate("core.actions.cancel")}
                    </Button>
                    <Button type="submit" disabled={pending}>
                      {translate("library.skill.makeCopy")}
                    </Button>
                  </div>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )
        : null}
      {dialog === "rename"
        ? (
          <Dialog
            open
            onOpenChange={(next) => !next && !pending && close()}
          >
            <DialogContent
              aria-busy={pending || undefined}
              aria-describedby={undefined}
              className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            >
              <DialogHeader>
                <DialogTitle>{translate("library.skill.rename")}</DialogTitle>
              </DialogHeader>
              <form
                noValidate
                data-testid="skill-rename-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  renameNow();
                }}
              >
                <div className="flex flex-col gap-4">
                  <FormField
                    label={translate("library.skill.name")}
                    htmlFor="skill-rename-name"
                    hint={translate("library.skill.rename.hint")}
                    required
                    error={nameError}
                  >
                    <Input
                      id="skill-rename-name"
                      name="name"
                      type="text"
                      autoComplete="off"
                      value={name}
                      aria-invalid={nameError !== undefined || undefined}
                      aria-describedby={fieldDescription(
                        "skill-rename-name",
                        nameError,
                        translate("library.skill.rename.hint"),
                      )}
                      onChange={(event) => {
                        setName(clip(event.target.value, NAME_LIMIT));
                        if (
                          failure === "nameTaken" || failure === "nameRejected"
                        ) {
                          setFailure(null);
                        }
                      }}
                    />
                  </FormField>
                  {failureLine}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={close}
                    >
                      {translate("core.actions.cancel")}
                    </Button>
                    <Button type="submit" disabled={pending}>
                      {translate("library.skill.rename")}
                    </Button>
                  </div>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )
        : null}
      {dialog === "off"
        ? (
          <ArtifactAlertDialog
            open
            busy={update.isPending}
            onOpenChange={(next) => !next && !pending && close()}
            title={translate("library.skill.turnOff.title", {
              name: skill.name,
            })}
            cancelAction={
              <Button variant="outline" onClick={close}>
                {translate("core.actions.cancel")}
              </Button>
            }
            confirmAction={
              <Button
                disabled={pending}
                onClick={() =>
                  void run(() => update.mutateAsync({ enabled: false }), close)}
              >
                {translate("library.skill.turnOff")}
              </Button>
            }
          >
            <div className="flex flex-col gap-2">
              <p className="text-sm">
                {translate("library.skill.turnOff.body")}
              </p>
              <StoppedUsers skill={skill} />
              {failureLine}
            </div>
          </ArtifactAlertDialog>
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
      <p className="text-sm text-foreground/70">
        {translate("library.skill.turnOff.unknown")}
      </p>
    );
  }
  if (phase === "loading") {
    return (
      <LoadingArea>
        <Skeleton className="h-5 w-full motion-reduce:animate-none" />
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
      <p className="text-sm text-foreground/70">
        {translate(
          skill.scope === "personal"
            ? "library.skill.turnOff.nonePrivate"
            : "library.skill.turnOff.none",
        )}
      </p>
    );
  }
  const group = (label: string, names: ReadonlyMap<string, string>) =>
    names.size === 0 ? null : (
      <div className="flex flex-col">
        <p className="text-sm text-foreground/70">{label}</p>
        <div className="flex flex-col" role="list" aria-label={label}>
          {[...names].map(([id, name]) => (
            <div key={id} role="listitem">
              <p className="text-sm font-medium">{name}</p>
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{translate("library.skill.turnOff.users")}</p>
      {group(translate("library.skill.usedBy.agents"), agents)}
      {group(translate("library.skill.usedBy.workflows"), workflows)}
      {more
        ? (
          <p className="text-sm text-foreground/70">
            {translate("library.skill.turnOff.more")}
          </p>
        )
        : null}
    </div>
  );
}
