import { useState } from "react";
import type { BakeryApiClient } from "../api/client.ts";
import type { AccountLine } from "./machine-accounts.ts";

export type AccountActions = Readonly<{
  checkingId: string | null;
  checkFailedId: string | null;
  signOutLine: AccountLine | null;
  signingOut: boolean;
  signOutFailed: boolean;
  check: (line: AccountLine) => void;
  openSignOut: (line: AccountLine) => void;
  closeSignOut: () => void;
  confirmSignOut: () => void;
}>;

export function useAccountActions(options: {
  api: BakeryApiClient;
  organizationId: string;
  machineId: string;
  onChanged: () => Promise<void> | void;
}): AccountActions {
  const { api, organizationId, machineId, onChanged } = options;
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [checkFailedId, setCheckFailedId] = useState<string | null>(null);
  const [signOutLine, setSignOutLine] = useState<AccountLine | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);

  const check = (line: AccountLine) => {
    const bindingId = line.row.binding?.id;
    if (bindingId === undefined || checkingId !== null) return;
    setCheckingId(bindingId);
    setCheckFailedId(null);
    void api.workerProviderBindings.check({
      organizationId,
      workerId: machineId,
      bindingId,
      idempotencyKey: crypto.randomUUID(),
    }).then(
      (result) => {
        if (!result.ok) setCheckFailedId(bindingId);
      },
      () => setCheckFailedId(bindingId),
    ).then(() => onChanged()).finally(() => setCheckingId(null));
  };

  const confirmSignOut = () => {
    const bindingId = signOutLine?.row.binding?.id;
    if (bindingId === undefined || signingOut) return;
    setSigningOut(true);
    setSignOutFailed(false);
    void api.workerProviderBindings.signOut({
      organizationId,
      workerId: machineId,
      bindingId,
      idempotencyKey: crypto.randomUUID(),
    }).then(
      async (result) => {
        if (!result.ok) {
          setSignOutFailed(true);
          return;
        }
        setSignOutLine(null);
        await onChanged();
      },
      () => setSignOutFailed(true),
    ).finally(() => setSigningOut(false));
  };

  return {
    checkingId,
    checkFailedId,
    signOutLine,
    signingOut,
    signOutFailed,
    check,
    openSignOut: (line) => {
      setSignOutFailed(false);
      setSignOutLine(line);
    },
    closeSignOut: () => {
      if (!signingOut) setSignOutLine(null);
    },
    confirmSignOut,
  };
}
