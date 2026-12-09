import { boundImplementInstructions as cut } from "@bakery/contracts/workflow-presets";

export const RESPONSE_MAX_BYTES = 1_000_000;

const CONTROL_OR_BIDI = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

export const oneLine = (value: string, max: number) =>
  cut(value.replace(CONTROL_OR_BIDI, " ").replace(/\s+/g, " ").trim(), max);

export const timestampOf = (value: string | undefined) =>
  value !== undefined && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : "unknown time";

export const isTimeout = (reason: unknown) =>
  reason instanceof DOMException && reason.name === "TimeoutError";

export async function boundedText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > RESPONSE_MAX_BYTES) return null;
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    received += part.value.byteLength;
    if (received > RESPONSE_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(part.value, { stream: true });
  }
  return text + decoder.decode();
}
