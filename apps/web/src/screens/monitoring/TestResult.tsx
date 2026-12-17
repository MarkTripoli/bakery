import { DataText } from "@/components/page-layout";
import { Notice } from "@/components/page-layout";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { plainAnswer } from "./alerts-display.ts";

type Outcome = {
  readonly ok: boolean;
  readonly status: number | null;
  readonly reason: string | null;
  readonly answer: string | null;
  readonly tookMs: number;
};

export type TestState<Notice extends string> =
  | { readonly state: "sending" }
  | { readonly state: "done"; readonly result: Outcome }
  | { readonly state: "failed"; readonly notice: Notice }
  | null;

export type TestWords = {
  readonly passed: MessageKey;
  readonly passedBody: MessageKey;
  readonly failed: MessageKey;
  readonly failedBody?: MessageKey;
  readonly took: MessageKey;
};

export function TestResult<Notice extends string>(
  { test, notices, words }: {
    readonly test: TestState<Notice>;
    readonly notices: Readonly<Record<Notice, MessageKey>>;
    readonly words: TestWords;
  },
) {
  const { translate } = useI18n();
  if (test === null || test.state === "sending") return null;
  if (test.state === "failed") {
    return (
      <Notice tone="error">
        {translate(notices[test.notice])}
      </Notice>
    );
  }
  const result = test.result;
  if (result.ok) {
    return (
      <Notice tone="success">
        <strong>{translate(words.passed)}</strong>{" "}
        {translate(words.passedBody, {
          status: result.status ?? 0,
          ms: result.tookMs,
        })}
      </Notice>
    );
  }
  const answer = plainAnswer(result.answer);
  return (
    <Notice tone="error">
      <strong>{translate(words.failed)}</strong>{" "}
      {result.status !== null && words.failedBody !== undefined
        ? translate(words.failedBody, {
          status: result.status,
          ms: result.tookMs,
        })
        : `${result.reason ?? ""} ${
          translate(words.took, { ms: result.tookMs })
        }`}
      {answer !== null ? <DataText>{answer}</DataText> : null}
    </Notice>
  );
}
