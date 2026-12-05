import { FREEFORM_READ_ONLY_TOOLS } from "./freeform-tools.ts";
import { MAX_STORYBOARD_SCENES } from "./artifact-kinds.ts";
import type {
  PresetMediaRead,
  WorkflowPresetDocument,
} from "./workflow-presets.ts";

type Json = Readonly<Record<string, unknown>>;

const BRIEF_REF = "$step.brief.artifact.versionId";
const MEDIA_CONNECTION = "$input.media";
const WRITE_BUDGET = { maxTurns: 30, timeout: "20m", maxCostUsd: 2 } as const;
const REVIEW_BUDGET = { maxTurns: 20, timeout: "15m", maxCostUsd: 1 } as const;

export const VIDEO_FACTORY_MAX_SCENES = MAX_STORYBOARD_SCENES;
export const VIDEO_FACTORY_STORYBOARD_KIND = "bakery-storyboard";
export const VIDEO_FACTORY_MAX_RECUTS = 3;

export const VIDEO_FACTORY_MEDIA_TOOLS = Object.freeze({
  clip: "generate_clip",
  clipStatus: "clip_status",
  voiceover: "voiceover",
  render: "render",
});

export const VIDEO_FACTORY_TOOL_CAPS_USD = Object.freeze({
  clip: 0.5,
  voiceover: 0.25,
  render: 0.75,
});

export const VIDEO_FACTORY_STAGES = Object.freeze(
  [
    "script",
    "storyboard",
    "scenes",
    "cut",
    "approve",
    "publish",
  ] as const,
);

export type VideoFactoryStage = (typeof VIDEO_FACTORY_STAGES)[number];

export const VIDEO_FACTORY_STEP_STAGES: Readonly<
  Record<string, VideoFactoryStage>
> = Object.freeze({
  script: "script",
  script_review: "script",
  script_revise: "script",
  storyboard: "storyboard",
  scenes: "scenes",
  clip: "scenes",
  voiceover: "cut",
  render: "cut",
  approve: "approve",
  recut: "cut",
  edit: "cut",
  rerender: "cut",
  reapprove: "approve",
  publish: "publish",
});

export const VIDEO_FACTORY_MEDIA_READ: PresetMediaRead = Object.freeze({
  stages: VIDEO_FACTORY_STAGES,
  stepStages: VIDEO_FACTORY_STEP_STAGES,
  repeated: Object.freeze({ group: "scenes", step: "clip" }),
  recutLimit: VIDEO_FACTORY_MAX_RECUTS,
});

type StepWords = Readonly<{ name: string; description: string }>;

function agentStep(
  id: string,
  words: StepWords,
  needs: readonly string[],
  prompt: string,
  from: readonly (readonly [name: string, ref: string])[],
  budget: { maxTurns: number; timeout: string; maxCostUsd: number },
  role: "writer" | "reviewer",
  extra: Json = {},
): Json {
  return Object.freeze({
    id,
    ...words,
    needs: Object.freeze([...needs]),
    uses: "agent.freeform",
    role,
    inputs: Object.freeze(
      from.map(([name, ref]) => Object.freeze({ name, from: ref })),
    ),
    outputs: Object.freeze([Object.freeze({ name: id, kind: id })]),
    with: Object.freeze({
      prompt,
      ...budget,
      allowedTools: FREEFORM_READ_ONLY_TOOLS,
      ...extra,
    }),
  });
}

function mediaCall(
  id: string,
  words: StepWords,
  needs: readonly string[],
  tool: string,
  maxCostUsd: number,
  args: Json,
  output?: string,
): Json {
  return Object.freeze({
    id,
    ...words,
    needs: Object.freeze([...needs]),
    uses: "tool.call",
    effectKey: Object.freeze([id, MEDIA_CONNECTION]),
    limits: Object.freeze({ maxCostUsd }),
    ...(output === undefined ? {} : {
      outputs: Object.freeze([Object.freeze({ name: output, kind: "video" })]),
    }),
    with: Object.freeze({
      connectionId: MEDIA_CONNECTION,
      tool,
      arguments: Object.freeze(args),
    }),
  });
}

