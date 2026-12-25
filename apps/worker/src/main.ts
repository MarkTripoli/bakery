import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { isNotFound, isPermissionDenied } from "@bakery/config/process";
import { MaintenanceExecutor, MaintenanceJournalStore } from "./maintenance.ts";
import {
  type BaseBundleReader,
  createHarnessBusyLatch,
  type MergeBaseReader,
} from "./harness-common.ts";
import {
  AgentDetector,
  agentProbeTargets,
  claudeCredentialFingerprint,
  emptyAcpProbeDirectory,
  programOnPath,
} from "./agent-detection.ts";
import { AccountFolders } from "./account-folders.ts";
import {
  claudeLoginForProbe,
  recoverClaudeLogin,
} from "./claude-login-renewal.ts";
import { claudeCliRenewer } from "./claude-login-renewer.ts";
import { SignInAttempts } from "./sign-in-attempts.ts";
import { SignInSupport } from "./sign-in-login.ts";
import { integrationDatabaseProviderFrom } from "./integration-database.ts";
import { workerMaintenanceAdapters } from "./maintenance-release.ts";
import { agentUpdateAdapters } from "./agent-maintenance.ts";
import {
  type AttemptProof,
  attemptProofOf,
  WORKER_PROTOCOL_VERSION,
  WorkerApiClient,
} from "./client.ts";
import { createWorkerUpdater, runSelfCheck } from "./worker-update.ts";
import {
  disabledMonitoring,
  initializeNodeMonitoring,
  type RuntimeMonitoring,
} from "@bakery/config/sentry-node";
import {
  AGENTS_CHANGED_EXIT_CODE,
  type CodingHarnessConfig,
  readWorkerConfig,
  readWorkerEnvironment,
  type WorkerConfig,
} from "./config.ts";
import { probeAndroidEmulator } from "./android-emulator.ts";
import { reportStartupFailure } from "./startup-report.ts";
import { issueLoopbackGrants, netGuardInstalled } from "./net-guard.ts";
import { createCheckExecutor } from "./check-runner.ts";
import {
  createMergeTargetExecutor,
  type TargetHeadReader,
} from "./merge-target.ts";
import {
  BROWSER_STACK_ENVIRONMENT_NAME,
  createBrowserSpecRunner,
} from "./check-browser-specs.ts";
import { createPreviewExecutor } from "./preview-job.ts";
import {
  createCheckNetwork,
  gatewayConfigured,
  takeGatewayNonce,
} from "./check-network.ts";
import { NET_ALLOW_ENVIRONMENT_NAME } from "./net-guard.ts";
import {
  createClaudeJudgeTransport,
  createHarnessJudgeTransport,
} from "./bounded-judge.ts";
import { createEvaluationExecutor } from "./evaluation-executor.ts";
import { createPiHarnessExecutor } from "./pi-harness.ts";
import { designToolAvailableFrom } from "./harness-rpi.ts";
import { createClaudeHarnessExecutor } from "./claude-harness.ts";
import {
  createAskPerson,
  createStepQuestionTransport,
} from "./step-question.ts";
import { createToolGatewayFactory } from "./tool-gateway.ts";
import { BROWSER_CAPABILITY, playwrightBrowserRunner } from "./mock-render.ts";
import {
  discoverLocalMcpServers,
  LOCAL_MCP_DISCOVERY_INTERVAL_MS,
} from "./local-mcp-discovery.ts";
import {
  createCodexHarnessExecutor,
  createCodexJudgeTransport,
} from "./codex-harness.ts";
import { withSessionCredentialFile } from "./session-credential-file.ts";
import { createReviewerExecutor } from "./reviewer.ts";
import {
  createHarnessDispatchExecutor,
  initializeOnce,
  jobHarnessOf,
} from "./harness-dispatch.ts";
import {
  createNativeExecutor,
  NativeExecutorError,
  type NativeExecutorOptions,
  type WorkerExecutor,
} from "./executor.ts";
import { type PublishArtifact, retryingPublish } from "./task-brief.ts";
import type { JobAssignment } from "./types.ts";
import { loadRepositoryInspectionSource } from "./repository-inspection-source.ts";
import { createPreparedSecretInvoker } from "./prepared-secret-invoker.ts";
import { RegistrationStore } from "./registration.ts";
import { SkillCache } from "./skill-cache.ts";
import { createScriptedHarnessExecutor } from "./scripted-harness.ts";
import { SkillMaterializer } from "./skill-materializer.ts";
import { EventSpool } from "./spool.ts";
import {
  publishWorkerShutdownReceipt,
  type WorkerShutdownIdentity,
  workerShutdownReceiptPath,
} from "./shutdown-receipt.ts";
import { acquireStateLock, ensurePrivateDirectory } from "./storage.ts";
import type { PluginJobDeps } from "./plugin-job-executor.ts";
import {
  installRootOf,
  installRootSecretPaths,
  jobCommand,
  PLUGIN_JOB_CAPABILITY,
  selectPluginRuntime,
  workerOwnedPaths,
} from "./plugin-job-select.ts";
import {
  WorkerShutdownQuiescenceError,
  WorkerSupervisor,
} from "./supervisor.ts";
import { createToolchainInventory } from "./toolchain-inventory.ts";
import {
  forgetModelKeyWhenAttemptEnds,
  readOncePerAttempt,
  rememberPerAttempt,
} from "./model-key.ts";

