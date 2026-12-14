import type { JSX } from "react";
import { EntryRefusal, type SessionRefusal } from "../../app/auth-required.tsx";

function specimen(refusal: SessionRefusal): () => JSX.Element {
  return () => <EntryRefusal refusal={refusal} />;
}

export const refusalSpecimens: Readonly<Record<string, () => JSX.Element>> = {
  forbidden: specimen("forbidden"),
  "auth-required": specimen("signedOut"),
  "factor-required": specimen("factorRequired"),
};
