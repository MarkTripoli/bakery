import {
  isRepositoryCheckRefusal,
  REPOSITORY_CHECK_IN_PROGRESS,
  type RepositoryCheckRefusal,
} from "@bakery/contracts/source-reasons";
import type { ApiFailure } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type RepositoryCheckReason =
  | RepositoryCheckRefusal
  | typeof REPOSITORY_CHECK_IN_PROGRESS;

const NEEDS_A_MACHINE: ReadonlySet<RepositoryCheckReason> = new Set([
  "repository_check_no_machine",
  "repository_check_machine_offline",
]);

export function repositoryCheckReasonOf(
  failure: ApiFailure,
): RepositoryCheckReason | null {
  if (failure.kind !== "problem") return null;
  const { reason } = failure.problem;
  if (reason === REPOSITORY_CHECK_IN_PROGRESS) return reason;
  return isRepositoryCheckRefusal(reason) ? reason : null;
}

export function RepositoryCheckNextStep(
  { reason, repositoryId }: {
    readonly reason: RepositoryCheckReason;
    readonly repositoryId: string | null;
  },
) {
  const { translate: t } = useI18n();
  return (
    <span data-repository-check={reason}>
      {t(`tasks.repositoryCheck.${reason}`)}
      {NEEDS_A_MACHINE.has(reason)
        ? (
          <>
            {" "}
            <RouterLink to="/machines">
              {t("tasks.repositoryCheck.openMachines")}
            </RouterLink>
          </>
        )
        : reason !== REPOSITORY_CHECK_IN_PROGRESS && repositoryId !== null
        ? (
          <>
            {" "}
            <RouterLink
              params={{ repositoryId }}
              search={{ check: undefined, settings: true }}
              to="/projects/repositories/$repositoryId"
            >
              {t("tasks.repositoryCheck.openRepository")}
            </RouterLink>
          </>
        )
        : null}
    </span>
  );
}
