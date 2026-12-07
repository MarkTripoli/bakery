switch (process.argv[2]) {
  case "api": {
    const { createDraftIsolation } = await import(
      "../../apps/server/src/modules/knowledge/draft-isolation.ts"
    );
    await createDraftIsolation().initialize("Bakery native deployment probe");
    console.log("NATIVE_API_SYSTEMD_ISOLATION_PROVED");
    break;
  }
  default:
    throw new Error("EXPECTED_API_PROBE");
}
