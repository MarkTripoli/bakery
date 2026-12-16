import { captureSiteStoryCases } from "./capture-site-stories.mjs";
import { WORKER_DARK_RUNTIME_CASE_IDS } from "./worker-dark-runtime-context.mjs";

export const captureWorkerDarkCases = (options = {}) =>
  captureSiteStoryCases({
    ...options,
    manifestName: "worker-dark",
    runtimeCaseIds: WORKER_DARK_RUNTIME_CASE_IDS,
  });

if (import.meta.main) await captureWorkerDarkCases();
