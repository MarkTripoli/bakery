import { readFile } from "node:fs/promises";
import process from "node:process";
import { text } from "node:stream/consumers";
import {
  fields,
  type Kind,
  splitMessages,
  validateDescription,
  validateReview,
} from "../../packages/contracts/src/description-policy.ts";
export * from "../../packages/contracts/src/description-policy.ts";

if (import.meta.main) {
  const [kind, path] = process.argv.slice(2);
  if (
    !(Object.hasOwn(fields, kind ?? "") || kind === "review") || !path ||
    process.argv.length !== 4
  ) {
    console.error("Usage: validate.ts issue|epic|pr|review <body.md|->");
    process.exit(2);
  }
  const body = path === "-"
    ? await text(process.stdin)
    : await readFile(path, "utf8");
  const { errors, pending } = splitMessages(
    kind === "review"
      ? validateReview(body)
      : validateDescription(kind as Kind, body),
  );
  console.log(JSON.stringify({ ok: errors.length === 0, errors, pending }));
  if (errors.length) process.exit(1);
}
