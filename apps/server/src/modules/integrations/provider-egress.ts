import { isIP } from "node:net";
import { MAX_RESPONSE_BYTES } from "@bakery/integration-sdk";
import {
  isNeverPublicHostName,
  isNonPublicIp,
  normalizeHost,
} from "../../platform/telemetry-destinations/address-policy.ts";
import { createPinnedFetch } from "../../platform/telemetry-destinations/pinned-fetch.ts";
import type { OAuth2Fetch } from "./oauth2-connect.ts";

export class ProviderAddressRefused extends Error {
  constructor() {
    super("provider address is not public");
  }
}

export function providerTargetIsPublic(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  const host = normalizeHost(url.hostname);
  if (isNeverPublicHostName(host)) return false;
  return isIP(host) === 0 || !isNonPublicIp(host);
}

export function assertPublicProviderTarget(url: URL): void {
  if (!providerTargetIsPublic(url)) throw new ProviderAddressRefused();
}

export function createProviderFetch(): OAuth2Fetch {
  const pinned = createPinnedFetch({ maxBodyBytes: MAX_RESPONSE_BYTES + 1 });
  return (input, init) => pinned(input, init);
}