export type WorkerMainOptions = {
  monitoring?: RuntimeMonitoring;
  config?: WorkerConfig;
  client?: WorkerApiClient;
  registrationStore?: RegistrationStore;
  spool?: EventSpool;
  executor?: WorkerExecutor;
  /** Test-only observation hooks for the main-owned native executor. */
  nativeExecutorTestHooks?: NativeExecutorOptions["testHooks"];
  onSupervisor?: (supervisor: WorkerSupervisor) => void;
};

function optionalEnvironmentValue(name: string): string | undefined {
  try {
    return process.env[name];
  } catch (error) {
    if (
      isPermissionDenied(error) ||
      (error instanceof Error && error.name === "NotCapable")
    ) return undefined;
    throw error;
  }
}

function nativeEvalArgs(body: string): string[] {
  return process.versions.deno === undefined
    ? ["-e", `(async () => {\n${body}\n})();`]
    : ["eval", body];
}

export async function main(
  options: WorkerMainOptions = {},
): Promise<{ restartForAgentChange: boolean; restartForUpdate: boolean }> {
  let restartForAgentChange;
  let restartForUpdate;
  const gatewayNonce = takeGatewayNonce();
  const config = options.config ?? readWorkerConfig();
  await ensurePrivateDirectory(config.stateDir);
  const stateLock = await acquireStateLock(`${config.stateDir}/.worker.lock`);
  let releaseStateLock = true;
  let shutdownReceiptIdentity: WorkerShutdownIdentity | undefined;
  try {
    if (config.shutdownReceiptLaunchId) {
      await rm(workerShutdownReceiptPath(config.stateDir)).catch(
        (error) => {
          if (!isNotFound(error)) throw error;
        },
      );
    }
    const client = options.client ?? new WorkerApiClient({
      baseUrl: config.serverUrl,
      requestTimeoutMs: config.requestTimeoutMs,
    });
    const registrationStore = options.registrationStore ??
      new RegistrationStore(config.registrationPath);
    const spool = options.spool ?? await EventSpool.open({
      path: config.spoolPath,
      maxRecords: config.spoolMaxRecords,
      maxBytes: config.spoolMaxBytes,
    });
    // CI-only probe: assignment data selects this code-owned action, while
    // executable, args, cwd, and environment remain fixed here. The probe is
    // test-only so production cannot replace the real action definition.
    const nativeOutputFixture = config.environment === "test" &&
      optionalEnvironmentValue("BAKERY_WORKER_NATIVE_OUTPUT_FIXTURE") === "1";
    const nativeSmokeActions = nativeOutputFixture
      ? [{
        action: "harness.implement",
        executable: process.execPath,
        args: nativeEvalArgs([
          "const emit = (stream, text) => new Promise((resolve) => stream.write(text, () => resolve()));",
          'await emit(process.stdout, "stdout-before native-synthetic-");',
          "await new Promise((resolve) => setTimeout(resolve, 10));",
          'await emit(process.stdout, "secret stdout-after 🔐\\n");',
          'await emit(process.stderr, "\\x1b[31mstderr-safe\\x1b[0m\\n");',
          'await emit(process.stdout, "native-\\x1b[31msynthetic-<script>secret</script>\\n");',
        ].join("\n")),
      }] as const
      : config.environment === "test" &&
          optionalEnvironmentValue("BAKERY_WORKER_NATIVE_SMOKE") === "1"
      ? [{
        action: "quality.check",
        executable: process.execPath,
        args: nativeEvalArgs(
          "setInterval(() => undefined, 1000); await new Promise(() => undefined);",
        ),
      }] as const
      : undefined;
    const readBaseBundle: BaseBundleReader = async (
      assignment,
      baseSha,
      destination,
    ) => {
      if (
        assignment.workerSessionId === undefined ||
        assignment.workerSessionGeneration === undefined
      ) return false;
      await client.getRepositoryBaseBundle(assignment.attemptId, {
        leaseToken: assignment.leaseToken,
        fence: String(assignment.fence),
        workerSessionId: assignment.workerSessionId,
        workerSessionGeneration: String(assignment.workerSessionGeneration),
        baseSha,
      }, destination);
      return true;
    };
    const readMergeBase: MergeBaseReader = async (assignment, continued) => {
      if (
        assignment.workerSessionId === undefined ||
        assignment.workerSessionGeneration === undefined
      ) return null;
      return await client.getRepositoryMergeBase(assignment.attemptId, {
        leaseToken: assignment.leaseToken,
        fence: String(assignment.fence),
        workerSessionId: assignment.workerSessionId,
        workerSessionGeneration: String(assignment.workerSessionGeneration),
        headSha: continued,
      });
    };
    const publishArtifactFor = (assignment: JobAssignment): PublishArtifact =>
      retryingPublish((request, signal) => {
        if (
          assignment.workerSessionId === undefined ||
          assignment.workerSessionGeneration === undefined
        ) throw new Error("ARTIFACT_PUBLISH_SESSION_MISSING");
        return client.publishArtifact(assignment.attemptId, {
          ...request,
          signal,
          leaseToken: assignment.leaseToken,
          fence: String(assignment.fence),
          workerSessionId: assignment.workerSessionId,
          workerSessionGeneration: String(assignment.workerSessionGeneration),
        });
      });
    // Plugin jobs run only where a containment runtime proved its boundary just
    // now. Off unless an operator enables a runtime; an enabled runtime that
    // fails its probe leaves the capability unadvertised and logs why.
    const pluginEnv = {
      BAKERY_PLUGIN_JOBS_DOCKER: optionalEnvironmentValue(
        "BAKERY_PLUGIN_JOBS_DOCKER",
      ),
      BAKERY_PLUGIN_JOBS_BWRAP: optionalEnvironmentValue(
        "BAKERY_PLUGIN_JOBS_BWRAP",
      ),
      BAKERY_PLUGIN_JOB_IMAGE: optionalEnvironmentValue(
        "BAKERY_PLUGIN_JOB_IMAGE",
      ),
      BAKERY_PLUGIN_JOB_COMMAND: optionalEnvironmentValue(
        "BAKERY_PLUGIN_JOB_COMMAND",
      ),
    };
    const pluginRuntime = options.executor
      ? { kind: "none", reasons: [] } as const
      : await selectPluginRuntime(pluginEnv, {}, {
        hide: workerOwnedPaths({
          ...config,
          installRoot: installRootOf(config.stateDir),
        }),
      });
    if (pluginRuntime.kind === "selected") {
      if (!config.capabilities.includes(PLUGIN_JOB_CAPABILITY)) {
        config.capabilities.push(PLUGIN_JOB_CAPABILITY);
      }
    } else if (pluginRuntime.reasons.length > 0) {
      console.warn(JSON.stringify({
        component: "worker",
        event: "plugin_jobs_unavailable",
        reasons: pluginRuntime.reasons,
      }));
    }
    const pluginJobFor = pluginRuntime.kind === "selected"
      ? (assignment: JobAssignment): PluginJobDeps => {
        if (
          assignment.workerSessionId === undefined ||
          assignment.workerSessionGeneration === undefined
        ) throw new Error("PLUGIN_JOB_SESSION_MISSING");
        const proof = {
          leaseToken: assignment.leaseToken,
          fence: String(assignment.fence),
          workerSessionId: assignment.workerSessionId,
          workerSessionGeneration: String(assignment.workerSessionGeneration),
        };
        return {
          runtime: pluginRuntime.runtime,
          codeParent: `${config.stateDir}/plugin-jobs`,
          command: (entry, mount) => jobCommand(pluginEnv, entry, mount),
          fetchFiles: async (signal) =>
            (await client.getPluginJobFiles(
              assignment.attemptId,
              proof,
              signal,
            ))
              .value,
          relay: async (call, signal) => {
            const answer = (await client.callPluginBroker(
              assignment.attemptId,
              proof,
              call,
              signal,
            )).value;
            return answer.ok
              ? { ok: true as const, result: answer.result }
              : { ok: false as const, denial: answer.denial };
          },
        };
      }
      : undefined;
    if (pluginJobFor) {
      await mkdir(`${config.stateDir}/plugin-jobs`, {
        recursive: true,
        mode: 0o700,
      });
    }
    const nativeExecutor = options.executor ?? createNativeExecutor({
      publishArtifactFor,
      pluginJobFor,
      cgroupRoot: config.nativeCgroupRoot,
      stateDir: config.stateDir,
      supervisorSecretPaths: [
        config.registrationPath,
        config.spoolPath,
        ...(config.enrollmentTokenPath ? [config.enrollmentTokenPath] : []),
        ...installRootSecretPaths(config.stateDir),
      ],
      terminationGraceMs: config.terminationGraceMs,
      actions: nativeSmokeActions,
      testHooks: options.nativeExecutorTestHooks,
      loadInspectionSource: async (assignment, signal, directory) => {
        const registration = await registrationStore.load();
        if (
          !registration?.workerHostId || !registration.workerSessionId ||
          registration.workerSessionGeneration === undefined
        ) throw new Error("INSPECTION_SESSION_REQUIRED");
        return await loadRepositoryInspectionSource({
          client,
          assignment,
          signal,
          directory,
          authority: {
            workerHostId: registration.workerHostId,
            workerSessionId: registration.workerSessionId,
            workerSessionGeneration: String(
              registration.workerSessionGeneration,
            ),
          },
        });
      },
    });
    // The scripted harness exists only for the test environment; the config
    // reader already rejected its directory everywhere else.
    const baseExecutor = options.executor === undefined &&
        config.environment === "test" && config.scriptedHarnessDir
      ? createScriptedHarnessExecutor({
        dir: config.scriptedHarnessDir,
        inner: nativeExecutor,
        publishFor: publishArtifactFor,
      })
      : nativeExecutor;
    const codingHarnesses: readonly CodingHarnessConfig[] =
      config.codingHarnesses ??
        (config.codingHarness
          ? [config.codingHarness]
          : config.codexHarness
          ? [{ name: "codex", ...config.codexHarness }]
          : []);
    const unsupportedHarness = codingHarnesses.find((harness) =>
      jobHarnessOf(harness.name) === undefined
    );
    if (unsupportedHarness !== undefined) {
      throw new Error(
        `BAKERY_CODING_HARNESS_UNSUPPORTED:${unsupportedHarness.name}`,
      );
    }
    const codingHarness: CodingHarnessConfig | undefined = codingHarnesses[0];
    const harnessNamed = (name: string) =>
      codingHarnesses.find((harness) => harness.name === name);
    const claudeHarness = harnessNamed("claude");
    const piHarness = harnessNamed("pi");
    const codexHarness = harnessNamed("codex");
    const browserRunner = playwrightBrowserRunner();
    if (
      claudeHarness && !options.executor &&
      !config.capabilities.includes(BROWSER_CAPABILITY) &&
      await browserRunner.available()
    ) {
      config.capabilities.push(BROWSER_CAPABILITY);
    }
    // Real coding harnesses are opt-in; every other action stays on the
    // deterministic/native executor.
    const home = optionalEnvironmentValue("HOME");
    const piAgentSourceDir =
      optionalEnvironmentValue("PI_CODING_AGENT_DIR")?.trim() ||
      (home ? join(home, ".pi", "agent") : undefined);
    if (claudeHarness && !home) {
      throw new Error("HOME_REQUIRED_FOR_CLAUDE_HARNESS");
    }
    if (piHarness && !piAgentSourceDir) {
      throw new Error("HOME_REQUIRED_FOR_PI_HARNESS");
    }
    if (codexHarness && !config.codexAuthSourceDir && !home) {
      throw new Error("HOME_REQUIRED_FOR_CODEX_HARNESS");
    }
    const loginRenewer = claudeHarness
      ? claudeCliRenewer(claudeHarness.executable)
      : undefined;
    if (claudeHarness) {
      await recoverClaudeLogin(
        config.claudeAuthSourceDir ?? join(home!, ".claude"),
      );
    }
    // `evaluation.check` and `evaluation.score` run in-process on the pinned
    // output bytes, so every production worker advertises them; an injected
    // test executor keeps exactly the actions it declares. The score judge
    // makes its one model call through the configured Claude Code CLI; any
    // other harness leaves it without a transport, so scores are unscored.
    const probeTargets = agentProbeTargets(codingHarnesses, {
      home,
      claudeConfigDir: config.claudeAuthSourceDir,
      codexHome: config.codexAuthSourceDir,
      piAgentDir: piAgentSourceDir,
    });
    const attemptPlacements = rememberPerAttempt((attemptId, proof) =>
      client.attemptAccountPlacement(attemptId, proof)
    );
    const accountFolders = new AccountFolders({
      stateDir: config.stateDir,
      agents: probeTargets,
      placements: (signal) => client.providerPlacements(signal),
      attemptPlacement: (assignment) => {
        const proof = attemptProofOf(assignment);
        if (proof === null) {
          return Promise.reject(new Error("ATTEMPT_PROOF_MISSING"));
        }
        return attemptPlacements.read(assignment.attemptId, proof);
      },
    });
    const modelKeys = readOncePerAttempt((attemptId, proof) =>
      client.attemptModelKey(attemptId, proof)
    );
    const readModelKey = modelKeys.read;
    const claudeSignInRejected = () => {
      agentDetection.markCredentialRejected("claude_code");
      void supervisor.refreshInventory().catch(() => undefined);
    };
    const executor = options.executor === undefined
      ? createEvaluationExecutor(baseExecutor, {
        readAttemptContext: async (attemptId, proof) => {
          const served = await client.attemptContext(attemptId, proof);
          return served.value;
        },
        judge: claudeHarness || codexHarness
          ? {
            transport: createHarnessJudgeTransport({
              ...(claudeHarness
                ? {
                  claude_code: createClaudeJudgeTransport({
                    readModelKey,
                    authSourceDir: config.claudeAuthSourceDir ??
                      join(home!, ".claude"),
                    accountHomeFor: (assignment) =>
                      accountFolders.accountHomeFor("claude_code", assignment),
                    claudeExecutable: claudeHarness.executable,
                    loginRenewer,
                    model: claudeHarness.model,
                    stateDir: config.stateDir,
                    onSignInExpired: claudeSignInRejected,
                  }),
                }
                : {}),
              ...(codexHarness
                ? {
                  codex: createCodexJudgeTransport({
                    readModelKey,
                    authSourceDir: config.codexAuthSourceDir ??
                      join(home!, ".codex"),
                    accountHomeFor: (assignment) =>
                      accountFolders.accountHomeFor("codex", assignment),
                    codexExecutable: codexHarness.executable,
                    model: codexHarness.model,
                    stateDir: config.stateDir,
                  }),
                }
                : {}),
            }),
          }
          : {},
      })
      : baseExecutor;
    // Worker credential and state files: no attempt root may sit beside them.
    const credentialPaths = [
      config.registrationPath,
      config.spoolPath,
      ...(config.enrollmentTokenPath ? [config.enrollmentTokenPath] : []),
    ];
    const integrationDatabase = integrationDatabaseProviderFrom(process.env);
    void integrationDatabase?.sweep().catch(() => undefined);
    // `quality.check` runs fixed policy commands in a detached worktree of the
    // harness repository, so it is advertised only when one is configured. It
    // wraps the executor below the harness adapters, so the test-only native
    // smoke override of `quality.check` cannot shadow it.
    const executorWithChecks = codingHarness === undefined
      ? executor
      : initializeOnce(createCheckExecutor(executor, {
        repository: codingHarness.repository,
        stateDir: config.stateDir,
        publishFor: publishArtifactFor,
        readBaseBundle,
        commandTimeLimitMs: codingHarness.timeLimitMs,
        redactionSecrets: config.outputRedactionSecrets,
        credentialPaths,
        checkNetwork: createCheckNetwork({
          stateDir: config.stateDir,
          gateway: gatewayConfigured(
            optionalEnvironmentValue(NET_ALLOW_ENVIRONMENT_NAME),
          ),
          gatewayNonce,
          bwrap: config.checkBwrap,
        }),
        integrationDatabase,
        browserSpecs:
          optionalEnvironmentValue(BROWSER_STACK_ENVIRONMENT_NAME) === "1"
            ? createBrowserSpecRunner({
              stateDir: config.stateDir,
              buildRevision: config.version,
            })
            : undefined,
        // The check executor seeds the attempt's context from the assignment's
        // pins. Without this the executor refuses every assignment that pins
        // inputs, so the reader is not an optimisation: it is the only way a
        // check with declared inputs can run at all.
        readAttemptContext: async (attemptId, proof) => {
          const served = await client.attemptContext(attemptId, proof);
          return served.value;
        },
      }));
    const readTargetHead: TargetHeadReader = async (
      assignment,
      destination,
      signal,
    ) => {
      if (
        assignment.workerSessionId === undefined ||
        assignment.workerSessionGeneration === undefined
      ) return null;
      const { baseSha } = await client.getRepositoryTargetHead(
        assignment.attemptId,
        {
          leaseToken: assignment.leaseToken,
          fence: String(assignment.fence),
          workerSessionId: assignment.workerSessionId,
          workerSessionGeneration: String(assignment.workerSessionGeneration),
        },
        destination,
        signal,
      );
      return baseSha;
    };
    const executorWithMerge = codingHarness === undefined
      ? executorWithChecks
      : createMergeTargetExecutor(executorWithChecks, {
        repository: codingHarness.repository,
        readTargetHead,
        readBaseBundle,
        readMergeBase,
        publishFor: publishArtifactFor,
      });
    const simulatorReady = config.androidEmulator?.state === "ready";
    const checkedExecutor = codingHarness === undefined && !simulatorReady
      ? executorWithMerge
      : createPreviewExecutor(executorWithMerge, {
        repository: () =>
          codingHarness === undefined
            ? Promise.reject(new Error("PREVIEW_REPOSITORY_NOT_CONFIGURED"))
            : Promise.resolve(codingHarness.repository),
        stateDir: config.stateDir,
        client,
        redactionSecrets: config.outputRedactionSecrets,
        ...(simulatorReady
          ? {
            simulator: {
              setup: () => probeAndroidEmulator(readWorkerEnvironment()),
            },
          }
          : {}),
        ...(netGuardInstalled() ? { loopback: issueLoopbackGrants() } : {}),
      });
    // A coding harness writes a step's pinned inputs into its attempt root
    // before it starts, from the same route the check executor reads.
    const readAttemptContext = async (
      attemptId: string,
      proof: AttemptProof,
    ) => {
      const served = await client.attemptContext(attemptId, proof);
      return served.value;
    };
    const toolGateway = createToolGatewayFactory(client, async () => {
      const registration = await registrationStore.load();
      return registration?.workerSessionId === undefined ||
          registration.workerSessionGeneration === undefined
        ? null
        : {
          workerSessionId: registration.workerSessionId,
          workerSessionGeneration: String(
            registration.workerSessionGeneration,
          ),
        };
    }, {
      stdioAllowlist: config.mcpStdioAllowlist ?? [],
      stdioWorkDir: config.mcpStdioWorkDir,
      sessionServerUrl: config.serverUrl,
    });
    const claudeExecutor = claudeHarness
      ? createClaudeHarnessExecutor({
        publishFor: publishArtifactFor,
        repositoryFor: () => claudeHarness.repository,
        readBaseBundle,
        readMergeBase,
        repository: claudeHarness.repository,
        timeLimitMs: claudeHarness.timeLimitMs,
        claudeExecutable: claudeHarness.executable,
        loginRenewer,
        model: claudeHarness.model,
        effort: claudeHarness.effort,
        coordinatorTimeLimitMs: config.claudeCoordinatorTimeLimitMs,
        coordinatorEffort: config.claudeCoordinatorEffort,
        stateDir: config.stateDir,
        gatewayUrl: config.serverUrl,
        redactionSecrets: config.outputRedactionSecrets,
        authSourceDir: config.claudeAuthSourceDir ?? join(home!, ".claude"),
        accountHomeFor: (assignment) =>
          accountFolders.accountHomeFor("claude_code", assignment),
        accountHomes: () => accountFolders.readinessHomes("claude_code"),
        readAttemptContext,
        readModelKey,
        askPersonFor: (assignment) => {
          const proof = attemptProofOf(assignment);
          if (proof === null) return undefined;
          return createAskPerson(
            createStepQuestionTransport(client, assignment, proof),
          );
        },
        onSignInExpired: claudeSignInRejected,
        // The design tool is a capability binding (#436): a Paper connection
        // bound to the step, its seat or its agent reaches the session through
        // the tool gateway, so the worker's own capability list no longer
        // decides it for the Claude harness.
        toolGateway,
        browserRunner,
        inner: checkedExecutor,
      })
      : undefined;
    const piExecutor = piHarness
      ? createPiHarnessExecutor({
        toolGateway,
        publishFor: publishArtifactFor,
        repositoryFor: () => piHarness.repository,
        readBaseBundle,
        readMergeBase,
        repository: piHarness.repository,
        timeLimitMs: piHarness.timeLimitMs,
        piExecutable: piHarness.executable,
        model: piHarness.model,
        effort: piHarness.effort,
        stateDir: config.stateDir,
        gatewayUrl: config.serverUrl,
        piAgentSourceDir: piAgentSourceDir!,
        accountHomeFor: (assignment) =>
          accountFolders.accountHomeFor("pi", assignment),
        redactionSecrets: config.outputRedactionSecrets,
        capabilities: config.adapterCapabilities,
        readAttemptContext,
        readModelKey,
        designToolAvailable: designToolAvailableFrom(config.capabilities),
        inner: checkedExecutor,
      })
      : undefined;
    const codexExecutor = codexHarness
      ? createCodexHarnessExecutor({
        toolGateway,
        publishFor: publishArtifactFor,
        repositoryFor: () => codexHarness.repository,
        readBaseBundle,
        readMergeBase,
        repository: codexHarness.repository,
        timeLimitMs: codexHarness.timeLimitMs,
        codexExecutable: codexHarness.executable,
        stateDir: config.stateDir,
        gatewayUrl: config.serverUrl,
        authSourceDir: config.codexAuthSourceDir ?? join(home!, ".codex"),
        accountHomeFor: (assignment) =>
          accountFolders.accountHomeFor("codex", assignment),
        redactionSecrets: config.outputRedactionSecrets,
        readAttemptContext,
        readModelKey,
        designToolAvailable: designToolAvailableFrom(config.capabilities),
        inner: checkedExecutor,
      })
      : undefined;
    // `review.independent` runs the Claude CLI read-only in a detached worktree
    // of the harness repository, so it is advertised only with the Claude
    // harness. It sits ahead of the adapter chain; a host still claims the job
    // only when `model` and `reviewer` are both in its enrolled capabilities.
    const reviewedClaudeExecutor = claudeHarness && claudeExecutor
      ? createReviewerExecutor({
        inner: claudeExecutor,
        repository: claudeHarness.repository,
        stateDir: config.stateDir,
        readBaseBundle,
        claude: {
          authSourceDir: config.claudeAuthSourceDir ?? join(home!, ".claude"),
          accountHomeFor: (assignment) =>
            accountFolders.accountHomeFor("claude_code", assignment),
          accountHomes: () => accountFolders.readinessHomes("claude_code"),
          claudeExecutable: claudeHarness.executable,
          loginRenewer,
          model: claudeHarness.model,
          effort: claudeHarness.effort,
          timeLimitMs: claudeHarness.timeLimitMs,
          onSignInExpired: claudeSignInRejected,
        },
        redactionSecrets: config.outputRedactionSecrets,
        credentialPaths,
        readModelKey,
        readAttemptContext,
      })
      : undefined;
    const harnessExecutors = new Map<string, WorkerExecutor>();
    for (
      const [harness, harnessExecutor] of [
        [claudeHarness, reviewedClaudeExecutor],
        [piHarness, piExecutor],
        [codexHarness, codexExecutor],
      ] as const
    ) {
      if (harness && harnessExecutor) {
        harnessExecutors.set(jobHarnessOf(harness.name)!, harnessExecutor);
      }
    }
    const defaultHarness = codingHarness === undefined
      ? undefined
      : harnessExecutors.get(jobHarnessOf(codingHarness.name)!);
    const workerExecutor = defaultHarness === undefined
      ? checkedExecutor
      : createHarnessDispatchExecutor(harnessExecutors, defaultHarness);
    // One wrapper around every adapter (#404): the session's operation
    // credential is written to an owner-only file for exactly as long as the
    // attempt runs, and the child environment is given its path, never the
    // value. Doing it here rather than per adapter is what keeps "does this
    // harness clean up" from being a per-harness question.
    const sessionAwareExecutor = withSessionCredentialFile(
      forgetModelKeyWhenAttemptEnds(
        workerExecutor,
        modelKeys,
        attemptPlacements,
      ),
      {
        stateDir: config.stateDir,
      },
    );
    await sessionAwareExecutor.initialize?.();
    const skillMaterializer = new SkillMaterializer(
      new SkillCache(config.stateDir),
      client,
    );
    const maintenanceAdapters = [
      ...workerMaintenanceAdapters(config),
      ...agentUpdateAdapters(probeTargets),
    ];
    if (maintenanceAdapters.length === 0) {
      console.warn(JSON.stringify({
        component: "worker-maintenance",
        event: "maintenance_no_managed_components",
      }));
    }
    const signInSupport = new SignInSupport();
    const agentDetection = new AgentDetector({
      targets: probeTargets,
      claudeLogin: (folder) => claudeLoginForProbe(folder),
      remoteLogin: (target) => signInSupport.of(target),
      isBusy: () =>
        codingHarnesses.some((harness) =>
          createHarnessBusyLatch(harness.repository).isBusy()
        ),
      placementTargets: (agentKey) => accountFolders.signInTargets(agentKey),
      credentialFingerprint: (agentKey) =>
        agentKey === "claude_code"
          ? claudeCredentialFingerprint(
            config.claudeAuthSourceDir ?? join(home!, ".claude"),
          )
          : null,
      acpLocations: {
        home: home ?? config.stateDir,
        probeDirectory: emptyAcpProbeDirectory(config.stateDir),
        findProgram: programOnPath,
      },
    });
    void agentDetection.detect("start");
    const maintenance = new MaintenanceExecutor({
      journal: await MaintenanceJournalStore.open(config.stateDir),
      adapters: maintenanceAdapters,
      refreshInventory: () => supervisor.refreshInventory(),
      report: async (operationId, body, idempotencyKey) => {
        await client.reportMaintenance(operationId, body, idempotencyKey);
      },
    });
    const workerUpdate = await createWorkerUpdater({
      stateDir: config.stateDir,
      serverUrl: config.serverUrl,
      version: config.version,
      platform: process.platform,
      arch: process.arch,
      autoUpdate: optionalEnvironmentValue("BAKERY_WORKER_AUTO_UPDATE"),
      buildTrustFile: optionalEnvironmentValue("BAKERY_WORKER_BUILD_TRUST"),
      startPath: optionalEnvironmentValue("BAKERY_WORKER_START"),
      checkoutCommit: optionalEnvironmentValue(
        "BAKERY_WORKER_CHECKOUT_COMMIT",
      ),
      protocol: WORKER_PROTOCOL_VERSION,
      fetch: (input, init) => fetch(input, init),
      now: () => new Date(),
      selfCheck: runSelfCheck,
      log: (line) => console.warn(line),
    }, {
      isIdle: () => supervisor.isIdleForUpdate(),
      beginRestart: () => supervisor.beginRestartForUpdate(),
      endRestart: () => supervisor.endRestartForUpdate(),
      restart: () => supervisor.restartForUpdate(),
    });
    const supervisor: WorkerSupervisor = new WorkerSupervisor({
      monitoring: options.monitoring,
      maintenance,
      workerUpdate,
      agentDetection,
      toolchain: createToolchainInventory(),
      accountFolders,
      config,
      client,
      registrationStore,
      // The wrapper, not the adapter chain: every attempt that holds a session
      // credential gets its file and loses it here.
      executor: sessionAwareExecutor,
      preparedSecretInvoker: createPreparedSecretInvoker(client),
      skillMaterializer,
      spool,
    });
    if (optionalEnvironmentValue("BAKERY_WORKER_STARTUP_MARKER") === "1") {
      console.log("WORKER_SUPERVISOR_STARTUP_REACHED");
    }
    options.onSupervisor?.(supervisor);
    const signIns = new SignInAttempts({
      stateDir: config.stateDir,
      server: client,
      folders: accountFolders,
      ready: () => signInSupport.any,
      accepting: () => !supervisor.isDraining,
      onSignedIn: async (agentKey) => {
        agentDetection.markCredentialReplaced(agentKey);
        await supervisor.refreshInventory().catch(() => undefined);
      },
    });
    let shutdownSignal: "SIGTERM" | "SIGINT" | undefined;
    const drainForSigterm = () => {
      shutdownSignal ??= "SIGTERM";
      void signIns.stop();
      void supervisor.drain();
    };
    const drainForSigint = () => {
      shutdownSignal ??= "SIGINT";
      void signIns.stop();
      void supervisor.drain();
    };
    process.on("SIGTERM", drainForSigterm);
    process.on("SIGINT", drainForSigint);
    const localDiscovery = claudeHarness
      ? startLocalMcpDiscovery(client, {
        allowlist: config.mcpStdioAllowlist ?? [],
        workDir: config.mcpStdioWorkDir,
      })
      : undefined;
    try {
      signIns.start();
      await supervisor.run();
      if (supervisor.fatalReason) {
        throw supervisor.fatalError ?? new Error(supervisor.fatalReason);
      }
      restartForAgentChange = supervisor.restartRequested;
      restartForUpdate = supervisor.restartForUpdateRequested;
      if (config.shutdownReceiptLaunchId && shutdownSignal === "SIGTERM") {
        shutdownReceiptIdentity = supervisor.shutdownIdentity ?? undefined;
        if (!shutdownReceiptIdentity) {
          throw new Error("WORKER_SHUTDOWN_IDENTITY_MISSING");
        }
      }
    } finally {
      localDiscovery?.stop();
      await signIns.stop();
      await agentDetection.stop();
      process.off("SIGTERM", drainForSigterm);
      process.off("SIGINT", drainForSigint);
    }
  } catch (error) {
    if (error instanceof WorkerShutdownQuiescenceError) {
      releaseStateLock = false;
      if (!import.meta.main) {
        await error.quiescence;
        releaseStateLock = true;
      }
    }
    throw error;
  } finally {
    if (releaseStateLock) await stateLock.release();
  }
  if (config.shutdownReceiptLaunchId && shutdownReceiptIdentity) {
    await publishWorkerShutdownReceipt({
      stateDir: config.stateDir,
      launchId: config.shutdownReceiptLaunchId,
      identity: shutdownReceiptIdentity,
    });
  }
  return { restartForAgentChange, restartForUpdate };
}

