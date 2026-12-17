import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppDialog } from "@/components/app-dialog";
import { LoadingButton } from "@/components/loading-button";
import {
  BodyText,
  MentionLoading,
  MentionNotice,
  MentionRowActions,
  MentionStack,
  MutedText,
} from "@/components/mentions/mention-parts";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { useBakeryApi } from "../api/context.tsx";
import {
  artifactAccessQueryOptions,
  conversationAccessQueryOptions,
} from "../api/query.ts";
import { failureStatus } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

/** What the people were added to: a task's conversation, or a document. */
export type PeopleSubject = {
  readonly kind: "conversation" | "document";
  readonly id: string;
};

/** One live grant, the same whether it opens a conversation or a document. */
type Grant = {
  readonly id: string;
  readonly principalId: string;
  readonly displayName: string;
  readonly grantedByName: string;
  readonly grantedAt: string;
  readonly version: number;
  /** What a document grant lets the person do; null for a conversation, which has one level. */
  readonly level: "read_comment" | "edit" | null;
  /** The message or comment that gave the access; null when it was given another way. */
  readonly sourceId: string | null;
};

/** The words that differ between a conversation and a document. */
const WORDS = {
  conversation: {
    title: "mentions.added.title",
    description: "mentions.added.description",
    show: "mentions.added.show",
    confirmTitle: "mentions.added.confirmTitle",
    confirmBody: "mentions.added.confirmBody",
    // The message is an older one the page has not loaded; threads do not apply.
    notShown: "mentions.added.notShown",
  },
  document: {
    title: "mentions.added.documentTitle",
    description: "mentions.added.documentDescription",
    show: "mentions.added.documentShow",
    confirmTitle: "mentions.added.documentConfirmTitle",
    confirmBody: "mentions.added.documentConfirmBody",
    // The comment is a reply inside a thread that is closed.
    notShown: "mentions.added.documentNotShown",
  },
} as const;

/**
 * The grants a comment gave. The access list of a document also holds access
 * given by hand, which is not "added by a mention", so it is neither counted
 * nor listed here.
 */
export function grantsFromComments<
  T extends { readonly sourceCommentId: string | null },
>(grants: readonly T[]): T[] {
  return grants.filter((grant) => grant.sourceCommentId !== null);
}

/**
 * The people a conversation or a document was opened to by a mention, for
 * someone who may share it (design-ux #73, section 4). Each row can take that
 * access back; what the person wrote stays.
 */
