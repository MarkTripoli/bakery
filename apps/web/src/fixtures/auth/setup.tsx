import type { JSX } from "react";
import { SetupScreen } from "../../screens/SetupScreen.tsx";

/** Paper `setup` — `default` (bootstrap pending) and `ready` (bootstrapped). */
export const setupSpecimens: Readonly<Record<string, () => JSX.Element>> = {
  default: () => (
    <SetupScreen
      onBackToSignIn={() => {}}
      onContinue={() => {}}
      onRetry={() => {}}
      state="default"
    />
  ),
  ready: () => (
    <SetupScreen
      onBackToSignIn={() => {}}
      onContinue={() => {}}
      onRetry={() => {}}
      state="ready"
    />
  ),
};
