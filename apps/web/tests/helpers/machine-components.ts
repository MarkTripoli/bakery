const AGENT_KEY_OF_CAPABILITY: Readonly<Record<string, string>> = {
  claude: "claude_code",
  codex: "codex",
  pi: "pi",
};

export function agentComponentsOf(capabilities: unknown) {
  const keys = Array.isArray(capabilities)
    ? capabilities.flatMap((capability) => {
      const key = AGENT_KEY_OF_CAPABILITY[String(capability)];
      return key === undefined ? [] : [key];
    })
    : [];
  return keys.map((agentKey) => ({
    id: crypto.randomUUID(),
    componentKey: `harness.${agentKey}`,
    paymentMethods: ["subscription"],
    kind: "harness",
    actualVersion: "1.0.0",
    actualDigest: null,
    installOwner: "external",
    adapterVersion: "1",
    availableVersion: null,
    channel: null,
    observedAt: "2026-01-01T00:00:00.000Z",
    maintenanceSupport: null,
    agentKey,
    signIn: "signed_in",
  }));
}

export function componentsRouteFor(
  workers: readonly Readonly<{ id: string; capabilities?: unknown }>[],
  pathname: string,
) {
  const match = /^\/v1\/workers\/([^/]+)\/components$/.exec(pathname);
  if (match === null) return null;
  const worker = workers.find((item) => item.id === match[1]);
  return {
    items: worker === undefined ? [] : agentComponentsOf(worker.capabilities),
    nextCursor: null,
  };
}
