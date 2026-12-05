/**
 * Turns a job assignment's pinned inputs into the files a step reads.
 *
 * The assignment carries `contextInputs`: slot, path, digest, size and media
 * type, pinned at admission. This module is the wire between that and
 * `materializeContext`, which writes bytes and then the index. It exists as its
 * own step because the two halves have different sources of truth: the
 * assignment says what the bytes should be, and the fetcher is the only thing
 * that can produce them. Keeping them apart means the writer never has to know
 * how bytes arrive, and the fetcher never has to know how they are laid out.
 *
 * Every value the index needs comes from the assignment. Nothing here derives a
 * path, a digest or a media type, because a value derived twice is a value that
 * can disagree with itself.
 */

import {
  filesWorkspaceRevision,
  WORKSPACE_REVISION_PREFIX,
} from "@bakery/contracts/workspace-contract";
import type { JobAssignment } from "./types.ts";
import type { AttemptContextSlice } from "./client.ts";
import type {
  ContextDocument,
  ContextFactEntry,
  ContextInputEntry,
  ContextSeatMemory,
  LazyContextInputEntry,
} from "./context-document.ts";
import {
  MAX_FETCHED_LARGE_INPUT_BYTES,
  readWholeByRange,
} from "./large-inputs.ts";
import { inputHeadings } from "./context-headings.ts";
import {
  type ContextMaterializeFault,
  materializeContext,
} from "./context-materialize.ts";

type ContextPin = NonNullable<JobAssignment["contextInputs"]>[number];

export type ServedBytes = Readonly<
  & { digest: string }
  & ({ contentBase64: string } | { load: () => Promise<Uint8Array> })
>;

export function servedItem(
  versionId: string,
  item: Readonly<
    { digest: string; sizeBytes: number; contentBase64?: string }
  >,
  readRange: AttemptContextSlice["readRange"],
): ServedBytes {
  const { digest, sizeBytes, contentBase64 } = item;
  if (contentBase64 !== undefined) return { digest, contentBase64 };
  return {
    digest,
    load: async () => {
      if (readRange === undefined) {
        throw new Error(
          `the attempt context served ${versionId} without bytes or a range reader`,
        );
      }
      return await readWholeByRange(readRange, versionId, sizeBytes);
    },
  };
}

export function servedBytes(
  slice: AttemptContextSlice,
): readonly ServedBytes[] {
  return [
    ...slice.inputs.map((item) =>
      servedItem(item.artifactVersionId, item, slice.readRange)
    ),
    ...(slice.files ?? []).map((item) =>
      servedItem(item.fileVersionId, item, slice.readRange)
    ),
  ];
}

export function inputBytes(item: ServedBytes): Promise<Uint8Array> {
  return "load" in item
    ? item.load()
    : Promise.resolve(decodeContextInput(item));
}

/**
 * Produces the bytes one pinned input describes.
 *
 * It takes the whole pin rather than an id, so the adapter never has to know
 * how the bytes are obtained. That mattered when no fetch route existed and it
 * still does: the route serves every pinned input of an attempt at once, keyed
 * by version, so a caller keyed by the pin can take either shape.
 */
export type PinnedBytesFetcher = (pin: ContextPin) => Promise<Uint8Array>;