export function PeopleAddedDialog(
  { subject, open, onOpenChange }: {
    readonly subject: PeopleSubject;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  const words = WORDS[subject.kind];
  const isConversation = subject.kind === "conversation";
  // Both reads exist so the hooks never change; only the subject's is on.
  const conversationGrants = useQuery({
    ...conversationAccessQueryOptions(
      api,
      scope,
      isConversation ? subject.id : "",
    ),
    enabled: open && isConversation && Boolean(scope.organizationId),
  });
  const documentGrants = useQuery({
    ...artifactAccessQueryOptions(api, scope, isConversation ? "" : subject.id),
    enabled: open && !isConversation && Boolean(scope.organizationId),
  });
  const grants = isConversation ? conversationGrants : documentGrants;
  const rows: readonly Grant[] | undefined = isConversation
    ? conversationGrants.data?.map((grant) => ({
      ...grant,
      level: null,
      sourceId: grant.sourceMessageId,
    }))
    : documentGrants.data &&
      grantsFromComments(documentGrants.data).map((grant) => ({
        ...grant,
        sourceId: grant.sourceCommentId,
      }));
  const [removing, setRemoving] = useState<Grant | null>(null);
  const [outcome, setOutcome] = useState<
    | { readonly kind: "removed" | "changed"; readonly name: string }
    | {
      readonly kind: "levelChanged";
      readonly name: string;
      readonly level: string;
    }
    | { readonly kind: "failed" | "notShown" | "levelFailed" }
    | null
  >(null);
  const revoke = useMutation({
    mutationKey: [
      isConversation ? "conversationAccess.revoke" : "artifactAccess.revoke",
    ],
    mutationFn: async (grant: Grant) => {
      const common = {
        organizationId: scope.organizationId as string,
        principalId: grant.principalId,
        version: grant.version,
        idempotencyKey: crypto.randomUUID(),
      };
      const result = isConversation
        ? await api.revokeConversationAccess({
          ...common,
          conversationId: subject.id,
        })
        : await api.revokeArtifactAccess({ ...common, artifactId: subject.id });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });
  // A document grant's level changes through the same grant call, with the new level.
  const setLevel = useMutation({
    mutationKey: ["artifactAccess.grant"],
    mutationFn: async (
      change: {
        readonly grant: Grant;
        readonly level: "read_comment" | "edit";
      },
    ) => {
      const result = await api.grantArtifactAccess({
        organizationId: scope.organizationId as string,
        artifactId: subject.id,
        principalId: change.grant.principalId,
        level: change.level,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });
  const levelLabel = (level: "read_comment" | "edit") =>
    translate(
      level === "edit" ? "mentions.access.edit" : "mentions.access.readComment",
    );
  const changeLevel = (grant: Grant, level: "read_comment" | "edit") => {
    if (level === grant.level) return;
    setOutcome(null);
    setLevel.mutateAsync({ grant, level }).then(
      () =>
        setOutcome({
          kind: "levelChanged",
          name: grant.displayName,
          level: levelLabel(level),
        }),
      (error) => {
        const status = failureStatus(error);
        setOutcome(
          status === 409 || status === 412
            ? { kind: "changed", name: grant.displayName }
            : { kind: "levelFailed" },
        );
      },
    );
  };
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const confirm = (grant: Grant) => {
    revoke.mutateAsync(grant).then(
      () => {
        setOutcome({ kind: "removed", name: grant.displayName });
        setRemoving(null);
      },
      (error) => {
        const status = failureStatus(error);
        if (status === 409 || status === 412) {
          setOutcome({ kind: "changed", name: grant.displayName });
          setRemoving(null);
        } else {
          setOutcome({ kind: "failed" });
        }
      },
    );
  };
  const show = (grant: Grant) => {
    if (grant.sourceId === null) return;
    const target = isConversation
      ? document.querySelector(`[data-message-id="${grant.sourceId}"]`)
      : document.getElementById(`comment-${grant.sourceId}`);
    // A reply inside a thread that is closed is not on the page to scroll to.
    if (target === null) {
      setOutcome({ kind: "notShown" });
      return;
    }
    onOpenChange(false);
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      if (!isConversation && target instanceof HTMLElement) target.focus();
    });
  };

  const noticeTone = outcome === null
    ? "success" as const
    : outcome.kind === "failed" || outcome.kind === "levelFailed"
    ? "error" as const
    : outcome.kind === "changed" || outcome.kind === "notShown"
    ? "information" as const
    : "success" as const;

  return (
    <>
      <AppDialog
        onOpenChange={(next) => {
          if (!next) setOutcome(null);
          onOpenChange(next);
        }}
        open={open}
        title={translate(words.title)}
      >
        <MentionStack>
          <MutedText>{translate(words.description)}</MutedText>
          {outcome !== null
            ? (
              <MentionNotice
                role={noticeTone === "error" ? "alert" : "status"}
                tone={noticeTone}
              >
                {outcome.kind === "removed"
                  ? translate("mentions.added.removed", { name: outcome.name })
                  : outcome.kind === "changed"
                  ? translate("mentions.added.changed", { name: outcome.name })
                  : outcome.kind === "notShown"
                  ? translate(words.notShown)
                  : outcome.kind === "levelChanged"
                  ? translate("mentions.added.levelChanged", {
                    name: outcome.name,
                    level: outcome.level,
                  })
                  : outcome.kind === "levelFailed"
                  ? translate("mentions.added.levelFailed")
                  : translate("mentions.added.failed")}
              </MentionNotice>
            )
            : null}
          {grants.isPending
            ? (
              <LoadingArea>
                <MentionLoading label={translate("mentions.added.loading")} />
              </LoadingArea>
            )
            : grants.isError || rows === undefined
            ? (
              <MentionNotice
                action={
                  <Button
                    onClick={() => void grants.refetch()}
                    size="sm"
                    variant="secondary"
                  >
                    {translate("core.actions.retry")}
                  </Button>
                }
                tone="error"
              >
                {translate("mentions.failed")}
              </MentionNotice>
            )
            : rows.length === 0
            ? <MutedText>{translate("mentions.added.empty")}</MutedText>
            : (
              <DescriptionList>
                {rows.map((grant) => (
                  <DescriptionItem
                    actionPlacement="below"
                    action={
                      <MentionRowActions>
                        {grant.sourceId !== null
                          ? (
                            <Button
                              onClick={() => show(grant)}
                              size="sm"
                              variant="ghost"
                            >
                              {translate(words.show)}
                            </Button>
                          )
                          : null}
                        <Button
                          aria-label={translate("mentions.added.removeLabel", {
                            name: grant.displayName,
                          })}
                          onClick={() => {
                            setOutcome(null);
                            setRemoving(grant);
                          }}
                          size="sm"
                          variant="secondary"
                        >
                          {translate("mentions.added.remove")}
                        </Button>
                      </MentionRowActions>
                    }
                    description={grant.level === null
                      ? translate("mentions.added.row", {
                        by: grant.grantedByName,
                        date: date(grant.grantedAt),
                      })
                      : (
                        <MentionStack gap="compact">
                          <span>
                            {translate("mentions.added.row", {
                              by: grant.grantedByName,
                              date: date(grant.grantedAt),
                            })}
                          </span>
                          <Combobox
                            disabled={setLevel.isPending}
                            label={translate("mentions.added.levelLabel", {
                              name: grant.displayName,
                            })}
                            onChange={(event) =>
                              changeLevel(
                                grant,
                                event.currentTarget.value === "edit"
                                  ? "edit"
                                  : "read_comment",
                              )}
                            options={[
                              {
                                value: "read_comment",
                                label: levelLabel("read_comment"),
                              },
                              { value: "edit", label: levelLabel("edit") },
                            ]}
                            value={grant.level}
                          />
                        </MentionStack>
                      )}
                    key={grant.id}
                    title={grant.displayName}
                  />
                ))}
              </DescriptionList>
            )}
        </MentionStack>
      </AppDialog>
      {removing !== null
        ? (
          <AppDialog
            alert
            busy={revoke.isPending}
            dismissDisabled={revoke.isPending}
            footer={
              <>
                <Button
                  autoFocus
                  disabled={revoke.isPending}
                  onClick={() => setRemoving(null)}
                  variant="secondary"
                >
                  {translate("core.actions.cancel")}
                </Button>
                <LoadingButton
                  loading={revoke.isPending}
                  onClick={() => confirm(removing)}
                  variant="destructive"
                >
                  {translate("mentions.added.remove")}
                </LoadingButton>
              </>
            }
            onOpenChange={(next) => {
              if (!next && !revoke.isPending) setRemoving(null);
            }}
            open
            title={translate(words.confirmTitle, {
              name: removing.displayName,
            })}
          >
            <BodyText>
              {translate(words.confirmBody, { name: removing.displayName })}
            </BodyText>
          </AppDialog>
        )
        : null}
    </>
  );
}
