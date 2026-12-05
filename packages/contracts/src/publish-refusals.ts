import { z } from "zod";

export const PUBLISH_REFUSAL_CODES = [
  "PUBLISH_NOT_APPROVED_BY_PERSON",
  "PUBLISH_APPROVER_INACTIVE",
  "PUBLISH_APPROVER_CANNOT_SEE_TASK",
  "ARTIFACT_PUBLISH_APPROVER_CANNOT_SAVE",
] as const;

export const PublishRefusalCodeSchema = z.enum(PUBLISH_REFUSAL_CODES).describe(
  "Code of a publish step that saved nothing because the approval behind it can no longer stand; its message says why in plain words.",
);

export type PublishRefusalCode = z.infer<typeof PublishRefusalCodeSchema>;
