import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import type { SkillResponse, SkillVersionResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { sayAboutSkill } from "./SkillActions.tsx";

function failureKey(error: unknown) {
  if (asyncKindForError(error) === "offline") {
    return "library.skill.failure.offline";
  }
  switch (failureStatus(error)) {
    case 403:
      return "library.skill.failure.forbidden";
    case 412:
      return "library.skill.failure.conflict";
    default:
      return "library.skill.failure.failed";
  }
}

export function SkillUseVersion(
  { skill, version }: {
    readonly skill: SkillResponse;
    readonly version: SkillVersionResponse;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const intent = useRef<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const number = version.revision;
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["protected"] });
  const use = useMutation({
    mutationKey: ["skills.setActiveVersion"],
    mutationFn: async () => {
      const result = await api.setSkillActiveVersion({
        organizationId: scope.organizationId as string,
        id: skill.id,
        versionId: version.id,
        version: skill.version,
        idempotencyKey: intent.current ??= crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: async () => {
      intent.current = null;
      sayAboutSkill(translate("library.skill.use.done", { number }));
      setOpen(false);
      await refresh();
      focusAfterPaint(() =>
        globalThis.document.querySelector<HTMLElement>(
          `[data-version="${version.id}"]`,
        )
      );
    },
    onError: (error) => {
      const status = failureStatus(error);
      if (status !== null && status < 500) intent.current = null;
      void refresh();
    },
  });
  const close = () => {
    setOpen(false);
    focusAfterPaint(() => opener.current);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          aria-label={translate("library.skill.use.actionNamed", { number })}
          className="pointer-coarse:h-11"
          onClick={(event) => {
            opener.current = event.currentTarget;
            intent.current = null;
            use.reset();
            setOpen(true);
          }}
          variant="outline"
        >
          {translate("library.skill.use.action")}
        </Button>
      </div>
      {open
        ? (
          <ArtifactAlertDialog
            busy={use.isPending}
            cancelAction={
              <Button
                className="pointer-coarse:h-11"
                onClick={close}
                variant="outline"
              >
                {translate("core.actions.cancel")}
              </Button>
            }
            confirmAction={
              <Button
                aria-busy={use.isPending || undefined}
                className="pointer-coarse:h-11"
                disabled={use.isPending}
                onClick={() => use.mutate()}
              >
                {use.isPending
                  ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                  : null}
                {translate("library.skill.use.actionNamed", { number })}
              </Button>
            }
            onOpenChange={(next) => !next && !use.isPending && close()}
            open
            title={translate("library.skill.use.actionNamed", { number })}
          >
            <div className="flex flex-col gap-2">
              <p className="text-sm">
                {translate("library.skill.use.body", { number })}
              </p>
              {use.isError
                ? (
                  <ArtifactNotice tone="error">
                    {translate(failureKey(use.error), { name: skill.name })}
                  </ArtifactNotice>
                )
                : null}
            </div>
          </ArtifactAlertDialog>
        )
        : null}
    </>
  );
}
