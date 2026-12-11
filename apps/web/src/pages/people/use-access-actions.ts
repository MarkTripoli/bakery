import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MessageKey } from "@bakery/i18n";
import type { ApiFailure, ApiResult } from "../../api/client.ts";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { protectedQueryKey } from "../../app/query-scope.ts";
import type { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useIdempotentIntent } from "../../app/use-idempotent-intent.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { Notice } from "./people-shared.ts";

export function useAccessActions(
  scoped: ReturnType<typeof useProtectedScope>,
) {
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const intent = useIdempotentIntent();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async (...names: string[]) => {
    await Promise.all(
      names.map((name) =>
        queryClient.invalidateQueries({
          queryKey: protectedQueryKey(scoped, `access.${name}`, {}),
        })
      ),
    );
  };

  const failure = (error: ApiFailure, fallback: MessageKey): string => {
    const status = failureStatus(error);
    const code = error.kind === "problem" ? error.problem.code : null;
    if (code === "SESSION_REQUIRED") {
      return translate("settings.orgAccess.error.sessionRequired");
    }
    if (status === 409 && code === "STATE_CONFLICT") {
      return translate("settings.orgAccess.error.conflict");
    }
    if (status === 409 || status === 412) {
      return translate("settings.orgAccess.error.stale");
    }
    if (asyncKindForError(error) === "forbidden") {
      return translate("settings.orgAccess.error.forbidden");
    }
    return translate(fallback);
  };

  const act = async (
    work: () => Promise<ApiResult<unknown>>,
    done: MessageKey,
    fallback: MessageKey,
    names: string[],
    handled?: (error: ApiFailure) => boolean,
  ): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      const result = await work();
      if (result.ok) {
        intent.reset();
        setNotice({ tone: "success", text: translate(done) });
        await refresh(...names);
        return true;
      }
      if (handled?.(result.error) !== true) {
        setNotice({ tone: "error", text: failure(result.error, fallback) });
      }
      await refresh(...names);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    act,
    busy,
    failure,
    intent,
    notice,
    refresh,
    setBusy,
    setNotice,
  };
}
