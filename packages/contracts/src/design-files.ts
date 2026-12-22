import { z } from "zod";

const MIB = 1024 * 1024;

export const DESIGN_FILE_LIMITS = Object.freeze({
  maxFiles: 40,
  maxFileBytes: 10 * MIB,
  maxStepBytes: 50 * MIB,
});

export const DESIGN_OUTPUT_FOLDER = "out";

export const DesignFileKindSchema = z.enum(["mock", "image", "spec"]).describe(
  "What a file a design step wrote is: mock is a self-contained HTML page, image is a rendered or drawn picture, spec is a written design specification in Markdown.",
);
export type DesignFileKind = z.infer<typeof DesignFileKindSchema>;

export const DesignFileRuleSchema = z.object({
  kind: DesignFileKindSchema,
  artifactType: z.enum(["design", "image"]).describe(
    "The artifact type the file is published under: a mock and a spec are design artifacts, a picture is an image artifact.",
  ),
  mediaType: z.string().min(1).max(100).describe(
    "The media type the file is published with, decided by its extension.",
  ),
}).strict().describe(
  "How one file a design step wrote under out/ is published as an artifact of the run.",
);
export type DesignFileRule = z.infer<typeof DesignFileRuleSchema>;

const mock = (mediaType: string): DesignFileRule => ({
  kind: "mock",
  artifactType: "design",
  mediaType,
});
const image = (mediaType: string): DesignFileRule => ({
  kind: "image",
  artifactType: "image",
  mediaType,
});
const spec = (mediaType: string): DesignFileRule => ({
  kind: "spec",
  artifactType: "design",
  mediaType,
});

export const DESIGN_FILE_RULES: Readonly<Record<string, DesignFileRule>> =
  Object.freeze({
    ".html": mock("text/html"),
    ".htm": mock("text/html"),
    ".png": image("image/png"),
    ".jpg": image("image/jpeg"),
    ".jpeg": image("image/jpeg"),
    ".webp": image("image/webp"),
    ".md": spec("text/markdown"),
  });

export const DESIGN_FILE_EXTENSIONS: readonly string[] = Object.freeze(
  Object.keys(DESIGN_FILE_RULES),
);

export function designFileRule(path: string): DesignFileRule | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const extension = name.slice(dot);
  return Object.hasOwn(DESIGN_FILE_RULES, extension)
    ? DESIGN_FILE_RULES[extension]
    : undefined;
}

export function isHtmlMediaType(mediaType: string): boolean {
  const base = mediaType.split(";", 1).at(0) ?? "";
  return base.trim().toLowerCase() === "text/html";
}
