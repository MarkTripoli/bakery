import type { ReleaseConfig } from "./bootstrap.ts";

export const RELEASE_CONFIG: ReleaseConfig | undefined = {
  origin: { kind: "github-releases", repository: "MarkTripoli/bakery" },
  trustRoot: [{
    keyId: "release-d12a7dd505803712",
    publicKey: "jhfc1Ton1Q0o5t6qw6W38kR+L2ocyDO8Ow/+vMCNcBE=",
  }],
  protocol: 2,
  stateFormat: 1,
};