const APPROVED = '$repeat.currentCandidate.decision == "approve"';
const APPROVED_CUT = '$step.recut.currentCandidate.decision == "approve"';
const UNAPPROVED = '$step.recut.currentCandidate.decision != "approve"';

const APPROVAL_PROMPT =
  "Watch the cut. Approve it to publish, or request changes and say what to change.";

export const VIDEO_FACTORY_DEFINITION: WorkflowPresetDocument = Object.freeze({
  apiVersion: "bakery.dev/v1" as const,
  kind: "workflow" as const,
  name: "video-factory",
  description:
    "Turn a written brief into an approved, published video without touching a repository.",
  inputs: Object.freeze({
    brief: Object.freeze({ type: "TaskBrief", required: true }),
    media: Object.freeze({ type: "uuid", required: true }),
  }),
  steps: Object.freeze([
    Object.freeze({
      id: "brief",
      uses: "task.brief",
      with: Object.freeze({ brief: "$input.brief" }),
    }),
    agentStep(
      "script",
      {
        name: "Write the script",
        description:
          "An agent writes the narration and the scenes from the brief.",
      },
      ["brief"],
      "Write the video script the brief asks for: narration, scene beats, length and tone.",
      [["brief", BRIEF_REF]],
      WRITE_BUDGET,
      "writer",
    ),
    agentStep(
      "script_review",
      {
        name: "Review the script",
        description: "A second agent checks the script against the brief.",
      },
      ["script"],
      "Review the script against the brief. List every blocking finding with the line it concerns.",
      [["brief", BRIEF_REF], ["script", "$step.script.outputs.script"]],
      REVIEW_BUDGET,
      "reviewer",
    ),
    agentStep(
      "script_revise",
      {
        name: "Revise the script",
        description: "The writer fixes every finding from the review.",
      },
      ["script_review"],
      "Revise the script so every review finding is fixed. Keep what the review did not question.",
      [
        ["brief", BRIEF_REF],
        ["script", "$step.script.outputs.script"],
        ["review", "$step.script_review.outputs.script_review"],
      ],
      WRITE_BUDGET,
      "writer",
    ),
    Object.freeze({
      id: "storyboard",
      name: "Plan the scenes",
      description:
        "An agent splits the script into scenes, each under its own numbered heading.",
      needs: Object.freeze(["script_revise"]),
      uses: "agent.freeform",
      role: "writer",
      inputs: Object.freeze([
        Object.freeze({ name: "brief", from: BRIEF_REF }),
        Object.freeze({
          name: "script",
          from: "$step.script_revise.outputs.script_revise",
        }),
      ]),
      outputs: Object.freeze([
        Object.freeze({
          name: "storyboard",
          kind: VIDEO_FACTORY_STORYBOARD_KIND,
        }),
      ]),
      with: Object.freeze({
        prompt:
          `Split the script into at most ${VIDEO_FACTORY_MAX_SCENES} scenes. Start each scene with a heading written "## Scene 1: What it shows", numbered from 1 with no gaps, where the title is one sentence describing the picture. Under each heading write its narration line and its length in seconds.`,
        ...WRITE_BUDGET,
        allowedTools: FREEFORM_READ_ONLY_TOOLS,
      }),
    }),
    Object.freeze({
      id: "scenes",
      name: "Make each scene",
      description:
        "Each scene's clip is made on the media provider, one by one.",
      needs: Object.freeze(["storyboard"]),
      forEach: Object.freeze({
        items: "$step.storyboard.outputs.storyboard.facts.phases",
        max: VIDEO_FACTORY_MAX_SCENES,
        as: "scene",
        steps: Object.freeze([
          mediaCall(
            "clip",
            {
              name: "Make the clip",
              description:
                "Asks the media provider for this scene's clip and waits for it.",
            },
            [],
            VIDEO_FACTORY_MEDIA_TOOLS.clip,
            VIDEO_FACTORY_TOOL_CAPS_USD.clip,
            { scene: "$each.scene" },
          ),
        ]),
        collect: Object.freeze({ clips: "$step.scenes.clip.result" }),
      }),
    }),
    mediaCall(
      "voiceover",
      {
        name: "Record the voiceover",
        description: "The media provider reads the revised script aloud.",
      },
      ["scenes"],
      VIDEO_FACTORY_MEDIA_TOOLS.voiceover,
      VIDEO_FACTORY_TOOL_CAPS_USD.voiceover,
      { script: "$step.script_revise.outputs.script_revise" },
    ),
    mediaCall(
      "render",
      {
        name: "Render the cut",
        description:
          "The media provider joins the clips and the voiceover into one video.",
      },
      ["voiceover"],
      VIDEO_FACTORY_MEDIA_TOOLS.render,
      VIDEO_FACTORY_TOOL_CAPS_USD.render,
      {
        clips: "$step.scenes.clips",
        voiceover: "$step.voiceover.result",
      },
      "cut",
    ),
    Object.freeze({
      id: "approve",
      name: "Approve the video",
      description: "The run waits until someone approves the video.",
      needs: Object.freeze(["render"]),
      uses: "human.approval",
      with: Object.freeze({
        prompt: APPROVAL_PROMPT,
        onRequestChanges: "continue",
      }),
    }),
    Object.freeze({
      id: "recut",
      name: "Re-cut the video",
      description: "An editor agent makes a new cut from the note.",
      needs: Object.freeze(["approve"]),
      repeat: Object.freeze({
        max: VIDEO_FACTORY_MAX_RECUTS,
        seed: Object.freeze({
          currentCandidate: Object.freeze({
            decision: "$step.approve.decision",
            note: "$step.approve.note",
            cut: "$step.render.outputs.cut",
          }),
        }),
        until: APPROVED,
        steps: Object.freeze([
          agentStep(
            "edit",
            {
              name: "Plan the re-cut",
              description:
                "An editor agent turns the requested changes into an edit list.",
            },
            [],
            "Read the approver's note and the current cut, then write the edit list for the next cut: which scenes to cut, trim or reorder and what to change in the voiceover.",
            [
              ["brief", BRIEF_REF],
              ["script", "$step.script_revise.outputs.script_revise"],
              ["cut", "$repeat.currentCandidate.cut"],
            ],
            WRITE_BUDGET,
            "writer",
            { feedback: "$repeat.currentCandidate.note" },
          ),
          mediaCall(
            "rerender",
            {
              name: "Render the new cut",
              description:
                "The media provider renders the cut again from the edit list.",
            },
            ["edit"],
            VIDEO_FACTORY_MEDIA_TOOLS.render,
            VIDEO_FACTORY_TOOL_CAPS_USD.render,
            {
              clips: "$step.scenes.clips",
              voiceover: "$step.voiceover.result",
              edits: "$step.recut.edit.outputs.edit",
            },
            "cut",
          ),
          Object.freeze({
            id: "reapprove",
            name: "Approve the new cut",
            description: "The run waits for a decision on the new cut.",
            needs: Object.freeze(["rerender"]),
            uses: "human.approval",
            with: Object.freeze({
              prompt: APPROVAL_PROMPT,
              onRequestChanges: "continue",
            }),
          }),
        ]),
        outputs: Object.freeze({
          currentCandidate: Object.freeze({
            decision: "$step.recut.reapprove.decision",
            note: "$step.recut.reapprove.note",
            cut: "$step.recut.rerender.outputs.cut",
          }),
        }),
      }),
    }),
    Object.freeze({
      id: "unapproved",
      name: "Stop without an approved cut",
      description:
        "Ends the run when every re-cut was sent back without an approval.",
      needs: Object.freeze(["recut"]),
      if: UNAPPROVED,
      uses: "workflow.stop",
      with: Object.freeze({
        outcome: "cut_not_approved",
        reason: "The re-cut limit was reached without an approved cut.",
      }),
    }),
    Object.freeze({
      id: "publish",
      name: "Publish the video",
      description: "Saves the approved cut as the task's video.",
      needs: Object.freeze(["recut"]),
      if: APPROVED_CUT,
      uses: "artifact.publish",
      with: Object.freeze({ artifact: "$step.recut.currentCandidate.cut" }),
    }),
  ]),
});
