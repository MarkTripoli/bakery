import { createHmac } from "node:crypto";

type AddressedStart = Readonly<{
  organizationId: string;
  workflowId: string;
  startId: string;
  key: string;
}>;

const TOKEN_PURPOSE = "bakery.workflow-start.address.v1";
const SIGNING_PURPOSE = "bakery.workflow-start.signing.v1";
export const SIGNING_SECRET_PREFIX = "bkwhsec_";
export const START_SIGNATURE_HEADER = "x-bakery-signature";
export const START_DELIVERY_HEADER = "idempotency-key";
export const START_TIMESTAMP_HEADER = "x-bakery-timestamp";
export const START_TIMESTAMP_TOLERANCE_SECONDS = 300;

function derived(secret: string, purpose: string, start: AddressedStart) {
  return createHmac("sha256", secret).update(
    [
      purpose,
      start.organizationId,
      start.workflowId,
      start.startId,
      start.key,
    ].join("\u0000"),
  ).digest("base64url");
}

export function startAddressToken(
  secret: string,
  start: AddressedStart,
): string {
  return derived(secret, TOKEN_PURPOSE, start);
}

export function startSigningSecret(
  secret: string,
  start: AddressedStart,
): string {
  return SIGNING_SECRET_PREFIX + derived(secret, SIGNING_PURPOSE, start);
}

export function startAddressPaths(
  workflowId: string,
  startId: string,
  token: string,
): Readonly<{ hook: string; form: string; formPage: string }> {
  const tail = `${workflowId}/${startId}/${token}`;
  return {
    hook: `/v1/workflow-hooks/${tail}`,
    form: `/v1/workflow-forms/${tail}`,
    formPage: `/forms/${tail}`,
  };
}
