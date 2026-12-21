import { timingSafeEqual } from "node:crypto";
import { sha256Hex } from "../../../platform/canonical-json.ts";
import type { AutomationTrigger, TriggerDraft } from "./trigger.ts";

export type SealedTrigger = Readonly<{
  trigger: AutomationTrigger;
  secret: string | null;
}>;

const SECRET_PREFIX = "whsec_";
const SECRET_BYTES = 32;
const BEARER = /^Bearer ([^\s]+)$/i;

export function generateTriggerSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
  return SECRET_PREFIX +
    [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sealTrigger(
  draft: TriggerDraft,
  generate: () => string = generateTriggerSecret,
): Promise<SealedTrigger> {
  if (draft.type !== "webhook" && draft.type !== "form") {
    return { trigger: draft, secret: null };
  }
  const secret = generate();
  const secretDigest = await sha256Hex(secret);
  return { trigger: { ...draft, secretDigest }, secret };
}

export function presentedSecret(header: string | null): string | null {
  if (header === null) return null;
  return BEARER.exec(header.trim())?.[1] ?? null;
}

export async function secretMatches(
  presented: string | null,
  storedDigest: string | null,
): Promise<boolean> {
  const presentedDigest = Buffer.from(await sha256Hex(presented ?? ""), "hex");
  const stored = Buffer.from(storedDigest ?? "0".repeat(64), "hex");
  const equal = presentedDigest.length === stored.length &&
    timingSafeEqual(presentedDigest, stored);
  return equal && presented !== null && storedDigest !== null;
}
