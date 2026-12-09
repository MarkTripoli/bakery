import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as organizationSelection from "../app/organization-selection.ts";
import {
  useProtectedScope,
  useQueryScopeController,
} from "../app/query-scope-context.tsx";
import { useUnsavedChangeCount } from "../app/unsaved-changes.tsx";

export type OrganizationSwitch = {
  readonly asking: boolean;
  readonly request: (organizationId: string) => void;
  readonly confirm: () => void;
  readonly cancel: () => void;
};

export function useOrganizationSwitch(): OrganizationSwitch {
  const navigate = useNavigate();
  const queryScope = useQueryScopeController();
  const current = useProtectedScope().organizationId;
  const unsaved = useUnsavedChangeCount();
  const [pending, setPending] = useState<string | null>(null);

  const switchTo = async (organizationId: string) => {
    await navigate({ to: "/", ignoreBlocker: true });
    queryScope.setIdentity(organizationId);
    organizationSelection.remember(organizationId);
  };

  return {
    asking: pending !== null,
    request: (organizationId) => {
      if (organizationId === current) return;
      if (unsaved > 0) setPending(organizationId);
      else void switchTo(organizationId);
    },
    confirm: () => {
      if (pending === null) return;
      setPending(null);
      void switchTo(pending);
    },
    cancel: () => setPending(null),
  };
}