export function decodeContextInput(
  item: Readonly<{ contentBase64: string }>,
): Uint8Array {
  const binary = atob(item.contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Builds a fetcher over the route that serves an attempt's pinned inputs.
 *
 * The route answers for the whole attempt at once, so the list is read once and
 * then keyed by DIGEST. That is the only value the two sides share: the served
 * items carry an artifact version id and the assignment's pins do not, so a
 * version-keyed lookup would have nothing to look up on the pin side. Keying by
 * digest is also the safer key - a served item whose bytes are not the bytes the
 * pin describes is what `materializeContext` refuses, and it can only refuse
 * that if the lookup finds the item.
 *
 * A pin the route did not serve is an error rather than empty bytes: the
 * assignment and the server disagree about what was pinned, and writing an
 * empty file would turn that disagreement into a digest mismatch blamed on the
 * wrong side.
 */
export async function fetcherForAttempt(
  readAttemptContext: () => Promise<readonly ServedBytes[]>,
): Promise<PinnedBytesFetcher> {
  const served = new Map<string, ServedBytes>();
  for (const item of await readAttemptContext()) {
    served.set(item.digest, item);
  }
  return (pin) => {
    if (pin.entryKind === "folder") {
      throw new Error(
        `input ${pin.slot} is a folder; its files are read one at a time, never as one file`,
      );
    }
    const item = served.get(pin.digest);
    if (item === undefined) {
      throw new Error(
        `the attempt context served no bytes for input ${pin.slot}`,
      );
    }
    return inputBytes(item);
  };
}

/**
 * The fields of a `ContextDocument` that the step itself cannot supply.
 *
 * They are passed in rather than defaulted, so a caller has to say what the
 * step is for. A default goal would be an empty one, and a step told to achieve
 * nothing reads its inputs and does nothing.
 */
export type ContextDocumentFacts = {
  readonly runId: string;
  readonly stepKey: string;
  readonly goal: string;
  readonly outputs: readonly string[];
  readonly facts?: readonly ContextFactEntry[];
  readonly factsOmitted?: number;
  readonly seatMemory?: ContextSeatMemory | null;
  readonly contextDir: string;
  readonly outputDir: string;
};

export type ContextSeeding =
  | { readonly ok: true; readonly document: ContextDocument }
  | { readonly ok: false; readonly faults: readonly ContextMaterializeFault[] };

type SlotFiles = Readonly<
  | { ok: true; files: readonly ContextPin[]; inFolder: boolean }
  | { ok: false; fault: ContextMaterializeFault }
>;

async function filesOfSlot(pin: ContextPin): Promise<SlotFiles> {
  if (pin.entryKind !== "folder") {
    return { ok: true, files: [pin], inFolder: false };
  }
  const prefix = `${pin.path}/`;
  const members = pin.files ?? [];
  const outside = members.find((file) => !file.path.startsWith(prefix));
  if (outside) {
    return {
      ok: false,
      fault: {
        reason: "context_input_path_unsafe",
        slot: pin.slot,
        path: outside.path,
      },
    };
  }
  const revision = await filesWorkspaceRevision({
    entries: members.map((file) => ({
      path: file.path.slice(prefix.length),
      fileVersionId: file.versionId,
      sha256: file.digest,
    })),
  });
  const actual = revision.slice(WORKSPACE_REVISION_PREFIX.length);
  if (actual !== pin.digest) {
    return {
      ok: false,
      fault: {
        reason: "context_input_folder_mismatch",
        slot: pin.slot,
        path: pin.path,
        declared: pin.digest,
        actual,
      },
    };
  }
  return {
    ok: true,
    inFolder: true,
    files: members.map((file): ContextPin => ({
      entryKind: "file",
      slot: pin.slot,
      path: file.path,
      digest: file.digest,
      sizeBytes: file.sizeBytes,
      mediaType: file.mediaType,
      kind: file.kind ?? null,
      versionId: file.versionId,
      ...(file.lazy ? { lazy: true as const } : {}),
    })),
  };
}

/**
 * Writes the assignment's pinned inputs into `facts.contextDir`.
 *
 * A step with no `contextInputs` still gets an index, because the index is how a
 * step learns what it is for; only the input list is empty. An assignment whose
 * inputs cannot be produced fails as a whole: no bytes, no index, and the attempt
 * refused, since a step that starts with some of its inputs cannot tell which
 * ones are missing.
 */
export async function seedContext(
  facts: ContextDocumentFacts,
  contextInputs: JobAssignment["contextInputs"],
  fetchBytes: PinnedBytesFetcher,
  options: Readonly<{ readsLargeInputsOnDemand?: boolean }> = {},
): Promise<ContextSeeding> {
  const pinned = contextInputs ?? [];
  const entries: ContextInputEntry[] = [];
  const lazyEntries: LazyContextInputEntry[] = [];
  let fetchedLargeBytes = 0;
  const inputs: { entry: ContextInputEntry; bytes: Uint8Array }[] = [];
  for (const pin of pinned) {
    const slot = await filesOfSlot(pin);
    if (!slot.ok) return { ok: false, faults: [slot.fault] };
    for (const file of slot.files) {
      const entry: ContextInputEntry = {
        slot: file.slot,
        path: file.path,
        digest: file.digest,
        sizeBytes: file.sizeBytes,
        mediaType: file.mediaType,
        kind: file.kind,
        ...(slot.inFolder ? { inFolder: true } : {}),
      };
      if (file.lazy === true && file.versionId !== undefined) {
        if (options.readsLargeInputsOnDemand) {
          lazyEntries.push({ ...entry, versionId: file.versionId });
          continue;
        }
        fetchedLargeBytes += file.sizeBytes;
        if (fetchedLargeBytes > MAX_FETCHED_LARGE_INPUT_BYTES) {
          return {
            ok: false,
            faults: [{
              reason: "context_input_too_large",
              slot: file.slot,
              path: file.path,
            }],
          };
        }
      }
      const bytes = await fetchBytes(file);
      const outline = inputHeadings(file.mediaType, bytes);
      const written = outline ? { ...entry, outline } : entry;
      entries.push(written);
      inputs.push({ entry: written, bytes });
    }
  }
  const document: ContextDocument = {
    runId: facts.runId,
    stepKey: facts.stepKey,
    goal: facts.goal,
    outputs: facts.outputs,
    inputs: entries,
    ...(lazyEntries.length > 0 ? { lazyInputs: lazyEntries } : {}),
    facts: facts.facts ?? [],
    factsOmitted: facts.factsOmitted ?? 0,
    seatMemory: facts.seatMemory ?? null,
    contextDir: facts.contextDir,
    outputDir: facts.outputDir,
  };
  const result = await materializeContext(facts.contextDir, document, inputs);
  if (result.faults.length > 0) return { ok: false, faults: result.faults };
  return { ok: true, document: result.document };
}

/** One line describing what went wrong, for a fault the attempt reports. */
export function describeSeedingFault(
  fault: ContextMaterializeFault,
): string {
  switch (fault.reason) {
    case "context_input_path_unsafe":
      return `input ${fault.slot} declares a path that leaves the context directory`;
    case "context_input_path_repeated":
      return `input ${fault.slot} reuses the path ${fault.path}`;
    case "context_input_digest_mismatch":
      return `input ${fault.slot} at ${fault.path} hashes to ${fault.actual} but the pin declares ${fault.declared}`;
    case "context_input_too_large":
      return `input ${fault.slot} at ${fault.path} takes the large inputs of this step past the ${MAX_FETCHED_LARGE_INPUT_BYTES} bytes this kind of step can be given`;
    case "context_input_folder_mismatch":
      return `input ${fault.slot} lists files whose manifest hashes to ${fault.actual} but the pin declares ${fault.declared}`;
  }
}
