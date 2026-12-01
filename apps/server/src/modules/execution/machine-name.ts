import { StandardError } from "@bakery/contracts/http";

export function machineNameFrom(
  name: string | null | undefined,
): string | null {
  if (name === undefined || name === null) return null;
  const trimmed = name.trim();
  if (trimmed === "") {
    throw new StandardError({
      code: "VALIDATION_FAILED",
      params: {
        issues: [{
          path: ["name"],
          code: "machine_name_blank",
          message: "Enter a name for this machine.",
        }],
      },
    });
  }
  return trimmed;
}
