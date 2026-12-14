import type { AccountSwitchingRule } from "@bakery/contracts/behaviour-rules";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useBakeryApi } from "../api/context.tsx";
import {
  accountSwitchingRulesQueryOptions,
  organizationsListQueryOptions,
} from "../api/query.ts";
import { useSingleFlightSubmit } from "../app/auth-form.ts";
import {
  type AsyncKind,
  asyncKindForError,
  failureStatus,
  isConflictFailure,
  isForbiddenFailure,
} from "../app/async-state.ts";
import * as organizationSelection from "../app/organization-selection.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useUnsavedChanges } from "../app/unsaved-changes.tsx";
import {
  type AccountSwitchingOutcome,
  AccountSwitchingRules,
} from "../components/settings/account-switching-rules.tsx";
import { OrganizationSectionBreadcrumbs } from "../shell/SettingsShellSlots.tsx";
import { sameRules, withoutRule, withRule } from "./account-switching/model.ts";

type Edits = Readonly<{ version: number; rules: AccountSwitchingRule[] }>;

const NO_RULES: readonly AccountSwitchingRule[] = Object.freeze([]);
const PRECONDITION_REQUIRED = 428;

export function AccountSwitchingRulesPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();

  const stored = useQuery(accountSwitchingRulesQueryOptions(api, scope));
  const memberships = useQuery(organizationsListQueryOptions(api, scope));
  const [edits, setEdits] = useState<Edits | null>(null);
  const [outcome, setOutcome] = useState<AccountSwitchingOutcome>("idle");
  const intent = useRef<Readonly<{ key: string; edits: Edits }> | null>(null);

  const saved = stored.data?.rules ?? NO_RULES;
  const rules = edits?.rules ?? saved;
  const unsaved = edits !== null && !sameRules(edits.rules, saved);
  useUnsavedChanges(unsaved);

  const discard = () => {
    intent.current = null;
    setEdits(null);
    setOutcome("idle");
  };
  const reload = () => {
    discard();
    void stored.refetch();
    void memberships.refetch();
  };
  const change = (
    next: (held: readonly AccountSwitchingRule[]) => AccountSwitchingRule[],
  ) => {
    if (!stored.data) return;
    const version = stored.data.version;
    setOutcome((held) => held === "changed" ? held : "idle");
    setEdits((held) => ({
      version: held?.version ?? version,
      rules: next(held?.rules ?? saved),
    }));
  };

  const submit = async () => {
    if (edits === null || scope.organizationId === null) return;
    if (
      intent.current === null ||
      intent.current.edits.version !== edits.version ||
      !sameRules(intent.current.edits.rules, edits.rules)
    ) {
      intent.current = { key: crypto.randomUUID(), edits };
    }
    setOutcome("idle");
    const result = await api.accountSwitchingRules.put({
      organizationId: scope.organizationId,
      input: { rules: edits.rules },
      version: edits.version,
      idempotencyKey: intent.current.key,
    });
    if (result.ok) {
      queryClient.setQueryData(
        accountSwitchingRulesQueryOptions(api, scope).queryKey,
        result.data,
      );
      discard();
      setOutcome("saved");
      return;
    }
    if (
      isConflictFailure(result.error) ||
      failureStatus(result.error) === PRECONDITION_REQUIRED
    ) {
      intent.current = null;
      setOutcome("changed");
      return;
    }
    if (isForbiddenFailure(result.error)) {
      intent.current = null;
      setOutcome("forbidden");
      await memberships.refetch();
      return;
    }
    if (asyncKindForError(result.error) !== "offline") intent.current = null;
    setOutcome("failed");
  };
  const [pending, runSubmit] = useSingleFlightSubmit(submit);

  const role = memberships.data?.items.find((item) =>
    item.id === scope.organizationId
  )?.role;
  const reads = [memberships, stored];
  const failed = reads.find((read) => read.isError && read.data === undefined);
  const async: AsyncKind | null = scope.organizationId === null
    ? restoring ? "loading" : "empty"
    : role === "guest"
    ? "forbidden"
    : failed
    ? asyncKindForError(failed.error)
    : reads.some((read) => read.data === undefined)
    ? "loading"
    : null;

  return (
    <>
      <OrganizationSectionBreadcrumbs section="shell.navigation.accountSwitching" />
      <AccountSwitchingRules
        async={async}
        canEdit={role === "admin"}
        onPut={(rule) => change((held) => withRule(held, rule))}
        onReload={reload}
        onRemove={(id) => change((held) => withoutRule(held, id))}
        onSave={() => void runSubmit()}
        outcome={outcome}
        pending={pending}
        rules={rules}
        unsaved={unsaved}
      />
    </>
  );
}