function startLocalMcpDiscovery(
  client: WorkerApiClient,
  stdio: Readonly<{ allowlist: readonly string[]; workDir?: string }>,
): { stop(): void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pass = async () => {
    const outcomes = await discoverLocalMcpServers(client, {
      ...stdio,
      signal: controller.signal,
    }).catch(() => []);
    for (const outcome of outcomes) {
      if (outcome.failure !== null) {
        console.error(JSON.stringify({
          event: "local_mcp_discovery_failed",
          connectionId: outcome.connectionId,
          code: outcome.failure,
        }));
      }
    }
    if (!controller.signal.aborted) {
      timer = setTimeout(pass, LOCAL_MCP_DISCOVERY_INTERVAL_MS);
    }
  };
  timer = setTimeout(pass, 60_000);
  return {
    stop() {
      controller.abort();
      clearTimeout(timer);
    },
  };
}

if (import.meta.main) {
  let monitoring = disabledMonitoring;
  let failed = false;
  let restartForAgentChange = false;
  let restartForUpdate = false;
  let startedConfig: ReturnType<typeof readWorkerConfig> | undefined;
  try {
    if (!netGuardInstalled()) throw new Error("WORKER_NET_GUARD_MISSING");
    const config = readWorkerConfig();
    startedConfig = config;
    monitoring = await initializeNodeMonitoring(
      config.sentry,
      "worker",
      config.serverUrl,
    );
    ({ restartForAgentChange, restartForUpdate } = await main({
      config,
      monitoring,
    }));
  } catch (error) {
    failed = true;
    monitoring.capture(error);
    const message = error instanceof Error ? error.message : "";
    const code = /^[A-Z0-9_.:-]+$/.test(message)
      ? message
      : "WORKER_START_FAILED";
    console.error(`worker stopped: ${code}`);
    if (error instanceof NativeExecutorError && error.diagnostic) {
      console.error(`worker diagnostic: ${error.diagnostic}`);
    }
    if (startedConfig) {
      const reported = await reportStartupFailure({
        config: startedConfig,
        reason: code,
        diagnostic: error instanceof NativeExecutorError
          ? error.diagnostic
          : undefined,
      });
      console.error(`worker startup report: ${reported}`);
    }
  } finally {
    await monitoring.close();
  }
  if (failed) process.exit(1);
  if (restartForAgentChange) {
    console.log(
      restartForUpdate
        ? "worker restarting: switching to the Bakery server's worker build"
        : "worker restarting: installed coding agents changed",
    );
    process.exit(AGENTS_CHANGED_EXIT_CODE);
  }
}
