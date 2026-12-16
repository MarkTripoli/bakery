import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type { SkillResponse, SkillSourceCheck } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  skillSourceCheckQueryOptions,
  skillSourceQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { importFailureKind } from "./skill-source-state.ts";
import { shortRevision } from "./skill-update-state.ts";

export function useCheckedWhen() {
  const { locale, timeZone } = useI18n();
  return (iso: string | null) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(iso === null ? new Date() : new Date(iso));
}

export function updateFailureKind(
  code: string | null,
  revision: string,
  archive: boolean,
) {
  const kind = importFailureKind(code, "", revision, archive);
  if (kind === "invalidArchiveAtTop") return "invalidArchiveUpdate";
  return kind === "invalidAtTop" ? "invalidUpdate" : kind;
}

export function useSourceProblemSentence() {
  const { translate } = useI18n();
  return (check: SkillSourceCheck, address: string, archive: boolean) => {
    const kind = updateFailureKind(
      check.problem,
      check.requestedRevision,
      archive,
    );
    const host = URL.canParse(address) ? new URL(address).host : address;
    return translate(`library.skills.add.failure.${kind}`, {
      address,
      host,
      revision: shortRevision(check.requestedRevision),
    });
  };
}

export function SkillSourceCheckControl(
  { skill, address, archive }: {
    readonly skill: SkillResponse & { readonly activeVersionId: string };
    readonly address: string;
    readonly archive: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const when = useCheckedWhen();
  const problemSentence = useSourceProblemSentence();
  const check = useQuery({
    ...skillSourceCheckQueryOptions(
      api,
      scope,
      skill.id,
      skill.activeVersionId,
    ),
    enabled: false,
  });
  const queryClient = useQueryClient();
  const checkNow = async () => {
    await check.refetch();
    await queryClient.invalidateQueries({
      queryKey: skillSourceQueryOptions(api, scope, skill.sourceId ?? "")
        .queryKey,
    });
  };
  const checkButton = (label: string) => (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        aria-busy={check.isFetching || undefined}
        disabled={check.isFetching}
        onClick={() => void checkNow()}
        variant="outline"
      >
        {check.isFetching
          ? <Loader2Icon aria-hidden="true" className="animate-spin" />
          : null}
        {label}
      </Button>
    </div>
  );
  const result = check.data;
  if (check.isError && !check.isFetching) {
    const error = check.error;
    const noSource = error.kind === "problem" &&
      error.problem.status === 409 &&
      error.problem.reason !== "skill_changed_during_source_check";
    return (
      <div className="flex flex-col gap-2">
        <ArtifactNotice tone="error">
          {translate(
            noSource
              ? "library.skills.update.noSource"
              : "library.skills.update.checkFailed",
          )}
        </ArtifactNotice>
        {noSource
          ? null
          : checkButton(translate("library.skills.update.checkAgain"))}
      </div>
    );
  }
  if (result === undefined) {
    return checkButton(translate("library.skills.update.check"));
  }
  if (result.status === "unreachable") {
    return (
      <div className="flex flex-col gap-2">
        <ArtifactNotice tone="warning">
          {problemSentence(result, address, archive)}{" "}
          {translate("library.skills.update.stillWorks")}
        </ArtifactNotice>
        {checkButton(translate("library.skills.update.checkAgain"))}
      </div>
    );
  }
  if (result.status === "update_available") {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm" role="status">
          {translate("library.skills.update.available")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() =>
              void navigate({
                to: "/library/skills/$skillId/update",
                params: { skillId: skill.id },
              })}
          >
            {translate("library.skills.update.review")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm" role="status">
        {translate("library.skills.update.current", {
          revision: shortRevision(result.requestedRevision),
          time: when(result.lastCheckedAt),
        })}
      </p>
      {checkButton(translate("library.skills.update.checkAgain"))}
    </div>
  );
}
