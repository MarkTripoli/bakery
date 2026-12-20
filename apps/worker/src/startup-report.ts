import { readWorkerEnrollmentToken, type WorkerConfig } from "./config.ts";

const REPORT_TIMEOUT_MS = 3_000;
const REASON_PATTERN = /^[A-Z0-9_.:-]{1,100}$/;
const QUOTED_PATH = /'(\/[^'\r\n]{1,500})'/;
const MESSAGE_LIMIT = 300;

type ReportFetcher = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{ status: number }>;

export type StartupReportResult = "sent" | "skipped" | "failed";

export function missingPathFromDiagnostic(
  diagnostic: string | undefined,
): string | undefined {
  return diagnostic?.match(QUOTED_PATH)?.[1];
}

function setupCodeOf(
  config: Pick<
    WorkerConfig,
    "enrollmentToken" | "enrollmentTokenPath" | "enrollmentTokenFromDescriptor"
  >,
): string | undefined {
  if (config.enrollmentToken) return config.enrollmentToken;
  if (!config.enrollmentTokenPath) return undefined;
  try {
    return readWorkerEnrollmentToken({
      path: config.enrollmentTokenPath,
      fromDescriptor: config.enrollmentTokenFromDescriptor,
    });
  } catch {
    return undefined;
  }
}

export async function reportStartupFailure(input: {
  config: Pick<
    WorkerConfig,
    | "serverUrl"
    | "enrollmentToken"
    | "enrollmentTokenPath"
    | "enrollmentTokenFromDescriptor"
  >;
  reason: string;
  diagnostic?: string;
  fetcher?: ReportFetcher;
}): Promise<StartupReportResult> {
  const setupCode = setupCodeOf(input.config);
  if (!setupCode || !REASON_PATTERN.test(input.reason)) return "skipped";
  const path = missingPathFromDiagnostic(input.diagnostic);
  const message = Array.from(
    input.diagnostic ?? input.reason,
    (char) => {
      const code = char.charCodeAt(0);
      return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : char;
    },
  ).join("").slice(0, MESSAGE_LIMIT);
  const fetcher: ReportFetcher = input.fetcher ?? fetch;
  try {
    const response = await fetcher(
      `${
        input.config.serverUrl.replace(/\/+$/, "")
      }/v1/worker/startup-failures`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          setupCode,
          reason: input.reason,
          ...(path === undefined ? {} : { path }),
          message,
        }),
        signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
      },
    );
    return response.status >= 200 && response.status < 300 ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
