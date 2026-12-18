import { commandOutput } from "./command-output.ts";
import { createSkillS3Client } from "../../apps/server/src/modules/catalog/storage-backend.ts";
import type { S3Client } from "@aws-sdk/client-s3";
import { S3SkillObjectStore } from "../../apps/server/src/modules/catalog/s3-store.ts";
import { registerLaneStack } from "./lane-stack-registry.ts";

const COMPOSE_STDERR_LIMIT = 2000;

export function composeFailureMessage(code: number, stderr: string): string {
  const detail = stderr.trim().slice(-COMPOSE_STDERR_LIMIT);
  return detail === ""
    ? `S3_FIXTURE_COMPOSE_FAILED_${code}`
    : `S3_FIXTURE_COMPOSE_FAILED_${code}: ${detail}`;
}

const PORT_RACE_ATTEMPTS = 3;

export function lostPortRace(error: unknown): boolean {
  return error instanceof Error &&
    error.message.startsWith("S3_FIXTURE_COMPOSE_FAILED_") &&
    error.message.includes("address already in use");
}

export async function openSkillS3Fixture() {
  if (!process.env["DOCKER_HOST"]) throw new Error("DOCKER_HOST_REQUIRED");
  const project = `bakery-e05-r2-${crypto.randomUUID().slice(0, 8)}`;
  registerLaneStack(project);
  const compose = async (...args: string[]) => {
    const result = await commandOutput("docker", {
      args: [
        "compose",
        "-f",
        "infra/compose.yaml",
        "-p",
        project,
        "--profile",
        "s3-fixture",
        ...args,
      ],
      env: { BETTER_AUTH_SECRET: "e05-r2-test-only-not-production-secret" },
    });
    if (!result.success) {
      throw new Error(
        composeFailureMessage(
          result.code,
          new TextDecoder().decode(result.stderr),
        ),
      );
    }
    return new TextDecoder().decode(result.stdout).trim();
  };
  let client: S3Client | undefined;
  try {
    for (let attempt = 1;; attempt++) {
      try {
        await compose("up", "-d", "s3-fixture");
        break;
      } catch (error) {
        if (attempt >= PORT_RACE_ATTEMPTS || !lostPortRace(error)) throw error;
        await compose("down", "-v", "--remove-orphans");
      }
    }
    const address = await compose("port", "s3-fixture", "9090");
    const endpoint = `http://${address}`;
    let ready = false;
    for (let attempt = 0; attempt < 90; attempt++) {
      try {
        const response = await fetch(endpoint, {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    if (!ready) throw new Error("S3_FIXTURE_START_TIMEOUT");
    client = createSkillS3Client({ endpoint }, {
      accessKeyId: "fixture-only",
      secretAccessKey: "fixture-only-secret",
    });
    const bucket = "bakery-skill-fixture";
    return {
      client,
      bucket,
      endpoint,
      store: new S3SkillObjectStore(client, bucket),
      async close() {
        client?.destroy();
        await compose("down", "-v", "--remove-orphans");
      },
    };
  } catch (error) {
    client?.destroy();
    await compose("down", "-v", "--remove-orphans");
    throw error;
  }
}
