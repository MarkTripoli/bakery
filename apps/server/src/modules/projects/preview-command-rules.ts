import { type PackageFile, parseObject } from "./check-host-rules.ts";

export type PreviewCommandRefusal =
  | "preview_command_empty"
  | "preview_command_multiline";

export type PreviewCommandVerdict =
  | { readonly ok: true; readonly command: string | null }
  | { readonly ok: false; readonly reason: PreviewCommandRefusal };

export function validatePreviewCommand(
  command: string | null,
): PreviewCommandVerdict {
  if (command === null) return { ok: true, command: null };
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "preview_command_empty" };
  }
  if (/[\r\n\u2028\u2029]/.test(trimmed)) {
    return { ok: false, reason: "preview_command_multiline" };
  }
  return { ok: true, command: trimmed };
}

export type PreviewCommandSource = "package.json" | "deno.json";

export type PreviewCommandDefault = {
  readonly command: string | null;
  readonly source: PreviewCommandSource | null;
  readonly readable: boolean;
};

const ROOT_MANIFEST = /^(package\.json|deno\.jsonc?)$/;
const LOCKFILE_RUNNERS: readonly (readonly [RegExp, string])[] = [
  [/^pnpm-lock\.yaml$/, "pnpm dev"],
  [/^yarn\.lock$/, "yarn dev"],
  [/^bun\.lockb?$/, "bun run dev"],
];
const NPM_RUNNER = "npm run dev";

export const PREVIEW_LOCKFILE_NAME =
  /^(?:pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|package-lock\.json)$/;

function hasScript(manifest: Record<string, unknown>, key: string): boolean {
  const scripts = manifest[key];
  if (scripts === null || typeof scripts !== "object") return false;
  const dev = (scripts as Record<string, unknown>).dev;
  return typeof dev === "string" ? dev.trim().length > 0 : false;
}

export function detectPreviewCommandDefault(
  files: readonly PackageFile[],
): PreviewCommandDefault {
  const rootFiles = files.filter((file) => !file.path.includes("/"));
  const manifests = rootFiles.filter((file) => ROOT_MANIFEST.test(file.path));
  const packageJson = manifests.find((file) => file.path === "package.json");
  const denoJson = manifests.find((file) => file.path.startsWith("deno.json"));
  let readable = true;
  if (packageJson !== undefined) {
    const manifest = packageJson.text === null
      ? null
      : parseObject(packageJson.text, false);
    if (manifest === null) readable = false;
    else if (hasScript(manifest, "scripts")) {
      const runner = LOCKFILE_RUNNERS.find(([pattern]) =>
        rootFiles.some((file) =>
          pattern.test(file.path)
        )
      )?.[1] ?? NPM_RUNNER;
      return { command: runner, source: "package.json", readable };
    }
  }
  if (denoJson !== undefined) {
    const manifest = denoJson.text === null
      ? null
      : parseObject(denoJson.text, true);
    if (manifest === null) readable = false;
    else if (hasScript(manifest, "tasks")) {
      return { command: "deno task dev", source: "deno.json", readable };
    }
  }
  return { command: null, source: null, readable };
}

export type PreviewCommandState = {
  readonly command: string | null;
  readonly defaultCommand: string | null;
};

export function effectivePreviewCommand(state: PreviewCommandState): {
  readonly command: string | null;
  readonly source: "custom" | "default" | "none";
} {
  if (state.command !== null) {
    return { command: state.command, source: "custom" };
  }
  if (state.defaultCommand !== null) {
    return { command: state.defaultCommand, source: "default" };
  }
  return { command: null, source: "none" };
}
