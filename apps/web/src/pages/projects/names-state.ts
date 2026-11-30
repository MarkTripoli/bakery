import type {
  RoleBindingCreate,
  RoleBindingResponse,
  RoleBindingUpdate,
} from "../../api/client.ts";

/** The longest a name, its other names or its note may be (the server's limit). */
export const NAME_LIMIT = 200;

/** What a person types for one name of a repository: its name, other names for it, and a note. */
export type NameValues = {
  readonly name: string;
  readonly others: string;
  readonly note: string;
};

export const EMPTY_NAME: NameValues = { name: "", others: "", note: "" };

/** The names that point at one repository, active ones first, each group by name. */
export function namesOf(
  bindings: readonly RoleBindingResponse[],
  repositoryId: string,
): RoleBindingResponse[] {
  return bindings
    .filter((binding) => binding.repositoryId === repositoryId)
    .sort((a, b) =>
      Number(a.archivedAt !== null) - Number(b.archivedAt !== null) ||
      a.role.localeCompare(b.role)
    );
}

export function isActive(binding: RoleBindingResponse): boolean {
  return binding.archivedAt === null;
}

/** The values of a name already saved, for editing. */
export function valuesOf(binding: RoleBindingResponse): NameValues {
  return {
    name: binding.role,
    others: binding.alias ?? "",
    note: binding.provenance ?? "",
  };
}

export type NameProblem = "empty" | "tooLong";

const NAME_SHAPE = /^[a-z0-9][a-z0-9._-]{0,199}$/;

/** The other names typed, split on commas, trimmed, without blanks or repeats. */
export function otherNames(text: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const piece of text.split(",")) {
    const name = piece.trim();
    if (name === "" || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

/** The first other name the server would refuse, or null. */
export function refusedOther(values: NameValues): string | null {
  return otherNames(values.others).find((name) =>
    !NAME_SHAPE.test(name.toLowerCase())
  ) ?? null;
}

/** What is wrong with the name being entered, or null: a name is required and each field is bounded. */
export function nameProblem(values: NameValues): NameProblem | null {
  if (values.name.trim() === "") return "empty";
  if (
    values.name.trim().length > NAME_LIMIT ||
    otherNames(values.others).some((name) => name.length > NAME_LIMIT) ||
    values.note.trim().length > NAME_LIMIT
  ) return "tooLong";
  return null;
}

const orNull = (text: string) => text.trim() === "" ? null : text.trim();

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** One name written for the repository: its role, never an alias. */
export type NameWrite = {
  readonly name: string | null;
  readonly input: RoleBindingCreate;
};

function createsFor(
  applicationId: string,
  repositoryId: string,
  values: NameValues,
  skip: (name: string) => boolean,
): NameWrite[] {
  return otherNames(values.others)
    .filter((name) => !sameName(name, values.name.trim()) && !skip(name))
    .map((name) => ({
      name,
      input: {
        applicationId,
        repositoryId,
        role: name,
        alias: null,
        provenance: orNull(values.note),
      },
    }));
}

/** Adding a name: the name itself, then each other name as a name of its own. */
export function createInputs(
  applicationId: string,
  repositoryId: string,
  values: NameValues,
): NameWrite[] {
  return [
    {
      name: null,
      input: {
        applicationId,
        repositoryId,
        role: values.name.trim(),
        alias: null,
        provenance: orNull(values.note),
      },
    },
    ...createsFor(applicationId, repositoryId, values, () => false),
  ];
}

/** Editing a name: the change to it, and each other name not already saved as a name of its own. */
export function editInputs(
  binding: RoleBindingResponse,
  values: NameValues,
): { update: RoleBindingUpdate; creates: NameWrite[] } {
  const kept = binding.alias !== null &&
      otherNames(values.others).some((name) => sameName(name, binding.alias!))
    ? binding.alias
    : null;
  return {
    update: {
      expectedVersion: binding.version,
      role: values.name.trim(),
      alias: kept,
      provenance: orNull(values.note),
    },
    creates: createsFor(
      binding.applicationId,
      binding.repositoryId,
      values,
      (name) => binding.alias !== null && sameName(name, binding.alias),
    ),
  };
}

/** Archive or restore: the same name, switched off or on again. */
export function archiveInput(
  binding: RoleBindingResponse,
  now: Date,
): RoleBindingUpdate {
  return {
    expectedVersion: binding.version,
    archivedAt: isActive(binding) ? now.toISOString() : null,
  };
}

/** Whether the values differ from what is saved, so Save is only offered for a change. */
export function changed(
  binding: RoleBindingResponse,
  values: NameValues,
): boolean {
  const saved = valuesOf(binding);
  const others = otherNames(values.others);
  return saved.name !== values.name.trim() ||
    saved.note !== values.note.trim() ||
    others.length !== (binding.alias === null ? 0 : 1) ||
    (binding.alias !== null && !sameName(others[0]!, binding.alias));
}
