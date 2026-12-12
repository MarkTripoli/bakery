export const BLANK_WORKFLOW_DEFINITION = Object.freeze({
  apiVersion: "bakery.dev/v1" as const,
  kind: "workflow" as const,
  name: "blank-workflow",
  inputs: Object.freeze({
    repositoryId: Object.freeze({ type: "uuid", required: true }),
    planArtifact: Object.freeze({ type: "uuid", required: true }),
    instructions: Object.freeze({ type: "string", required: true }),
  }),
  steps: Object.freeze([
    Object.freeze({
      id: "work",
      uses: "harness.implement",
      with: Object.freeze({
        repositoryId: "$input.repositoryId",
        planArtifact: "$input.planArtifact",
        instructions: "$input.instructions",
      }),
    }),
  ]),
});
