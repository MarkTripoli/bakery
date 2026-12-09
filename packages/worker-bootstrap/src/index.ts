export {
  BOOTSTRAP_ERRORS,
  BootstrapError,
  type BootstrapErrorCode,
} from "./errors.ts";
export {
  detectTarget,
  KNOWN_TARGETS,
  type ReleaseTarget,
  SUPPORTED_TARGETS,
  type TrustedKey,
  type VerifiedManifest,
  type VerifyOptions,
  verifySignedManifest,
} from "./manifest.ts";
export { newestPublishedRelease } from "./latest-release.ts";
export {
  type InstallOptions,
  installRelease,
  type InstallResult,
  type ProcessInfo,
  type ProcessProbe,
  type StagedFile,
} from "./install.ts";
export {
  type EnrollmentPreview,
  hasUnsafeCharacter,
  hasVisibleCharacter,
  inspectEnrollment,
  normalizeServerOrigin,
  PAIRING_FILE,
  type PairingBinding,
  pairInstallation,
  type PairOptions,
  type PairResult,
  readHiddenToken,
  readProtectedToken,
  TOKEN_FILE,
} from "./pairing.ts";
export {
  type Command,
  type CommandIo,
  parseCommand,
  runCommand,
} from "./cli.ts";
export type { HiddenInputStream } from "./pairing.ts";
export {
  type ChangeActor,
  describeChanges,
  environmentFilePath,
  environmentFileText,
  LINUX_SERVICE,
  LINUX_UNIT_PATH,
  MACOS_LABEL,
  planLinuxService,
  planMacService,
  renderLaunchAgent,
  renderSystemdUnit,
  type ServiceSpec,
  type SystemChange,
  workerPath,
} from "./service.ts";
export { boundedDownload, type DownloadOptions } from "./download.ts";
export {
  type Check,
  type CheckStatus,
  describeChecks,
  describeStatus,
  doctor,
  doctorExitCode,
  type HashFile,
  type InstallationState,
  installationStatus,
  type Operation,
  type OperationIo,
  type PairingState,
  parseOperation,
  planDrain,
  type Probes,
  runOperation,
  type ServiceState,
  type StatusOptions,
  type StatusReport,
} from "./operations.ts";
export {
  type FileSystemStats,
  linuxServiceState,
  macServiceState,
  type Spawn,
  type Spawned,
  spawnProgram,
  spawnWithTimeout,
  systemProbes,
} from "./probes.ts";
export {
  type GitHubReleases,
  installForLink,
  installFromOrigin,
  type InstallFromOriginOptions,
  type ReleaseConfig,
} from "./bootstrap.ts";
export {
  installFromServerBuild,
  type InstallFromServerOptions,
  SERVER_BUILD_FILE_PATH,
  SERVER_BUILD_MANIFEST_PATH,
} from "./bootstrap.ts";
export {
  BUILD_TRUST_DIRECTORY,
  BUILD_TRUST_FILE,
  type BuildTrust,
  buildTrustPath,
  parseBuildTrust,
  parseServerBuild,
  readBuildTrust,
  readBuildTrustFile,
  type ServerBuild,
  writeBuildTrust,
} from "./build-trust.ts";
export { type BootstrapIo, runBootstrap } from "./main.ts";
export {
  meetsNodeRequirement,
  MINIMUM_NODE_MAJOR,
  NODE_REQUIREMENT_MESSAGE,
  NODE_TOO_OLD_EXIT_CODE,
} from "./node-requirement.ts";
export {
  type LinkCommand,
  type LinkIo,
  LinkStepFailed,
  parseLinkCommand,
  type RegisteredHost,
  runLink,
  type ThisMachine,
} from "./link.ts";
export { recordLink } from "./pairing.ts";
export { isExactRelease } from "./manifest.ts";
export { readPairingBinding } from "./pairing.ts";

export {
  MAX_RECORD_BYTES,
  readRecord,
  UnreadableRecord,
} from "./bounded-read.ts";
export {
  BUILD_REFUSED_EXIT_CODE,
  renderWorkerStart,
  WORKER_START_FILE,
  workerStartPath,
} from "./worker-start.ts";
