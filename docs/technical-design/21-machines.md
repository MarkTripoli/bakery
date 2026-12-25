# Machines

Organization-owned machines: onboarding, harnesses, provider accounts and remote
maintenance.

[Open the desktop and mobile mocks in Paper](https://app.paper.design/file/01M1X504XVC45FC0VDK857A37D/K-0)

Status: proposed implementation contract derived from the approved
[Machines mocks in Paper](https://app.paper.design/file/01M1X504XVC45FC0VDK857A37D/K-0).
This chapter owns the machine product behavior and the catalog additions below.
Issue [B08.05] machine readiness adds the enrollment replacement/re-pair
columns, the machine inventory and readiness tables, the
provider-account/binding/auth-attempt records, the routes and the
`worker`/`worker_enrollment` event scopes described below, via migration
`0124_issue59_machine_readiness.sql` reconciled into `api-catalog.json` and
`transport-schemas.json`. The installer and the runtime acceptance lanes remain
unrun.

## User stories

| Story                     | User outcome                                                                                                                                             | Acceptance                                                                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M01 · Bring my machine    | As an organization Admin, I can connect my Linux server or Mac with one setup command, so Bakery can use compute I already own.                          | Setup installs the worker when absent, pairs it only to the selected organization, and starts its OS service. Repeating setup does not duplicate the machine.  |
| M02 · See it connect      | As an Admin, I can follow a vertical stepper and press **Start Listening**, so I know when setup worked.                                                 | A machine that checked in before the click is still found. Connected, verifying and ready are distinct; no timer manufactures success.                         |
| M03 · Understand capacity | As a Developer, I can see my organization's machines, supported harnesses, toolchains and current work, so I understand why a task is running or queued. | Stale, offline, incompatible and busy are explicit. I cannot view another organization's machines or change machine settings.                                  |
| M04 · Manage harnesses    | As an Admin, I can inspect and install approved Pi, Claude Code and Codex versions on a machine.                                                         | The UI distinguishes discovered external installs from Bakery-managed installs, reports actual versions, and never silently replaces an external installation. |
| M05 · Connect providers   | As an Admin, I can connect the accounts a machine's harnesses use, so work follows our chosen provider and billing route.                                | Account identity, auth health, supported actions and known usage are visible; credentials are not. Unsupported remote login has an explicit terminal handoff.  |
| M06 · Update safely       | As an Admin, I can review an available update and apply it remotely without surprising active sessions.                                                  | Checks are automatic; installation is Admin-triggered. New claims pause, active work finishes, the update is verified, and failure has a recovery action.      |
| M07 · Recover and retire  | As an Admin, I can diagnose, re-pair, pause or revoke a machine from any device.                                                                         | Lost connectivity never looks like successful removal. Revocation stops authority immediately; deleting cloud metadata does not claim to erase the host.       |
| M08 · Use any screen      | As an organization member, I can use the same machine views on phone, browser or desktop.                                                                | Shared operations, permissions and design tokens; reconnect after phone sleep; keyboard, touch, reduced-motion and long-content coverage.                      |

## Ownership and authority

- A registered worker identity belongs to exactly one organization. The
  organization onboards and operates its own machines initially; hosted
  provisioning is future work. A machine's organization is immutable. Moving it
  requires revocation, local cleanup and enrollment into the other organization.
  Do not share its credentials, worktrees, provider bindings or caches across
  organizations. The installer refuses a second organization in the same
  installation root.
- **Admin** manages enrollment, machine settings, provider bindings and
  maintenance. **Developer** reads safe machine/inventory status and uses
  permitted capacity through normal task admission. Owning a task does not grant
  maintenance rights. Worker credentials authenticate only the enrolled host and
  its granted protocol operations.
- Web and desktop call the same typed operations. OAuth MCP may expose safe
  reads and Admin maintenance actions with the existing read/operate/admin
  scopes and live organization membership. Enrollment tokens and provider-login
  secrets stay in the interactive web/terminal flow, outside model context. No
  extra role or blanket machine shell tool is introduced.
- The registered identity proves possession of a credential, not trustworthy
  hardware attestation. Advertised toolchains and check results are bounded host
  reports checked against policy. Same-user unsandboxed access to supervisor
  secrets fails readiness; the Mac isolation boundary must be demonstrated
  before scheduling work.

## Onboarding UX

**Add machine** first collects a display name, intended Linux/macOS platform,
architecture and task-slot ceiling. Architecture can be confirmed during setup;
a mismatch requires an Admin correction, not silently broader capability grants.
Store this intent in the enrollment; registration does not override the
slot/capability ceiling.

The connection screen uses the approved vertical sequence:

1. **Copy this command.** Show a verified, version-pinned setup command and a
   separate masked, short-lived enrollment token. Copy feedback means the
   clipboard write succeeded.
2. **Go into the machine.** Explain SSH for a server or Terminal for the Mac.
   Browser/desktop location is not the execution host.
3. **Paste into your terminal.** Setup checks prerequisites, installs if
   necessary, asks for the token through hidden input, pairs and starts the
   service. Installation errors remain visible in the terminal before the
   machine can report them remotely.
4. **Start Listening.** Load the enrollment's current status and subscribe to
   changes. Show **Listening → Connected, verifying → Ready for work**. A failed
   check shows **Connected, needs attention**, with the failed check and next
   action.

Watching is a presentation choice: pairing and verification proceed whether the
page is open or not. **Stop Listening** closes this view's subscription only.
**Cancel enrollment** invalidates an unused token; it cannot undo completed
registration. If registration wins that transaction race, show the resulting
machine and its explicit revoke action. **Generate new token** atomically
cancels a still-pending predecessor and creates a new enrollment; an expired
predecessor remains an expired audit record. Never issue another usable token
for a consumed enrollment.

The token has a ten-minute default lifetime, is returned once and never appears
in a command, URL, event, log, browser storage or ordinary GET response. The
one-paste link below puts a short link code in a command instead; the token rule
is unchanged, and the worker's own long-lived credential never appears in a
command either. After a page reload, an already-connected machine remains
discoverable; an unfinished enrollment whose token was lost requires
replacement. Mobile sleep pauses observation, not the worker.

## One-paste link (#70)

The owner's ruling (issue #70, 2026-11-21) replaces the copy-the-token steps
with one pasted command. A **link code** may appear in a command, because it is
limited the way a shell history needs: it expires in ten minutes, works once,
can only add one machine to the organization that made it, within the name,
slots and capabilities the Admin set, and is useless once the machine registers.
The worker still creates its own long-lived credential when it registers; that
credential never appears in a command, flag, environment variable or log.

A link code is eight characters from an alphabet with no 0/O, 1/I or L, shown as
`XXXX-XXXX`; capitals, spaces and the dash do not matter on input. That is about
39.6 bits, so every route that takes a code is rate-limited per source and per
code and answers `RATE_LIMITED` long before guessing covers a useful part of the
space. Only the SHA-256 of a code (namespaced per kind) is stored, on the
existing `worker_enrollments` row.

**With the code in the command.** `workers.enroll` (and
`workers.repairEnrollment` for **Set up again**) returns `linkCode` and
`command`, the whole line to paste:

```text
npx -y https://bakery.example/v1/worker/link.tgz link --server https://bakery.example --code K7QM-2XPD
```

The name may be left empty (the machine's host name is used) and the system and
processor may be left to the machine. The terminal calls
`worker.inspectLinkCode` with the code and what the machine is, prints the
organization, name, slots and system (not a coding agent: since #1136 the
machine runs every agent it finds), and asks one yes or no. An unsupported
system stops there and does not use the code up. On yes it installs the worker,
records the link (the code goes into the owner-only code file the worker reads,
never the binding), adds and starts the service. The worker then registers with
`linkCode` in place of `enrollmentToken`; registration checks the code's hash,
expiry and one use, the reported system against the supported list, and the slot
and capability ceiling, and consumes the row atomically. Inspection, issue and
consumption are audited.

**A machine you are not sitting at.** `link --server URL` with no code calls
`worker.createLinkRequest` (unauthenticated, rate-limited) and prints the short
user code and `/machines/link`. It keeps the device secret Bakery returned once
and polls `worker.pollLinkRequest` with it every `pollIntervalSeconds`. An Admin
types the code (`workerLinkRequests.find`), checks the host name and system, and
approves with name, slots and capabilities (`workerLinkRequests.approve`) or
declines. Approval creates the enrollment in the approving organization; the
next poll mints a fresh link code bound to it (replacing any earlier one, so no
code sits in storage) and the terminal continues as above. A request expires in
ten minutes, is decided once, and a request another organization decided is not
found by anyone else. Enter asks for a new code after expiry.

Supported systems come from the native support matrix
(`docs/backend-delivery/native-support-matrix.json`): a system is supported only
when its worker-target row is verified on a real host. Today that is Linux on
x86_64 and arm64. The server (`apps/server/src/modules/execution/link-codes.ts`)
and the web's systems table keep the same list, and a unit test fails when
either drifts from the matrix.

**Serving the CLI.** The npm scope has no confirmed owner, so until the owner
picks one the Bakery origin serves the command itself: `GET /v1/worker/link.tgz`
(public, `Cache-Control: public, max-age=300`, ETag) answers an npm tarball
holding a `package.json` with one `bin` and the bootstrap bundled into one ES
module that runs under Node 24+ (`npx` takes a tarball URL). The bundle is
committed at `packages/worker-bootstrap/generated/link-bundle.ts`
(`pnpm worker-link:generate`, built by esbuild; a unit test fails when it is
older than the bootstrap source), and the server packs it with fixed times,
owners and modes, so one commit always serves the same bytes. The tarball holds
code only, never a code or credential. It carries the release origin and trust
root from `packages/worker-bootstrap/src/release-config.ts`, so `link` on a new
computer installs the newest published release; see
[Which release a new computer gets](#which-release-a-new-computer-gets).

## One-command installation with npx

Use a small npm bootstrap with one `bin` entry that installs and launches the
compiled Deno worker. Node/npm are needed for this installation option, not for
the installed daemon. The proposed package name is `@bakery/worker`; ownership
and publication are not verified. Do not execute the example until the package
and release are published and verified. The UI substitutes an exact approved
release for `VERIFIED_VERSION`, never `latest` or a user-supplied package/URL.

```text
Proposed command shape — not published or runnable yet:
  npx @bakery/worker@VERIFIED_VERSION setup --server https://bakery.example

Terminal interaction:
  Target: Linux / arm64
  Worker release: exact approved version
  Install location and OS service: shown before modification
  Enrollment token: [hidden input]
  Organization and requested capacity: returned by enrollment inspection
  Continue with this organization? [confirm locally]
  Installing → Pairing → Starting service → Checking tools
  Connected. Return to Bakery and select Start Listening.

Existing installation:
  node bakery-worker-bootstrap-<release>.mjs pair --server https://bakery.example
  node bakery-worker-bootstrap-<release>.mjs status
  node bakery-worker-bootstrap-<release>.mjs doctor
  node bakery-worker-bootstrap-<release>.mjs drain
```

`npx` executes a package binary and can fetch an exact requested package version
into npm's cache. Retain its package-install prompt; the bootstrap must not
depend on npm lifecycle scripts. Run setup outside a repository and invoke the
verified installed worker by absolute path, not an arbitrary executable found in
a project's `PATH`.
[npm npx reference](https://docs.npmjs.com/cli/v11/commands/npx/)

The bootstrap performs these bounded steps:

| Step      | Contract                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preflight | Detect OS, architecture, supported libc/runtime prerequisites, available disk, writable install root and service manager. Check the existing installation and connection before modifying it. Report unsupported targets plainly.                                                                                                                                       |
| Acquire   | Download from the fixed Bakery release origin. Verify a signed release manifest with the shipped trust root, then digest and size of the exact platform binary. Bound redirects, download size and archive expansion; reject traversal, symlinks and path collisions. Manifest includes release, target, digest, size, protocol compatibility, state format and expiry. |
| Install   | Stage outside worktrees; atomically activate only after verification. Preserve an existing working install on failure. A non-destructive rerun resumes or reports already installed; it does not change versions or organizations implicitly. Never run the whole npm package as root.                                                                                  |
| Pair      | Use hidden input, or a protected input descriptor for headless setup. Inspect the token over TLS to display organization/intent before consuming it. Worker creates its own random credential and retries registration with the same enrollment/idempotency identity. No `--token` flag or environment-variable shortcut.                                               |
| Service   | Linux: dedicated unprivileged worker service with a narrow local privilege step for account/service installation. macOS: user LaunchAgent and explicit logged-in-session dependency for Xcode/keychain. Show the exact system changes; npm's prompt is not consent to arbitrary privilege escalation.                                                                   |
| Verify    | Wait for service health and accepted registration, then report actual checks. Preserve safe local diagnostics when Bakery cannot be reached. The web page decides readiness from server-confirmed state.                                                                                                                                                                |

The package itself is executable supply-chain input: verifying its downloaded
worker cannot retroactively make a compromised bootstrap trustworthy. Release
acceptance verifies npm publisher ownership, a pinned dependency graph,
provenance/signatures where supported, and the bootstrap artifact. Trust-root
rotation must be authorized by the previous root or an explicit out-of-band
operator action.

### Release origin and trust root

The fixed release origin is the GitHub Releases page of `MarkTripoli/bakery`.
A release build sets `RELEASE_CONFIG` to the `github-releases` origin form, so
the bootstrap fetches
`https://github.com/MarkTripoli/bakery/releases/download/v<release>/manifest.json`
and then the signed file from the same folder. The downloader refuses any other
path on github.com, any other host, and plain http (loopback http stays for
local test releases). GitHub answers a download with a redirect to
`release-assets.githubusercontent.com` or `objects.githubusercontent.com`; those
two hosts, over https on the default port, are the only places a redirect may
lead, inside the same bound of three hops, and their signed query string is
kept. The committed `release-config.ts` holds the origin and the public keys and
names no release. The release workflow overwrites it, with
`packages/worker-bootstrap/scripts/write-release-config.ts`, to pin the
bootstrap it builds to its own release.

The trust root is one Ed25519 key. Its private half exists only as the secret
`RELEASE_MANIFEST_SIGNING_KEY` of the GitHub environment `release`. Its public
half is the repository variable `RELEASE_MANIFEST_PUBLIC_KEY` (raw 32-byte key,
base64; several keys separated by spaces or commas), and the same keys are
committed in `release-config.ts`. The key id is `release-` and the first 16 hex
characters of the SHA-256 of the raw public key.

The workflow `.github/workflows/release.yml` runs on a `v*` tag in two jobs.
The `build` job can only read the repository: it stops unless the tagged commit
is on `main`, bakes the config, builds the bootstrap and the Linux worker,
which it publishes under both the linux-x64 and linux-arm64 names because the
payload is only JavaScript and shell,
records one digest over the built files and saves them to the Actions cache.
The `release` job, the only one in the `release` environment and the only one
with write rights, restores those files, stops unless they match that digest,
signs the manifest with `sign-release-manifest.ts` (which refuses a key whose
public half is not both in the variable and in the committed
`release-config.ts`, and never prints the key), attests build
provenance for every file with `actions/attest-build-provenance`, and publishes
the release; a version with a hyphen is published as a prerelease. Anyone can
check a file with `gh attestation verify <file> --repo MarkTripoli/bakery`; the
attestation proves where a file was built, and the manifest signature is what
the bootstrap trusts.

A signed manifest is valid for 90 days from the moment it is signed
(`MANIFEST_VALID_DAYS`). After that the bootstrap refuses to download that
release and says it is too old; workers already installed keep running. Cut a
new tag before the 90 days are up, so there is always a release that installs.

Before the signing secret is added, the owner must set up two protections in the
repository settings, because naming an environment in a workflow does not
restrict it:

1. Create the environment `release` with a required reviewer and a deployment
   rule that allows only `v*` tags.
2. Add a tag ruleset for `v*` that limits who may create, move or delete those
   tags.

What a release ships for a target is one executable file, `bakery-worker`: the
installer checks its digest and size, stages it, makes it mode 0755, points
`current` at it, and the systemd unit runs `<root>/current/bakery-worker` with
no arguments. The file is a POSIX `sh` launcher followed by a gzip tar payload,
built by `packages/worker-bootstrap/scripts/build-worker-release.ts`. The payload
keeps the repository layout of what the worker runs today: esbuild bundles of
`apps/worker/src/main.ts`, `src/net-guard-bootstrap.ts` and the four scripts
`run-worker.sh` starts (`worker-permissions`, `install-stdio-programs`,
`probe-native`, `egress-relay`), built in one pass with shared chunks so the
network and process guards are one module per process, plus `run-worker.sh`
unchanged and the exec-boundary launchers `launch.sh`, `egress.sh` and
`egress-inner.sh`. The bundles keep their `.ts` names, are plain JavaScript,
and run under Node's own type stripping exactly as the checkout does.

The machine needs Node.js 24 or newer; the worker does not bring its own. The
launcher uses `BAKERY_NODE` or the `node` on `PATH`, and when that is missing
or older than 24 it prints "Bakery worker needs Node.js 24 or newer: install it
from nodejs.org and run setup again" and exits 69. The bootstrap's `setup` and
`link` print the same line and exit 69 before doing anything. `link` records the
Node.js it runs with as `BAKERY_NODE` in the service settings, and on Linux it
stops before adding the service when the `bakery-worker` account cannot run that
file.

On Linux `link` also stops before adding the service, and says which one is
missing, unless the machine has systemd 254 or newer, has Bubblewrap at
`/usr/bin/bwrap`, and lets the `bakery-worker` account create user namespaces
with both `bwrap` and `unshare`. The account must also be able to run the
programs every run uses: `/usr/bin/ldd`, `/bin/sh`, `/usr/bin/git`,
`/usr/bin/true` and `/usr/bin/ip`. It does not need `/usr/bin/node`: the
`BAKERY_NODE` that `link` records is the Node.js it checks.

A worker run as an ordinary user service finds Node.js from `BAKERY_NODE`, then
the `node` on `PATH`, then `/usr/bin/node`, and takes Bubblewrap from
`BAKERY_WORKER_BWRAP`, which `run-worker.sh` keeps and which defaults to
`/usr/bin/bwrap` for the step sandboxes. Each path is resolved with `realpath`
and must be a regular executable file; the runtime closure and the sandbox are
built from the resolved file, never from the setting. A path the operator set is
used as given. A Node.js found by searching `PATH` or at the fallback is refused
when group or others can write to it. A failure keeps
`NATIVE_RUNTIME_CLOSURE_UNAVAILABLE` (or `NATIVE_SANDBOX_UNAVAILABLE`) and its
diagnostic names the setting to change.

Where AppArmor restricts unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns` is 1, the Ubuntu default),
`link` gives the worker its own copy of Bubblewrap and leaves the machine's
settings for every other program as they were. It adds:

- `/usr/lib/bakery-worker/bwrap`, a copy of `/usr/bin/bwrap` owned by root,
  mode 0750, group `bakery-worker`, so only root and the worker can run it
- `/etc/apparmor.d/bakery-worker-bwrap`, a profile that allows `userns` for
  that one path
- `bakery-worker-bwrap.service` and `bakery-worker-bwrap.path`, which copy
  `/usr/bin/bwrap` again at boot and whenever an update replaces it

The profile exists so that only the worker's copy of Bubblewrap may create user
namespaces. Loading it needs `sudo` once. It must load again at every boot:
`apparmor.service` loads `/etc/apparmor.d`, including on non-Ubuntu hosts that
use AppArmor. At start the worker runs its copy with
`--unshare-user --ro-bind / / true`; it does not read the kernel's list of
loaded profiles, which only root can read. If that fails the worker exits 71
with `WORKER_SANDBOX_UNAVAILABLE`. To recover, run
`sudo apparmor_parser -r -W /etc/apparmor.d/bakery-worker-bwrap` and restart the
worker. A worker that keeps exiting never reports checks, so its machine
shows as not ready once its checks expire.

The worker starts its boundary with that copy when it can run it, and the
sandboxes it makes for each step still use `/usr/bin/bwrap`. To remove all of
it, stop the worker service and run
`sudo sh /usr/lib/bakery-worker/remove-bwrap.sh`.

Otherwise the launcher unpacks the payload into
`.bakery-worker-<payload sha256>` beside itself, or under
`$XDG_CACHE_HOME/bakery-worker` (default `~/.cache`) when its own folder is not
writable. It copies the payload into a temporary folder, checks its digest
before extracting anything (exit 65 when it does not match), extracts it
readable by its owner only, writes a digest of the extracted files, syncs and
renames the folder into place. A later start reuses that folder only when it is
owned by the same user, holds no links, is not writable by group or others and
still matches the digest; otherwise it is unpacked again. A failed or
interrupted unpack removes its temporary folder, one older than an hour is swept
on a later start, and only the current and the previous unpacked copy are kept.

In a systemd unit with `DelegateSubgroup=supervisor` (systemd 254 or newer) the
launcher sets `BAKERY_WORKER_CGROUP_ROOT` to the unit's control group and hands
it the memory and process controllers. It then sets `BAKERY_VERSION` to the
release it was built from, puts the chosen Node first on `PATH` and runs the
bundled `run-worker.sh` with the same arguments. It uses no network. The unit
does not restart on exit 65, 69, 73 or 78 (the control group could not be set
up), which a restart cannot fix.

The bootstrap file `bakery-worker-bootstrap-<release>.mjs` is the fresh-machine
entry. `node bakery-worker-bootstrap-<release>.mjs link --server <url>`
downloads and installs that release when none is installed, adds the service and
starts it; `setup --release <release> --server <url>` installs and pairs without
adding a service.

#### Which release a new computer gets

The command on **Add machine** runs the bundle the Bakery server serves at
`/v1/worker/link.tgz`. That bundle is built from the committed
`release-config.ts`, which names no release, so when no worker is installed
`link` reads
`https://api.github.com/repos/MarkTripoli/bakery/releases` and installs the
newest published one: the highest full release, or the highest prerelease while
there is no full release. A draft, a tag that is not `v<release>` and a release
without `manifest.json` are not candidates. Up to ten pages of 100 releases are
read. The manifest and the file are then
checked as above, against the keys that came with the bundle from the Bakery
origin, not from GitHub Releases. Cutting a release needs no code change and no
server restart. A computer that already has a worker keeps it. GitHub allows 60
anonymous reads of that list an hour for one public address; past that, `link`
stops and says the limit can take up to an hour to reset.

The choice is made on the computer, not by the server, so the served bytes stay
the same for one commit, `npx` never holds a stale release in its URL cache, and
the command works when the server cannot reach GitHub. The server asks the same
question, and checks that manifest against the same keys, only to tell the Admin: `workers.enroll` and
`workers.repairEnrollment` answer `workerReleaseState` (`published`, `none` or
`unchecked`) and `workerRelease`. `none` means no release the command can
install: nothing is published, or the newest manifest has expired or does not
verify. The answer is kept for five minutes, a failed read is retried after 30
seconds, and **Add machine** and a repair warn only on `none`.

The signing key is a PKCS#8 PEM Ed25519 private key. The owner makes it once,
offline: `openssl genpkey -algorithm ed25519 -out release.pem`, stores it with
`gh secret set RELEASE_MANIFEST_SIGNING_KEY --env release < release.pem`, sets
the variable from
`openssl pkey -in release.pem -pubout -outform DER | tail -c 32 | base64`, and
then deletes the file.

Rotating the key takes three releases. First, generate the new key and add its
public half to `RELEASE_MANIFEST_PUBLIC_KEY` and to `release-config.ts` next to
the old one, still signing with the old key, and ship a release: every bootstrap
and every server from then on trusts both.
Second, once those bootstraps are what people run, replace the environment
secret with the new private key and ship. Third, remove the old public key from
the variable and ship, so new bootstraps no longer trust it. A suspected leak
skips the wait: replace the secret and the variable at once and ship, accepting
that older bootstraps cannot install the new release until they are replaced.

A platform release is one executable holding the worker's code; Node.js comes
from the machine.
Initial release targets are tested Linux glibc x64/arm64 and macOS x64/arm64;
cross-compilation support is not a substitute for running each acceptance lane.
`run-worker.sh` starts the worker inside the exec-boundary sandbox with its
network and process guards; OS isolation still protects against native
subprocess access.

Linux native capacity also requires the unprivileged `/usr/bin/bwrap` namespace
probe used by the worker. The readiness check reports `needs_attention` and
refuses native scheduling when bubblewrap or user/PID namespace support is
absent. The installer does not install packages, alter host security policy, use
sudo for a harness, or choose a privileged fallback. CI proves the exact probe
on the target runner; local availability is not treated as evidence for another
machine or image.

A machine without Node.js 24 is told to install it. Do not install Node, Xcode,
SDKs or harnesses silently. Local
single-machine mode uses the same enrollment/service contracts and the local
Bakery origin; trusted local HTTPS needs no Cloudflare account. Plain HTTP is
limited to deliberate loopback development, never a remote worker. No inbound
worker port, SSH password storage or new tunnel is required.

### Worker served by the Bakery server

A Bakery server hands out the worker built from its own commit, so a merge and a
server redeploy are all a fix needs to reach Add machine and every linked
machine. No GitHub release is involved and no GitHub API is read. Published
releases keep working: `setup --release` and the GitHub Releases fallback stay
as described above.

**Build.** The server image builds the worker with `build-worker-release.ts`
into `/workspace/.worker-build/bakery-worker`, versioned
`0.0.0-build.<first 12 of the release SHA>`. The payload is JavaScript and
shell, so one file serves linux-x64 and linux-arm64. A checkout runs
`pnpm worker:build` to make the same file; without it the server answers 404
and `link` falls back to GitHub Releases.

**Signing key.** Each deployment signs with its own Ed25519 key, derived with
HKDF-SHA256 from the server's `secretsKey` (info `bakery/worker-build-signing/v1`).
It is stable across redeploys, never stored or logged, and changes only when
the secrets key does. Its key id is `build-` and 16 hex characters of the
SHA-256 of the public key.

**Routes.** `GET /v1/worker/build/manifest.json` answers a manifest in the
release schema (same envelope, size, digest, protocol and state format), signed
by that key and valid for 90 days from when the process signs it; it is
re-signed after a day. `GET /v1/worker/build/bakery-worker` answers the file.
Both are public: they carry code, no secret.

**Add machine.** `link.tgz` carries `build.json`: the build version and the
deployment's public key. When the server has a build, `link` installs it from
`--server` (no redirects, same origin), verifies it with that key, stores the
signed manifest as `signed-manifest.json` beside the release, and writes the
pin `<root>/trust/build-trust.json` (server origin, key id, public key). The
bundle and the key come from the same origin the person typed, which is the
trust they already extend to the bundle itself. The Linux link script then
installs the pin as `/etc/bakery-worker/build-trust.json` (0644) and the
starter as `/usr/lib/bakery-worker/bakery-worker-start` (0755), both owned
by root in root-owned 0755 directories outside the install root, and points
the service's `ExecStart` at that starter. The install root
`/var/lib/bakery-worker` keeps releases and state for the worker account;
neither the worker nor its sandboxes write to the two system paths. When
the link package carries a server build (`build.json`), the link script
refuses with exit 85 before changing anything if the pin is missing, so a
server-built worker never starts without one. A link without a server build
installs from a published GitHub release and removes any old pin. The
starter is written with its install root and pin path, and hands both paths
to the worker as `BAKERY_WORKER_START` and `BAKERY_WORKER_BUILD_TRUST`. It
also writes the root setup level to `/var/lib/bakery-worker/root-setup.json`.

**Self-update.** The heartbeat reports `workerVersion` and `workerUpdate`
and its answer names `workerBuild` (version, key id, public key and
`rootSetup`, or null). When the version differs, the worker:

1. reports `needs_relink` and stays put when the machine has no pin: a pin is
   only ever written by Add machine, never taken from a heartbeat answer;
2. reports `key_changed` unless the pin's origin is its `BAKERY_SERVER_URL`
   and the key id matches the pin;
3. reports `needs_relink` when the build's `rootSetup` is higher than the
   level in `<root>/root-setup.json` (missing counts as 0), because the build
   needs an administrator step this machine has not had;
4. stops claiming and waits until no attempt runs (never mid-run);
5. downloads the manifest and file from its own server only, checks the
   signature against the pin and the file against the signed size and digest,
   and stages the release with its signed manifest under `staging/`;
6. runs the staged file with `--self-check` and keeps the current release if
   that fails;
7. writes `state/update-request.json` naming the staged release and exits 75,
   so systemd starts `bakery-worker-start` again. Pairing lives in `state/`,
   which an update never touches.

**Worker build.** A worker reports the build it runs as `workerVersion`. A
release started by its launcher reports that release's `BAKERY_VERSION`. A
worker started from a source checkout has `run-worker.sh` read the
checkout's `HEAD` commit, and only when the worker's own folder is the top of
that checkout, so a release folder inside another checkout gets no commit. It
then reports `0.0.0-build.<first 12 of that commit>`, the version the server's
build of the same commit has. `0.0.0-dev` is left only for a worker with
neither. The machines read carries `workerVersion` and `serverWorkerVersion`,
and a worker is behind the server when the two differ.

**Starter.** `bakery-worker-start` runs before every start. It checks each
release it may start: the file must match its `release.json` digest and size,
and once a pin exists it must also carry a `signed-manifest.json` that
verifies against the pin and names that digest and size. Without a pin, which only a
release installed from a published GitHub release has, the digest check alone
applies. It then writes the verified bytes it read to a fresh 0700 directory
under `<root>/started/`, removes older copies there, and runs that copy, so a
file swapped into `releases/` after the check is never the one started. On an
update request it verifies the staged release, copies it into `releases/`,
records `previous-release.json` and `update-trial.json`, and switches
`current` with one rename. It counts starts while the trial exists: the new
release gets two starts, and the third start without a confirmation points
`current` back at the previous release and records the rollback, which the
worker reports as `rolled_back` with reason `start_failed`. When a staged or current release fails its check, the starter
goes back to the previous verified release and records the rollback with
reason `integrity`; with nothing verified to go back to it exits 65 and
systemd does not retry. The new worker deletes the trial after its first
accepted heartbeat. A rolled-back version is not tried again until the
server's version changes. `BAKERY_WORKER_AUTO_UPDATE=off` turns updates off
for people who pin a published release.

A worker started by `run-worker.sh` from a git checkout has no release root.
When the server's version is a `0.0.0-build.<12 hex>` build that differs from
the checkout's, the worker waits until it is idle, writes
`update-request.json` with the build's commit prefix and exits 75. The launcher
then runs `update-checkout.sh` outside the sandbox, which refuses a dirty tree,
fetches `origin`, detaches HEAD at the commit and starts the launcher again. A
refused update is recorded in `update-refused.json` and the worker keeps
running its old commit.

**Machines page.** The server keeps the reported version and update state
(`current`, `waiting_for_idle`, `downloading`, `restarting`, `failed`,
`rolled_back`, `key_changed`, `needs_relink`) and the rollback reason
(`integrity` or `start_failed`) on the host row; the machine row and page show
"Worker <version>" and, while it differs from the server, the update state in
plain words.

**macOS.** The same file runs there once the launcher stops using GNU-only
`find -printf`, `readlink -f` and `sha256sum`, and a macOS acceptance lane runs
on a real Mac; then darwin targets join the manifest. The LaunchAgent already
restarts after a non-zero exit, so exit 75 works unchanged.

## State and readiness

Keep operator intent, connection liveness and verified readiness separate. A
single writable `online` flag cannot represent them safely.

| Dimension    | Values and authority                                                                                                                                                                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enrollment   | `pending`, `consumed`, `canceled`, `expired`; server time and a locked registration/cancel transaction decide the winner. `worker_host_id` is assigned on successful consumption.                                                                                       |
| Desired mode | `accepting`, `paused`, `draining`, `revoked`; Admin intent. Pause stops new claims; drain also waits for active attempts/processes to settle. Revoked is terminal for that credential generation.                                                                       |
| Connectivity | `online`, `stale`, `offline`; derived from authenticated server receipt time, never worker clocks or Admin PATCH. Starting point: heartbeat every 10 seconds with jitter, stale after 30 seconds, offline after 60. Existing attempt leases retain their own deadlines. |
| Readiness    | `checking`, `ready`, `needs_attention`; derived from current-generation checks, protocol compatibility, credential state and scheduling policy. Losing connectivity makes readiness unusable even if the last check passed.                                             |
| Capacity     | Configured slot ceiling, active leased attempts, eligible capabilities and available slots; calculated server-side. A host's reported free slots do not bypass the claim lock.                                                                                          |

Required check IDs cover supervisor health, credential isolation,
filesystem/spool access, disk threshold, supported worker protocol, and each
requested harness/toolchain. Results include status (`pass`, `fail`, `unknown`,
`not_applicable`), safe reason, observation/expiry time, checker version,
component digest and host generation. The server assigns receipt time and
rejects stale generations. Checks expire after five minutes initially, and
immediately after a relevant update, configuration change or process restart.
Unknown required checks block that capability. An unavailable optional iOS
toolchain does not block unrelated verified web capacity.

A check is fresh only when its host generation equals the host's current
credential generation, its inventory revision equals the current one and
`expires_at` is in the future; a check from an old generation or an expired
check cannot restore ready. A fresh failed `credential_isolation` check (and
every other non-capability check) blocks all claims; a fresh failed
`capability:<cap>` check blocks that capability only. With no fresh checks for a
dimension, readiness is `checking`, never falsely ready.

**Ready for work** requires live connectivity, accepting mode and at least one
permitted execution capability with fresh checks; each task still needs its
exact harness, toolchain, resource grants and provider route. Provider outages
can block that route without making the entire machine offline. A signed-in
provider is not proof of remaining quota.

The claim gate closes the same loop: `worker.claim` returns no assignment
(`204`) when the desired mode is not `accepting`, the host status is `revoked`,
or a fresh failed blocking check exists, instead of advertising capacity.

## Live status and I/O path

```text
Admin → workers.enroll → transaction(enrollment intent + token hash)
CLI → enrollment inspection → hidden-token confirmation
CLI → worker.register → transaction(host + credential hash + enrollment link + event)
OS service → worker.heartbeat → transaction(receipt + check status + event/outbox)

Start Listening → enrollment snapshot + highwater from one database snapshot
               → existing /v1/events subscribe(enrollment, after=highwater cursor)
               → replay changes that happened between snapshot and subscribe
               → invalidate/refetch safe status → show connected/checking/ready
```

Extend the existing `/v1/sync` and `/v1/events` scope union with
`worker_enrollment` and `worker`. Every snapshot, replay and delivery checks
current organization membership and resource authority. Enrollment status is
Admin-only; safe worker status is visible to Developers. Keep a consumed
enrollment addressable and able to project its linked machine's verification
state so the transition cannot lose events. Subscription filters resolve that
same authorized link. No client-supplied host ID establishes ownership.
`EnrollmentStatus` snapshots and replay resolve the true machine even when
registration races cancel, replace or an early check-in, because the locked
register/cancel transaction decides the single winner.

The status read returns
`EnrollmentStatus { enrollmentId, organizationId, state, expiresAt, workerHostId?, worker?, version, snapshotCursor }`;
`worker` is a bounded safe status projection, never credential material. Worker
events contain resource/version hints, not terminal output. Add
`worker_enrollment.updated`, `worker.inventory_changed`,
`worker.readiness_changed`, `worker.maintenance_updated` and
`worker.provider_binding_changed`; retain the existing
registration/health/update events. Their payloads carry only
`resourceId`/`resourceVersion` references, never tokens or provider responses.
Add nullable organization-constrained worker/enrollment references to the event
envelope and stored event scope, rather than hiding authorization in arbitrary
payload JSON.

Before subscribing, read current status: an early registration is success, not a
timeout. On cursor expiry, refetch the scoped snapshot. On a dropped stream,
show reconnecting and preserve the last confirmed state. After five seconds
disconnected, use one bounded REST poll every five seconds with backoff to 30
seconds; stop on cancel, expiry, logout, loss of permission or leaving the
screen. Abort superseded requests; older resource versions cannot replace newer
state. Pause background-tab polling and refetch on visibility return. Waiting
does not reserve a task slot or run an LLM.

## Harness and provider management

The daemon inventories the worker binary, every coding agent it detects (Pi,
Claude Code, Codex and ACP agents; see "Several agents per machine") and
declared toolchains through versioned host adapters. Each adapter implements
bounded discovery, version inspection, compatibility checks and supported
maintenance verbs using fixed executables/argument arrays. It is not a
user-supplied shell script. Capabilities such as remote login or rollback are
explicit adapter features, not promises every CLI can satisfy.

Inventory includes component ID/kind, actual version, install owner (`bakery` or
`external`), adapter version, update channel, compatible available version, last
check, verification state and maintenance support. Externally managed
installations are read-only until the Admin explicitly adopts a supported
install (for agents, pressing Update or turning on auto-update is that
adoption); adoption verifies ownership, path and recovery support before any
change. A changed binary invalidates dependent checks and session-resume
compatibility.

Check Bakery's approved release index on startup and at most every six hours
with jitter, ETag caching and bounded retries. Record check time and distinguish
**up to date**, **update available**, **unknown/offline** and **unsupported**.
Failure to fetch releases does not stop an otherwise healthy pinned harness.
“Update all” creates independently tracked operations for selected compatible
components and reports partial outcomes; it is not a cross-machine transaction.

Provider configuration separates an organization-owned provider account from its
per-machine/harness binding:

- A binding names provider, billing route (`subscription`, `api_metered` or
  `local`), harness, account reference and credential location. Model selection
  remains per task/default policy; a machine does not force one model globally.
- Subscription login stays with the host-native harness account. Bakery records
  safe identity/status metadata, not copied browser sessions. A supported
  provider device/browser login can be initiated remotely through a scoped
  expiring auth attempt; otherwise show the adapter's local terminal-login
  instructions and recheck afterward. Never invent an OAuth/device flow for an
  unsupported harness. State/PKCE and callback validation remain adapter-owned
  where applicable.
- API credentials use existing encrypted secret records and an explicit
  host/harness grant. Prefer brokered access when supported. A coding agent's
  model API key is released to an attempt only when three things hold: the
  machine has an enabled `api_secret` binding for the job's harness and provider
  that names the key; the key belongs to the job's project; and the key's own
  policy allows `model.inference` for the person who started the run. Only the
  worker holding the attempt's live lease can read it, each release is audited,
  and an attempt that is being canceled gets nothing. Direct harness credentials
  must be restricted to the work they can perform; an arbitrary shell running
  with those credentials can read them. They never inherit the supervisor's
  worker credential or privileged integration secrets.
- Account health and quota are keyed to verified provider/billing account
  identity. Multiple machines using the same account share its observation;
  never multiply remaining usage. Different organizations do not discover each
  other's account identity through deduplication. A display email alone does not
  prove the same billing account. Unknown/unverifiable quota remains null, with
  source and observation time.
- Reconnect and disconnect affect the named binding. Disconnect blocks new use
  immediately, fences affected active authorization where needed, and requests
  best-effort local credential cleanup; an offline machine cannot acknowledge
  erasure. Revoke a shared provider secret/account only through a separate
  explicit action showing all affected bindings.

## Several agents per machine (#1136)

The owner's request (issue #1136, 2026-11-28): one machine runs every coding
agent installed on it, finds agents by itself, says when one is out of date and
updates it, automatically only when the owner turns that on. This section
replaces the earlier one-agent-per-machine rule wherever the two disagree.

### One worker, many agents

- One worker process runs every enabled agent on its machine. Each job names its
  agent (`agentKey`), and the worker dispatches it to that agent's executor. A
  job never falls back to another agent; if its agent is unavailable it stays
  queued, or fails with a named reason when no machine can run it.
- Each machine keeps, per agent: `enabled` (on/off), `position` (order) and one
  default. The default is used when a run or workflow step names no agent. Order
  decides what the page lists first and which enabled agent becomes the default
  when the current default is turned off or removed.
- `worker.claim` matches a job only to a machine where that agent is enabled,
  detected Ready and has a free slot. Slots stay per machine, not per agent.
- The link flow no longer asks which agent to run. The terminal summary and
  `worker.inspectLinkCode` drop the coding-agent line; the machine reports what
  it found on its first inventory report. Link codes and enrollments stop
  carrying an agent choice.
- `BAKERY_CODING_HARNESS_CONFLICT` is removed. Several
  `BAKERY_<AGENT>_HARNESS=1` settings are valid together and each builds its own
  executor in a registry keyed by agent. What still fails config is a broken
  setting for one agent (`BAKERY_<AGENT>_HARNESS_INVALID`): that agent is
  reported `unsupported` with the reason and the others start. With no agent
  enabled by env, detection decides; the env flags become overrides (force off,
  or pin a path), not the only way to turn an agent on.

### Detection

The worker detects agents at start, every 15 minutes with jitter, and on demand
through the existing `refresh_inventory` maintenance verb. Fifteen minutes is
short enough that an agent installed by hand appears within one coffee break,
and long enough that running a few `--version` and status probes stays well
under the 5-minute check expiry budget. A detection run never starts while that
agent has a job running if the probe could touch its session state; version and
sign-in probes are read-only and may run beside work. The approved release index
is still read at most every six hours.

For each agent, detection reports:

| Field           | Meaning                                                                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentKey`      | Open identifier (below).                                                                                                                                               |
| `source`        | `builtin`, `acp_known` or `acp_registry`.                                                                                                                              |
| `version`       | Actual version from the agent's own version command, or null when it could not be read.                                                                                |
| `latestVersion` | Newest version the release index or registry offers; null when unknown.                                                                                                |
| `support`       | `supported` or `unsupported` against Bakery's per-agent supported range, with the range shown.                                                                         |
| `signIn`        | Per account folder (#1137): `signed_in`, `signed_out` or `unknown`, from the adapter's status probe. Never inferred from a file existing. The agent row rolls this up. |
| `features`      | `steering`, `toolGateway`, `usage`: each `true`, `false` or `unknown`.                                                                                                 |
| `installOwner`  | `bakery` or `external`, as today.                                                                                                                                      |

Built-in agents are Claude Code, Codex and Pi, each with its own adapter as
today. ACP agents (the [Agent Client Protocol](https://agentclientprotocol.com),
as bb's `plugins/provider-acp` drives them) come from two lists: a known list
shipped with the worker (agent key, launch command, version probe, supported
range) and the public ACP registry, read with the release index and cached. A
registry entry is only a candidate: the worker shows it once its command is
found on the machine and the ACP `initialize` handshake succeeds. Every ACP
agent runs through one generic ACP executor with fixed argument arrays; no
registry entry can supply a shell string.

The agent identifier becomes open. Contracts keep the built-in names and add a
pattern-checked key for ACP agents:
`agentKey = "pi" | "claude_code" | "codex"
| "mastra" | "acp:<slug>"`, where
`<slug>` is lowercase letters, digits and dashes, at most 64 characters.
`"mastra"` stays in the union because the existing contracts carry it for
library packages; it is not a machine agent and detection never reports it.
`packages/contracts/src/contracts.ts` and `library-packages.ts` change from
`z.enum` to this union. Unknown values in stored jobs still parse; scheduling
simply finds no machine for them.

An ACP agent may lack features the built-ins have. The page shows what it lacks
in plain words on its row: "Can't be steered while running", "No Bakery tools"
(no tool gateway), "Usage not reported". A job that needs a missing feature (for
example a workflow step that needs Bakery tools) does not schedule on that agent
and says why. Unknown usage stays null and reads "Unknown", never 0, in every
total that includes it.

### Status and updates

Each agent row shows one status and one action:

| Status                  | When                                                                     | Action                             |
| ----------------------- | ------------------------------------------------------------------------ | ---------------------------------- |
| **Ready**               | Supported version, signed in, checks fresh.                              | none                               |
| **Sign in**             | No signed-in, enabled account on this machine for this agent (#1137).    | Sign in (remote or terminal steps) |
| **Update available**    | Supported, signed in, `latestVersion` is newer. Both versions are shown. | Update                             |
| **Unsupported version** | Outside the supported range, or the version could not be read.           | Update, when one is offered        |

Only **Ready** and **Update available** agents take jobs, and only with an
account the job may use (#1137). A **Sign in** agent's jobs do not start; the
row shows how to sign in, using the existing provider auth attempt (remote flow
where the adapter supports one, terminal steps otherwise). Only the person who
will own the account can start that attempt; an Admin cannot. Any Developer may
start one for their own account (`providerAccount:manageOwn`). The worker
re-detects after the attempt finishes.

**Update** creates an `update_component` operation in the existing
`worker_maintenance_operations` journal for that agent's component. Each agent
gets a maintenance adapter (today only the worker itself has one): built-ins use
their own installer command; ACP agents use the update command from the known
list, or have no Update action when none is listed.

Auto-update is opt-in per agent per machine and **off by default**. With it on,
when detection sees a newer supported version the server creates the same
`update_component` operation with `trigger = auto` and the policy that enabled
it as the actor. With it off, nothing is installed without an Admin.

Every update, manual or automatic, waits until **that agent** is idle: no job of
that agent running or holding a resumable session on this machine. Claude Code
and Pi resume a session only on the exact version that wrote it, so updating
mid-session would strand it. Claims for that agent pause while it waits; other
agents keep claiming. The 30-minute idle wait applies to manual updates; an
automatic update has no deadline and simply waits for the next idle moment, but
never interrupts work.

After the switch the worker re-detects that agent and runs its version and
sign-in checks. The operation succeeds only when the new version reads back as
the target and is supported. A failed update keeps the old version where the
installer allows, records the reason (`update_failed` with the installer's
redacted message, `version_mismatch`, `unsupported_after_update`), and sets that
agent's row to the failure with a Retry. Other agents keep working; one agent's
failure is not a host-level blocking check.

This changes two earlier rules, and only these:

1. "Admin-triggered installs/updates" becomes: Admin-triggered, or automatic for
   an agent whose auto-update an Admin turned on for that machine. Turning
   auto-update on is an Admin action, audited, and shown on the row.
2. "Externally managed installations are read-only until adopted" becomes: still
   read-only by default, but turning on auto-update for an external install, or
   pressing Update on one, is the explicit adoption. The confirmation says
   Bakery will run that agent's own updater on the install it found. The worker
   binary itself stays Admin-triggered only.

### Linux account the worker runs as (decided)

**Decided by the owner on 2026-11-28: Option A on personal Linux machines.** The
worker runs as the owner's own account, so it sees the agents they installed and
the sign-ins stored in their home directory. Option B, the `bakery-worker`
service account, stays available for shared servers, where several people use
one machine and nobody's personal files should be in reach of jobs.

| Question            | Option A (chosen for personal machines): run the worker as the owner's account                                                                                                                | Option B (shared servers): install agents for `bakery-worker`                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What detection sees | Everything the owner installed and signed in to, on their own `PATH`.                                                                                                                         | Only agents installed in the service account's home or a shared prefix. The owner's own installs are invisible.                                                                                                       |
| Sign-in             | Already signed in; nothing new. Extra accounts get their own folders (#1137).                                                                                                                 | Each account signed in again as `bakery-worker` (`sudo -u bakery-worker <agent> login` or the remote flow), each into its own folder (#1137).                                                                         |
| Updates             | Run as the owner; updaters that write to `~/.local` or npm's user prefix just work.                                                                                                           | Run as `bakery-worker` on its own copies; global installs under `/usr` would need root and stay read-only.                                                                                                            |
| Security            | Jobs run with the owner's files, SSH keys and every credential they hold. A bad job reaches all of it. The sandbox narrows this per job (#1137).                                              | Jobs reach only the service account. Personal accounts and keys stay out of reach. Matches the current isolation check.                                                                                               |
| Installer and unit  | `link` installs a systemd **user** unit (`~/.config/systemd/user/bakery-worker.service`) and enables lingering (`loginctl enable-linger`) so it runs without a login session. No root needed. | `link --shared` installs a **system** unit with `User=bakery-worker`, needs root, lists agents found for the person running it, offers to install the same ones for the service account and prints the sign-in steps. |

The installer defaults to Option A. The rule that rejects an existing person's
account (`packages/worker-bootstrap/src/errors.ts`) is relaxed for the user unit
only; the system unit still refuses to run as a person. The machine records its
mode (`personal` or `shared`) on its first inventory report, and the page shows
it. On macOS the worker already runs as a user LaunchAgent in the logged-in
person's session, which is Option A. The `credential_isolation` check states
what it proves for each mode: under A, that each job's sandbox sees only its
chosen account folder; under B, that, plus that the service account cannot read
any person's home.

### Data, contracts and errors

- `worker_components` gains `agent_key` (nullable, set for agents), `source`,
  `sign_in_state`, `support`, `supported_range`, `feature_steering`,
  `feature_tool_gateway`, `feature_usage` (nullable booleans) and
  `latest_version`.
- New `worker_agent_settings`: `organization_id`, `worker_host_id`, `agent_key`,
  `enabled`, `position`, `is_default`, `auto_update` (default false),
  `auto_update_set_by`, `auto_update_set_at`. Unique
  `(worker_host_id, agent_key)`; one default per host is enforced in the service
  under the host-row lock, not by a trigger. A row is created enabled the first
  time an agent is detected.
- `worker_maintenance_operations` gains `trigger` (`admin` | `auto`) and a
  nullable `agent_key`. The one-mutating-operation-per-host guard stays.
- `worker_enrollments` and link codes drop the coding-agent field.
- Jobs and attempts carry `agent_key`; the claim query filters on it.
- Read shape:
  `WorkerAgent { agentKey, displayName, source, version,
  latestVersion, support, supportedRange, signIn, status, features, enabled,
  position, isDefault, autoUpdate, lastDetectedAt, lastUpdate? }`
  listed by `GET /v1/workers/{id}/agents` (Developer readable, no paths) and
  changed by `PATCH /v1/workers/{id}/agents/{agentKey}` (Admin, `If-Match`;
  enabled, position, isDefault, autoUpdate). Update reuses
  `POST /v1/workers/{id}/maintenance` with `update_component`.
- `worker.reportInventory` agent entries carry the detection fields above, a
  detection run ID and the trigger (`start`, `schedule`, `refresh`,
  `after_update`).
- New reason codes: `agent_not_enabled`, `agent_signed_out`,
  `agent_unsupported_version`, `agent_feature_missing`, `update_failed`,
  `version_mismatch`, `unsupported_after_update`, `agent_busy`. Turning off the
  last enabled agent is allowed and leaves the machine with no capacity, shown
  plainly; setting a disabled agent as default is `UNPROCESSABLE`.

### Acceptance for #1136

| # | Criterion                                                  | Proof                                                                                                                                  |
| - | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | All three appear without being chosen and each runs a job. | Link a real Linux machine and a real Mac with Claude Code, Codex and Pi; no agent prompt; one job per agent succeeds on its own agent. |
| 2 | A listed ACP agent installed later appears.                | Install one known-list ACP agent after linking; it appears by the next scheduled run (≤15 min) or Refresh.                             |
| 3 | Behind its release shows both versions and Update.         | Install an older supported version; row reads Update available with current and latest.                                                |
| 4 | Auto-update off installs nothing.                          | Newer version exists, auto-update off; no operation is created and the version is unchanged after two runs.                            |
| 5 | Auto-update on updates when idle and checks the version.   | Turn it on with a job running; the operation waits, runs after the job, and re-detection reads the target.                             |
| 6 | A failed update shows why; others keep working.            | Force an installer failure; the row shows the reason and Retry; a job on another agent runs meanwhile.                                 |
| 7 | Not signed in shows how to sign in; its jobs do not start. | Sign one agent out; the row reads Sign in with steps; its queued job stays queued with `agent_signed_out`.                             |

## Accounts and people per machine (#1137)

The owner's request (issue #1137, 2026-11-28): several accounts and several
people signed in on one machine, each person switching between their own
accounts, and an Admin view of every sign-in that cannot use any of them. This
section builds on #1136 and replaces the earlier one-binding-per-agent picture
wherever the two disagree.

### Rules that do not bend

These are hard limits. A change that breaks one is wrong, whatever it enables.

1. **Bakery never collects, stores, passes along or syncs a Claude subscription
   credential or session token.** A Claude subscription signs in on each machine
   through Anthropic's own flow, on that machine. The server never receives that
   credential, not even encrypted or in transit through a Bakery relay. By an
   owner decision of 2026-12-24, relaying an encrypted one-time code is allowed,
   from the browser to the machine and from the machine to the browser. The code
   is not the credential; the exchange for a token happens on the machine. The
   browser and the machine get each other's public key through the server, so
   this protects against stored or logged codes, not against a server that is
   itself taken over.
2. **One Codex `auth.json` is never shared across machines.** Each machine uses
   OpenAI's own sign-in, or an API key.
3. **API keys may be stored once in Bakery**, in the existing secrets store,
   used through the `model.inference` action, and used only on machines the
   key's policy permits.
4. **Any other provider: check its rules before storing its credentials.** This
   is a required step when a provider is added. The result is recorded in the
   provider table below, with the source link and date. Until it is recorded,
   that provider is per-machine sign-in only.
5. **Whoever controls a machine can read credentials kept on it.** Root, or the
   account the worker runs as under Option A, can read every account folder.
   Bakery cannot prevent this, and it does not pretend to. The UI tells a person
   who controls the machine before they sign in.
6. **Every account has exactly one person as owner.** Nobody else's job can use
   it, Admins included.
7. **Before release, the owner reads and accepts Anthropic's Commercial Terms**
   for products that run Claude Code. This is an owner action, tracked on the
   release checklist, not something a seat can do.

| Provider  | Subscription sign-in          | API key stored in Bakery     | Rules checked                                                                            |
| --------- | ----------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------- |
| Anthropic | Per machine, Anthropic's flow | Yes, secrets store           | 2026-11-28, [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| OpenAI    | Per machine, OpenAI's flow    | Yes, secrets store           | 2026-11-28, [Codex auth](https://learn.chatgpt.com/docs/auth)                            |
| Any other | Per machine only              | No, until its rules are read | Required before storing anything                                                         |

### Account model and ownership

- A **provider account** is one sign-in to one provider: a subscription signed
  in on a machine, or an API key in the secrets store. It belongs to the
  organization for billing and to **one person** as owner. Today accounts belong
  only to the organization; this adds the person.
- A **placement** is that account on one machine and agent: today's
  `worker_provider_bindings` row, now owned by the account's person. One machine
  holds any number of placements per agent, from any number of people.
- A subscription account exists only where it was signed in. Signing in on a
  second machine makes a second placement of the same account when the provider
  reports the same identity, so usage is not double counted.
- An API key account has one secret and a policy: which machines (all, or a
  named list) may use it, and which people besides its owner may use it. The
  policy is the only way one person's job uses another's account.

### One folder per account

Each placement has its own config folder on the machine, created by the worker:

```text
<worker data dir>/accounts/<agentKey>/<placementId>/
```

The worker points the agent at it with the agent's own setting
(`CLAUDE_CONFIG_DIR` for Claude Code, `CODEX_HOME` for Codex, the adapter's
equivalent for others). An agent with no such setting supports one account per
machine user and says so on its row. The account the owner already had before
linking stays where it is. The worker moves nothing: it records the agent's
default home folder (for example `~/.claude`) as an **adopted** placement owned
by that person.

Each job's sandbox mounts only the chosen placement's folder, read-write. For an
adopted placement that folder is the default home, mounted only for jobs of its
owner that chose it. Every other account folder, and the default home for every
other job, are not visible inside the sandbox. An API key job gets the key as a
job-scoped environment value and no account folder at all. The
`credential_isolation` check proves this per job: the sandbox lists exactly one
account folder, and reading a sibling fails.

### Choosing an account

- Each person sets a **machine default** per agent from their own placements.
- A run or workflow step may name an account (`accountId`) **per job**. The
  choice is checked when the job is created and again at claim.
- With none named, the job uses the starter's machine default, then their only
  signed-in placement on that machine, then an API key whose policy allows them.
  If none applies the job does not start: `no_permitted_account`.
- A job uses only an account of the person who started it, or an API key whose
  policy allows that person. Scheduled and workflow jobs act as the person who
  owns the schedule or started the run, never as the workflow's author.
- Claim matches a job to a machine only where a permitted, enabled, signed-in
  placement exists. A job never falls back to another person's account.
- The machine's own sign-in belongs to the person who linked the machine.

### What the server stores

| Kind                   | Server stores                                                                      | Server never stores                                        |
| ---------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Claude subscription    | Placement, owner, plan and safe display identity the adapter reports, state, usage | Any credential, token, cookie or file from the folder      |
| Codex subscription     | Same as above                                                                      | `auth.json` or any token from it; no copy between machines |
| API key (any provider) | The key, once, in the secrets store; its policy                                    | A plain copy outside the secrets store                     |
| Other providers        | Placement metadata only, until rule 4 is recorded                                  | Credentials                                                |

The worker reports sign-in state by running the agent's status probe against the
folder and sending only the allowlisted fields. The existing auth-attempt flow
is used for API keys and for any remote flow that completes on the provider's
own page with the credential written straight into the folder; the attempt
record never holds a subscription credential. Only the person who will own the
account can create its auth attempt.

A machine keeps its own Claude login. The private sign-in copy a step gets has
no refresh token, so only the worker renews. Under a lock, it copies the login
into a separate folder inside the login folder and runs `claude auth status`
there with a clean environment and a time limit. The CLI never runs on the login
folder itself to renew it. The exit code and output of that command do not show
what happened, so the worker decides by the file in the separate folder:

| File after the command | Result                                                        |
| ---------------------- | ------------------------------------------------------------- |
| New tokens             | The login is saved in one rename                              |
| Emptied tokens         | Refused; the login is kept and the machine asks for a sign-in |
| Unchanged tokens       | Unreachable; the worker tries again with a longer wait        |

A renewed login that was not saved, for example because the worker stopped, is
saved from the separate folder at the next start or the next use of the login.
A login with no refresh token needs a person to sign in.

A worker does not claim model or review work while a Claude login expires within
the longest configured step limit plus ten minutes. A step already claimed waits
before the model starts, until the login lasts long enough or the attempt is
cancelled. `renew-claude-login.ts <folder>` runs on the host against a login
folder the worker sees read-only, with the program named by
`BAKERY_CLAUDE_HARNESS_EXECUTABLE` or `claude`. It exits 0 when the login is
fresh, 3 when a person has to sign in and 75 when it should be run again later.

A Claude or Codex subscription may use terminal sign-in on the machine, a
browser flow that completes on the provider's page, or a flow that relays an
encrypted one-time code, from the browser to the machine or from the machine to
the browser. The server never receives a readable code, a token or a credential.
The browser and the machine get each other's public key through the server, so
this protects against stored or logged codes, not against a server that is
itself taken over.

### Who may sign in

Everyone in the organization who builds (Developer and Admin) holds
`providerAccount:manageOwn`. It covers only the caller's own accounts:

- `workerProviderAuth.create` (start a sign-in), `.get` and `.cancel` (read or
  stop my own attempt). Starting a sign-in on a placement with no account makes
  the caller its owner when the sign-in completes. A placement whose account
  belongs to someone else is refused with `AUTH_FORBIDDEN` reason
  `account_not_yours`, Admins included; another person's attempt reads as not
  found.
- `modelProviderAccounts.list` (check my accounts): a Developer sees only the
  accounts they own; a holder of `worker:manage` sees every account.
- `workerProviderBindings.list` moves to `worker:read`, so a Developer can find
  the placement to sign in on. It returns no credential.
- `workerProviderBindings.check`, `.signOut` and `.chooseAccount` (check, sign
  out or pick the account of my own placement). An Admin may also sign out
  another person's placement, but never checks it or points it at an account.

Every machine change stays `worker:manage` (Admin only): linking, re-pairing,
revoking, archiving, updating the machine, maintenance and agent installs,
creating placements and changing a placement's route or enabled state. Signing
in and checking accounts need a browser session; an access token cannot reach
these routes. A revoked or archived machine refuses a new sign-in.

### Admin view and its limits

One **Accounts** page for Admins lists every machine and every placement:
person, provider, plan, state (`signed_in`, `signed_out`, `disabled`, `unknown`)
and last checked. A person sees the same list filtered to their own accounts,
plus which machines still need their sign-in.

An Admin may **disable** a placement or account (jobs stop using it at once) and
**sign it out**. Sign-out never deletes a folder Bakery did not create. For a
placement Bakery created, the worker runs the agent's logout in that folder and
deletes the folder. For an adopted placement, the worker runs the provider's own
logout and disables the placement; it deletes nothing. An Admin can never start
a job on it, never pick it for a job, never reveal or export its credential, and
no route returns one. Disabling and signing out are audited with the actor and
shown to the owner.

### Before signing in

Before any sign-in on a machine, the page says who controls it, in plain words:
"This machine runs Bakery as Sam's account. Sam, and anyone with root here, can
read what you sign in with." For a shared server: "This machine runs Bakery as a
service account. Its administrators can read what you sign in with." The person
confirms before the sign-in steps appear. It also says why a subscription needs
a sign-in on each machine: the provider requires it, and Bakery never carries
the credential.

### Data, contracts and errors

- `model_provider_accounts` gains `owner_principal_id` (not null, FK to the
  person; existing rows take the Admin who created them), `kind` (`subscription`
  | `api_key`), `plan` (safe label, nullable), `disabled_at`, `disabled_by`.
- `worker_provider_bindings` (placements) gains `agent_key`, `folder_key` (the
  placement ID, never a path), `disabled_at`, `disabled_by`; unique
  `(worker_host_id, agent_key, account_id)`.
- New `worker_account_defaults`: `organization_id`, `principal_id`,
  `worker_host_id`, `agent_key`, `placement_id`; unique
  `(principal_id, worker_host_id, agent_key)`.
- New `provider_account_grants` for API key policy: `account_id`, nullable
  `worker_host_id` (null means every machine), nullable `principal_id` (null
  means owner only). Checked in the service, not the database.
- `worker_hosts` gains `run_mode` (`personal` | `shared`) and
  `controller_display` (safe label shown before sign-in).
- Jobs and attempts carry `account_id` and `placement_id`.
- Read shapes carry no credential field of any kind:
  `ProviderAccount { id, provider, kind, plan, owner, state, disabled,
  placements[] }`,
  `AccountPlacement { id, workerId, agentKey, state, lastCheckedAt, isMyDefault }`,
  `MachineSignInNeed { workerId, agentKey, provider, how }`.
- Routes: `GET /v1/me/accounts`, `GET /v1/me/accounts/sign-in-needs`,
  `PUT /v1/me/workers/{id}/agents/{agentKey}/default-account`,
  `GET /v1/admin/accounts` (Admin, keyset pages),
  `POST /v1/admin/accounts/{id}/disable`,
  `POST /v1/admin/placements/{id}/sign-out`. Every schema carries a description;
  generated REST and MCP parity as usual.
- New reason codes: `account_disabled`, `no_permitted_account`,
  `account_not_yours`, `account_signed_out`, `api_key_not_permitted_here`,
  `provider_rules_unchecked`. Naming an account the starter may not use is
  `AUTH_FORBIDDEN` with `account_not_yours`, and reveals nothing about it.

### Acceptance for #1137

| # | Criterion                                                        | Proof on a real machine                                                                                                                          |
| - | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | Switching my account changes my next job's account.              | Two of my Claude Code accounts on one machine; change the default; the next job's attempt records the new placement and its usage.               |
| 2 | Two people each use only their own account.                      | Two people signed in on one real machine; each starts a job; each uses its own; a probe in each job fails to read the other's folder.            |
| 3 | Admin sees every sign-in and no credential.                      | Admin opens Accounts; every placement listed; the response bodies contain no credential field or token value.                                    |
| 4 | Nobody else's job runs on my subscription.                       | Admin and another person name my account; both get `account_not_yours`; no attempt is created.                                                   |
| 5 | An API key saved once works on a permitted machine.              | Save a key allowing two machines; a job runs on each with no sign-in; a third machine refuses with `api_key_not_permitted_here`.                 |
| 6 | A new machine shows I need to sign in; the server never sees it. | Link a fresh machine; sign-in needs lists it with steps; after signing in, server logs, DB and traffic captures hold no subscription credential. |
| 7 | A disabled account stops the job and says why.                   | Admin disables an account; a job naming it does not start and reads `account_disabled`.                                                          |

## Remote maintenance and recovery

Default policy: automatic checks, **Admin-triggered installs/updates** (or
automatic agent updates an Admin opted in to, per agent per machine), and **wait
for active work to finish** (for an agent update, wait until that agent is
idle). The update review shows component, current/target version, source,
compatibility, active attempts, expected interruption and rollback support. No
silent paid-provider fallback or automatic major-version migration.

```text
queued → waiting_for_idle → staging → applying → verifying → succeeded
   └────────── before applying ──────────→ canceled / expired
staging/applying/verifying → reconciling → failed / rolled_back / succeeded
```

Create one durable `worker_maintenance_operations` record for a typed verb:
`refresh_inventory`, `verify`, `install_component`, `update_component`,
`rollback_component` or `remove_component`. Store the exact target
component/version/manifest digest, requesting principal, expected inventory
revision, captured desired mode, deadline and result. This is a host-operation
journal, not another general workflow engine. Inngest waits/retries via the
existing outbox; the existing task-attempt command enum remains
steer/follow-up/cancel.

Heartbeat returns a separate bounded `maintenanceAssignments` list. Each
assignment binds operation ID, host ID, credential generation, expected
inventory revision, monotonic maintenance fence and execution deadline. The
worker stores its phase and receipts durably before changing local state.
Duplicate delivery replays the same acknowledgment; it never executes an update
twice. Reports authenticate the current host generation/fence and reject changed
duplicate payloads. Check current Admin membership, host mode, component support
and policy again before dispatch and the irreversible switch phase.

Serialize mutating maintenance per host with a database uniqueness guard and a
supervisor lock. Close the claim gate under the same host-row lock used by
scheduling. Existing attempts may finish on their pinned versions; default idle
wait is 30 minutes, after which the operation needs attention without canceling
work. An explicit separate task cancellation remains available. Offline queued
requests expire after 24 hours and never execute unexpectedly on a later
reconnect. Read-only version discovery may continue while work runs.

Stage and verify first. Atomically switch the Bakery-managed binary only when no
affected processes remain. Worker self-update uses a separate OS-supervised
launcher/recovery helper, so the process being replaced is not its own sole
watchdog. Record the prior release and compatible state backup. Run local health
and await accepted control-service check-in before reporting success. The
service can restart while the browser is closed.

A lost acknowledgment or control-service outage leaves the result
**reconciling**, not failed-and-retried blindly. Inspect the actual installed
digest and local receipt when connectivity returns. Local health failure may
restore a known-good compatible release; unavailable server connectivity alone
is not proof the new binary is defective. No rollback across an incompatible
state migration. An adapter without safe rollback reports that before
installation and retains an explicit recovery path. Resume claims only after
verified completion/recovery and only if the latest Admin mode still permits
them; never overwrite a newer pause/revoke. If the deadline/fence expires during
a local switch, perform only the bounded local safety/recovery step already
authorized, keep claims closed, and reconcile under renewed authority before
further changes.

Cancel before applying prevents dispatch or staging continuation. After the
switch starts, report cancellation requested and reconcile; do not kill an
installer halfway through a filesystem change. Revocation denies network
authority immediately and triggers local stop at the next observation, but
Bakery cannot prove an offline process exited. Preserve quarantined worktrees
and audit history until reconciled. Removing the daemon itself requires local
uninstall; revocation alone does not delete files, third-party tools or
credentials.

Re-pairing consumes an enrollment bound to the exact revoked host and expected
credential generation, preserving its historical identity. Atomically replace
the credential hash/generation and invalidate old-generation reports. Start the
new generation paused and checking; an Admin resumes it after verification.
Archiving hides a revoked machine from the default list without erasing attempt,
billing or maintenance history. Local uninstall stops the service and removes
only Bakery-owned binaries/service files; worktrees, caches and credentials need
an explicit local cleanup selection.

Retirement is honest about what Bakery can know. Revocation is immediate whether
or not the machine is connected: the credential generation advances, so claims,
heartbeats, inventory and maintenance reports from the old credential are
refused, and every unfinished maintenance operation on the machine becomes
`canceled` with reason `host_revoked` in the same transaction. A revoked
credential cannot report anything afterwards, so no acknowledgement can arrive
after the fact. `WorkerHost.cleanup` therefore reads `not_requested` until
revocation, then `unconfirmed` with `requestedAt` set at the moment of
revocation, online or offline. It becomes `confirmed` only from host evidence: a
later re-pair of the same machine that reports the Bakery-owned binaries and
service files it removed. Neither revoking nor archiving ever sets `confirmed`;
lost connectivity never reads as removal. This release ships the `unconfirmed`
path only; no server path writes `confirmed` yet, so the field never
over-claims.

## Hosts the checks may reach

Repository checks (install, format, lint, typecheck, ui-rules) run in the
worker sandbox and may reach only the hosts on the repository's list, over
HTTPS on port 443. The list is stored by the server per repository
(`bakery.repository_check_host_lists` and `bakery.repository_check_hosts`,
migration 0436). It is not part of the repository profile: editing it changes
no profile digest or pin.

- `GET /v1/repositories/{id}/check-hosts` (`repositoryCheckHosts.get`)
  returns `RepositoryCheckHosts`: `version`, `hosts` (defaults first, then
  added, each A to Z, every row with `source`, `foundIn`, `addedByName`,
  `addedAt`), `removedDefaults`, `defaultsReadable` and `updatedAt`.
- `PUT /v1/repositories/{id}/check-hosts` (`repositoryCheckHosts.put`,
  organization admin) replaces the list. Each entry must be an exact DNS name
  of two or more labels: no scheme, port, path, wildcard, IP address, trailing
  dot, all-digit or hex label, `xn--` label, localhost or internal name
  (`.local`, `.internal`, `.localdomain`, `.lan`, `.arpa`); spaces around
  it are trimmed and upper case is lowered; at most 32. Idempotency-Key and
  If-Match with the current version (`"1"` before the first save) are
  required. An archived
  repository answers 409 `repository_archived`.
- Defaults are the known public registries (`registry.npmjs.org`,
  `registry.yarnpkg.com`, `jsr.io`, `npm.jsr.io`) that the repository's
  package files use (`package.json`, `deno.json(c)`, `jsr.json(c)`,
  `.npmrc`, `.yarnrc.yml`, `pnpm-workspace.yaml`, https URLs only), with
  the file each was found in. Any other registry a file declares is never a
  default: it stays blocked until an admin adds it by hand. When the list
  would pass 32, defaults are dropped from the end, never an added host.
  They are computed each time a default-branch inspection starts. Until an
  admin saves, the defaults alone are the list. After a save the stored rows
  decide: a removed default stays removed (listed under `removedDefaults`
  until added back), and a later inspection only adds registries it newly
  finds, as defaults, when they were never listed or removed.
  `defaultsReadable` is false when a package file could not be read.
- Each time a `quality.check` job is claimed the server sets
  `checkHosts` on the assignment input from the current list, so a retry or a
  running task sees an edit at its next claim.
- A check that needed a host not on the list ends `failed` with reason
  `blocked_host` and `blockedHosts` (up to three names); a readiness
  inspection check carries the same reason and field.
- The worker enforces the list, not just the page that shows it. It checks
  every host again with the same strict rules and fails the job with
  `CHECK_HOSTS_INVALID` before any process starts when one is refused. Each
  check command (and its tool probe) then runs in its own sandbox: with an
  empty list it has no network at all, otherwise only the listed names on 443,
  through a relay the worker serves for that one check. The relay reaches the
  host through a gateway endpoint of the worker's own egress relay. The
  gateway accepts a plain DNS name on 443 whose addresses are all public,
  from a registered token only, and answers `ok` before any byte is carried.
  Dials, replies and idle connections have time limits, and one token holds at
  most 64 connections. The relay creates a secret when it starts and hands it
  to the worker alone, through its environment. The worker reads it once at
  startup and removes it from that environment, so no process it starts
  inherits it. Registering a token needs that secret, and registering again
  replaces the token, so a restarted worker
  recovers and no other process in the sandbox can take the gateway over. The
  check cannot reach the server, a model provider, a loopback service or the
  worker's own allowlist, and it cannot see the worker's state folder. The
  folder holding the worktree's git administration is found once by the worker
  before the first check runs and must sit under the repository's
  `worktrees` folder; what a check writes into the worktree's `.git` file
  never changes what a later check can write. A failed check whose output
  shows a name lookup or request for an unlisted host is reported as
  `blocked_host` with up to three such names; another failure keeps its own
  reason. Those names come from the check's own output, not from a network
  record.
- Checks of different code never share a writable cache. Each repository has
  `check-caches/<repositoryId>/` under the worker's state directory (mode
  0700, created on first use). A check of the repository's base commit uses
  `base/`. A check of any other commit uses `revisions/<commit>/`, so what a
  candidate writes is read only by later checks of that same commit, never by
  the base or another commit. The four newest commit folders are kept, and a
  folder used in the last six hours is never removed, so a second attempt
  running at once keeps its cache. A cache is emptied when it passes 8 GiB or 2 million entries. Only that check's
  sandbox can write to its folder. `npm_config_cache`, `XDG_CACHE_HOME`,
  `DENO_DIR`, `pnpm_config_store_dir` and `COREPACK_HOME` point into it, so
  installs are not repeated for each check of one commit; no home-level
  credential file is placed there.

## Preview command

A task's live preview runs one dev command on the task's machine. The command
and an optional port belong to the repository and are stored by the server
(`bakery.repository_preview_commands`, migration 0438). They are not part of
the repository profile or its versioned working settings: a save changes no
digest and applies from the next preview start.

- `GET /v1/repositories/{id}/preview-command`
  (`repositoryPreviewCommand.get`) returns `RepositoryPreviewCommand`:
  `version`, the effective `command` with its `commandSource`
  (`custom`, `default` or `none`), `defaultCommand`, `defaultSource`,
  `defaultReadable`, `port`, `updatedAt` and `updatedByName`.
- `PUT /v1/repositories/{id}/preview-command`
  (`repositoryPreviewCommand.put`, organization admin) replaces the command
  and port; a null command uses the default and a null port finds the port
  automatically. A command is trimmed, not empty, one line and at most 500
  characters (an empty or multi-line one answers 422 `preview_command_empty`
  or `preview_command_multiline`); a port is 1 to 65535. Idempotency-Key and If-Match with the
  current version (`"1"` before the first save) are required. An archived
  repository answers 409 `repository_archived`.
- The default is read each time a default-branch inspection starts. It is the
  root `package.json` `dev` script run with the tool of the root lock file
  (`pnpm-lock.yaml` gives `pnpm dev`, `yarn.lock` gives `yarn dev`,
  `bun.lock` or `bun.lockb` gives `bun run dev`, otherwise
  `npm run dev`), else `deno task dev` when `deno.json(c)` has a `dev`
  task. With no dev script there is no default; `start` is never guessed.
  `defaultReadable` is false when `package.json` could not be read.

### Starting a task's preview

A person starts a preview from a task; the server runs it as one standalone job
(action `preview.run`, no workflow step) pinned to the machine that ran the
task's latest run. The row that tracks it is `bakery.preview_starts`
(migration 0441): one live start per task, with the commit, command, port,
status, a failure code and detail, and the last 8 KiB of the command's output.

- `POST /v1/tasks/{id}/preview/start` (`taskPreview.start`) answers the
  live start when there is one, otherwise queues the job. It refuses with 409
  `preview_command_missing`, `preview_no_commit`, `preview_no_machine`,
  `preview_machine_offline`, `preview_no_run`, `preview_no_repository` or
  `task_archived`. Only a person with `run:write` can start a preview and
  only one with `run:control` can stop it, never an agent session.
- `GET /v1/tasks/{id}/preview` (`taskPreview.get`) returns `PreviewStart`:
  `status` is `starting`, `ready`, `failed` or `stopped`; `previewId` is set
  only when ready. A start whose machine stopped answering reads as failed
  with `machine_offline`, and one whose job ended reads as `job_failed`.
- `POST /v1/tasks/{id}/preview/stop` (`taskPreview.stop`) stops the preview,
  cancels a queued job directly and sends the machine a `cancel` command for a
  running one. A repeat returns the same stopped start.
- The worker (`apps/worker/src/preview-job.ts`) checks out the commit in a
  private worktree, runs the command with `/bin/sh -c` in its own process
  group and a private HOME, finds the port, opens the preview tunnel first and
  registers the preview only after the tunnel is open. The port is the
  command's configured port when there is one; otherwise it is the first
  local port the command's output names or its process session listens on
  (read from `/proc` on Linux) that accepts a connection, searched for 60
  seconds. It reports progress with `POST /v1/worker/attempts/{id}/previews/progress`
  (phase, log tail, port, failure code) and the server answers `stopped` once a
  person has stopped the start. The job holds its lease until a person stops it
  or four hours pass; a stop, a lost lease or the time limit ends the command's
  whole process group. A command that exits, a port not found, a tunnel that
  will not open and a refused registration each end the job with the matching
  failure code and the redacted log tail.
- A preview job needs no budget reservation and no capability. Its claim is
  filtered to the pinned machine and to a start still queued.

### Simulator on a task's machine

A person can open the Android emulator of the machine that ran the task. The
job is the same standalone shape as a preview (action `preview.run`,
`bakery.preview_starts` with `kind = 'simulator'`, migration 0448), plus a
`step` (the boot stage the worker last reported) and a `device` label.

- A machine advertises the `android-emulator` capability when KVM, the
  emulator, adb and an AVD are all present; otherwise it reports the first
  missing piece as `kvm_missing`, `emulator_missing`, `adb_missing` or
  `avd_missing`, and the task shows setup instead of a Start button.
- `GET /v1/tasks/{id}/simulator` (`taskSimulator.get`) returns
  `SimulatorOverview`: `availability` is `ready`, `needs_setup`, `offline`,
  `other_task`, `no_repository`, `no_run` or `archived`, with the machine, the
  setup reason and the task holding the emulator when there is one.
  `POST .../simulator/start` and `.../simulator/stop` mirror the preview
  routes. One live simulator is allowed per machine and one per task, so a
  a start that cannot proceed answers 409 `simulator_<availability>`, for
  example `simulator_other_task`.
- The worker (`apps/worker/src/simulator-job.ts`) boots the AVD headless,
  waits for `sys.boot_completed`, serves screenshots from a loopback server,
  opens a tunnel to it first and registers the preview only after the tunnel
  is open. Progress carries the current step. A stop, a lost lease or the time
  limit kills the emulator process group. The screenshot server answers only
  requests that carry a random per-session header, which the tunnel adds and
  no viewer can set; the emulator console keeps its default authentication,
  with the token in the per-attempt home. The emulator's adb port has no
  authentication, so a machine runs one emulator for one task at a time (the
  one-live-simulator-per-machine rule) and offers the capability only when its
  owner has set the emulator up.
- The screen is live. The loopback server answers `GET /screen.png` with one
  `adb exec-out screencap -p` frame, shares a capture among overlapping
  requests and reuses a frame for 100 ms. The web page asks for the next frame
  150 ms after the last one loads, pauses while the tab is hidden, and reports
  the screen as not answering when no frame arrives within 2 s.
- Input is forwarded by the server, never by the browser. `POST
  /v1/tasks/{id}/simulator/input` (`taskSimulator.input`, permission
  `run:control`, Idempotency-Key required) takes a `SimulatorInput`: a tap at
  a fraction of the screen (`x`, `y` between 0 and 1), one named key (back,
  home, overview, enter, backspace, delete, tab, escape and the four arrows)
  or up to 500 characters of printable ASCII text without `%`. The server
  posts it to the worker's `POST /input` over the in-process preview tunnel,
  so the preview origin needs no CORS and its cookie is never used to write.
  It answers 409 `simulator_not_running` when no emulator runs for the task,
  `simulator_unreachable` when the tunnel is gone and `simulator_input_failed`
  when adb refused it. The worker turns a tap into `input tap X Y` on the
  last frame's pixel size (or `wm size`), a key into `input keyevent N` and
  text into `input text` with spaces as `%s` and quotes escaped, runs them one
  at a time in arrival order, and answers 413 above 2048 bytes of body.

## Data-model additions

All records inherit Bakery IDs, timestamps and optimistic versions. New
relationships use composite `(organization_id, id)` foreign keys and live
authorization. JSON fields below are bounded, versioned, described contracts—not
arbitrary configuration. Every Zod parent, field, union member and derived
schema requires meaningful metadata descriptions.

| Record                          | Fields / change                                                                                                                                                                                                                  | Integrity and purpose                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worker_enrollments`            | Add intended name, OS, architecture, slot ceiling, `state`, `canceled_at`, nullable `worker_host_id`, nullable `replacement_of_id`, nullable `target_worker_host_id` and `expected_credential_generation`                        | Pending intent survives reload. Token consumption/cancel is atomic; linked/re-pair host is in the same organization. Re-pair binds the exact existing host and replaces its generation without transferring organization. No normal response contains token hash. From #70 also a nullable unique `link_code_hash`, and name/OS/architecture are nullable until a link-code registration records what the machine reported. |
| `worker_hosts`                  | Add `desired_mode`, `inventory_revision`, `protocol_version`, `readiness_revision`, `archived_at`, `cleanup_state`, `cleanup_requested_at`, `cleanup_confirmed_at`; keep last heartbeat receipt and credential generation        | Split intent from derived liveness/readiness. Remove client writes to observed versions or online/offline state. Archive only after revocation; retain identity referenced by attempts.                                                                                                                                                                                                                                     |
| `worker_components`             | `organization_id`, `worker_host_id`, stable adapter/component key, kind, actual version/digest, install owner, available version, channel, observation time and structured support flags                                         | Unique `(worker_host_id, component_key)`; changing inventory increments host inventory revision. Paths stay host-local unless a scoped diagnostic explicitly needs one.                                                                                                                                                                                                                                                     |
| `worker_checks`                 | `organization_id`, `worker_host_id`, optional component FK, check ID/version, host generation, inventory revision, status, observed/received/expiry times and safe Problem reference                                             | One latest result per host/check/component; history goes to bounded audit/diagnostic evidence. Stale reports cannot replace a newer result or grant capability.                                                                                                                                                                                                                                                             |
| `model_provider_accounts`       | `organization_id`, provider key, verified account/billing identity when known, billing route, safe display identity, auth/usage observation metadata and optional existing secret FK                                             | Organization-owned identity and quota source, not one allowance per machine. Do not merge unverified identities; no new secret vault or duplicate spending ledger.                                                                                                                                                                                                                                                          |
| `worker_provider_bindings`      | `organization_id`, host/component/account FKs, enabled state, auth mode/location, optional secret FK, auth generation, last checked time and safe problem                                                                        | Explicit authorized account placement. Provider identity is not mutable freeform config. Native credentials remain local; secret references never imply unrestricted access.                                                                                                                                                                                                                                                |
| `worker_provider_auth_attempts` | `organization_id`, binding FK, requesting principal, host generation, flow/state, expiry, encrypted temporary protocol state and result                                                                                          | Single active attempt per binding; bounded lifetime, one winning completion, authenticated identity and replay protection. Login challenge/reveal responses are session-scoped and non-cacheable, not events.                                                                                                                                                                                                               |
| `worker_enrollment_mutations`   | `organization_id`, enrollment FK, verb (`cancel`/`replace`/`re-pair`), idempotency key and TTL                                                                                                                                   | Admin-side idempotency ledger for cancel/replace/re-pair; unique per enrollment+verb+key so a retried Admin mutation replays its original outcome instead of double-consuming a token.                                                                                                                                                                                                                                      |
| `worker_link_requests` (#70)    | Hashes of the user code and device secret, reported host name/OS/architecture and whether supported, expiry, then on decision the organization, decision, decider, idempotency key/digest and the enrollment an approval created | Created without an organization; the organization is set by the deciding Admin. Decided once; no CHECK constraints or triggers. The link code itself lives only as `worker_enrollments.link_code_hash`.                                                                                                                                                                                                                     |
| `worker_inventory_replays`      | `organization_id`, worker host FK, report ID                                                                                                                                                                                     | Idempotent inventory report ledger keyed `(worker_host_id, report_id)`; an identical replay returns the same acknowledgment, a changed duplicate is rejected.                                                                                                                                                                                                                                                               |
| `worker_provider_auth_reports`  | `organization_id`, attempt FK, report ID                                                                                                                                                                                         | Replay ledger for provider-auth reports keyed `(attempt_id, report_id)`; an identical replay returns the same acknowledgment, a changed or duplicate completion is `STATE_CONFLICT`.                                                                                                                                                                                                                                        |
| `worker_maintenance_operations` | `organization_id`, host/component FKs, typed verb, exact target pin, actor, expected inventory/host generations, phase, fence/expiry, idempotency key, desired-mode revision, safe result and diagnostic reference               | One nonterminal mutating operation per host. Atomic phase/version transitions and deduplicated receipts. Terminal records retained for audit; no raw shell command input.                                                                                                                                                                                                                                                   |
| `domain_events`                 | Add nullable worker/enrollment scope FKs and typed event payloads                                                                                                                                                                | Organization-constrained subscriptions work before a task exists. Public payloads contain references/versions, not tokens or provider responses.                                                                                                                                                                                                                                                                            |

Use existing artifact/blob storage for bounded diagnostic bundles when needed,
with the worker scope and retention explicitly authorized. Keep ordinary status
structured and small. Do not place full stdout, environment dumps or harness
resume handles into these tables or the event stream.

## REST, MCP and worker contract additions

These are the required catalog deltas, not routes already shipped. Preserve
`/v1/workers` and existing operation names; the user-facing label is
**Machines**. List endpoints use the existing opaque cursor `Page<T>`, default
25/max 100. All mutations require idempotency keys; PATCH requires `If-Match`.
Creates that enqueue host work return `202` with a durable tracking location;
ordinary enrollment creation returns `201`.

| Operation                                   | REST                                                                                                               | Access and result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workers.enroll` (extend)                   | `POST /v1/worker-enrollments`                                                                                      | Admin; persist intended configuration and return one-use token + enrollment ID/expiry, plus a ten-minute one-use `linkCode` and the one-line `command` (#70). Name, OS and architecture are optional: an empty name becomes the host name, and the machine reports its system.                                                                                                                                                                                                                                                                                                                                                                              |
| `workerEnrollments.get`                     | `GET /v1/worker-enrollments/{id}`                                                                                  | Admin; safe `EnrollmentStatus` and snapshot cursor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `workerEnrollments.cancel`                  | `PATCH /v1/worker-enrollments/{id}`                                                                                | Admin; If-Match + Idempotency-Key. Only cancel pending state. A consumed registration returns `STATE_CONFLICT` with no identity leak; an expired enrollment stays an audit record.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `workerEnrollments.replace`                 | `POST /v1/worker-enrollments/{id}/replacements`                                                                    | Admin; atomically invalidate unused predecessor and issue a new token. An expired predecessor remains expired; never reissue a token for a consumed enrollment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `worker.inspectEnrollment`                  | `POST /v1/worker/enrollment-inspection`                                                                            | Enrollment-token proof; bounded organization/intent/expiry preview, no consumption or additional authority. Rate-limited, no-store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `worker.register` (extend)                  | `POST /v1/worker/registration`                                                                                     | Enrollment proof (the token or, from #70, `linkCode`; exactly one); enforce intended platform/slot/capability ceiling, persist enrollment-to-host link atomically. A link code admits only a supported system, is rate-limited per source and per code, and is consumed only by this registration.                                                                                                                                                                                                                                                                                                                                                          |
| `worker.inspectLinkCode`                    | `POST /v1/worker/link-code-inspection`                                                                             | Public, rate-limited per source and per code, no-store. Organization name, machine name, slots, capabilities, whether the reported system is supported, the supported systems and expiry. Never consumes the code. Unknown, expired and used codes answer `not_found`/`expired`/`used` with no organization.                                                                                                                                                                                                                                                                                                                                                |
| `worker.createLinkRequest`                  | `POST /v1/worker/link-requests`                                                                                    | Public, rate-limited per source. Accepts only `linux` or `macos` as the system, so an unauthenticated caller cannot put free text on an Admin's screen. Returns the user code and a device secret once; both stored as hashes. Grants nothing.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `worker.pollLinkRequest`                    | `POST /v1/worker/link-requests/{requestId}/polls`                                                                  | Public with the device secret; a wrong secret is not found. `pending`/`approved`/`declined`/`expired`; approved and unregistered returns a fresh link code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `workerLinkRequests.find`                   | `POST /v1/worker-link-requests/lookups`                                                                            | Admin (`worker:manage`), rate-limited per principal and per code. Only what the machine said about itself; a request another organization decided is not found.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `workerLinkRequests.approve` / `.decline`   | `POST /v1/worker-link-requests/{id}/approvals` / `/declines`                                                       | Admin, Idempotency-Key. Decided once (`STATE_CONFLICT` reason `approved`/`declined` otherwise); approval creates the enrollment with the chosen name, slots and capabilities.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `workers.list/get/update` (refine)          | Existing `/v1/workers` routes                                                                                      | Developer reads safe `WorkerHost` projection including `desiredMode`, derived connectivity (`online`/`stale`/`offline` from server receipt time) and readiness (`checking`/`ready`/`needs_attention`) with `readinessReason`; no credential material and no client-writable liveness. Admin `workers.update` (If-Match) changes name and desired mode only — `WorkerUpdate.status` maps `online`→`accepting`, `offline`→`paused`, `draining`→`draining`, `revoked`→`revoked`; slots/capabilities/toolchain versions are accepted within the enrolled ceiling. Observed fields remain server-derived.                                                        |
| `workers.repairEnrollment`                  | `POST /v1/workers/{id}/enrollments`                                                                                | Admin; exact same-organization host/generation target, one-use re-pair token and the same one-paste `linkCode` + `command`. Old generation remains revoked; active work is fenced.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `workers.revoke`                            | `POST /v1/workers/{id}/revocations`                                                                                | Admin; invalidate credential generation, claims and subscriptions; cancel unfinished maintenance (`host_revoked`); retain historical identity and record cleanup as unconfirmed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `workers.archive`                           | `POST /v1/workers/{id}/archives`                                                                                   | Admin; revoked hosts only (else `STATE_CONFLICT` reason `not_revoked`), preserve historical references, return safe archived state; archiving an archived host returns it unchanged. `workers.list` hides archived hosts unless `includeArchived=true` (the cursor is bound to that choice); `workers.get` still reads them.                                                                                                                                                                                                                                                                                                                                |
| `workerComponents.list`                     | `GET /v1/workers/{id}/components`                                                                                  | Developer; typed installed/available/support projection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `workerMaintenance.create/list`             | `POST/GET /v1/workers/{id}/maintenance`                                                                            | Admin creates typed pinned operation; Developer reads redacted progress.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `workerMaintenance.get/cancel`              | `GET /v1/workers/{id}/maintenance/{operationId}`; `POST .../{operationId}/cancellations`                           | Developer reads; Admin requests cancellation under phase rules.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `modelProviderAccounts.list`                | `GET /v1/model-provider-accounts`                                                                                  | `providerAccount:manageOwn`; a Developer sees only accounts they own, `worker:manage` sees all; `Page<ModelProviderAccount>` of organization-owned provider accounts — provider, `billing_identity`/`identity_hash` unique per `(organization_id, provider, identity_hash)` so cross-org identities never discover each other, billing route, safe `display_identity`, `verified_at`, `auth_state` (`unknown`/`signed_in`/`signed_out`/`invalid`) and quota source/remaining/observed time. Quota is null when unknown, never coerced to zero. No billing identity value is returned. Developers see only non-sensitive availability in worker projections. |
| `workerAgents.list/update`                  | `GET /v1/workers/{id}/agents`; `PATCH .../{agentKey}`                                                              | Developer reads `WorkerAgent` in the machine's order, no paths; Admin changes enabled, position, isDefault, autoUpdate with `If-Match` (one enabled default per machine; a disabled default is `UNPROCESSABLE`).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `workerProviderBindings.list/create/update` | `GET/POST /v1/workers/{id}/provider-bindings`; `PATCH .../{bindingId}`                                             | List: `worker:read` (Developer). Create/update: Admin; declare a provider/billing route for authentication, change the route or disable the binding. The account is chosen with `chooseAccount`. Unique per `(worker_host_id, component_key, provider)`; carries `billing_route`, `enabled`, `auth_mode` (`host_native`/`api_secret`), `credential_location` (`harness_host`/`bakery_secret`), optional secret/account FK, `auth_generation`, `last_checked_at` and a safe problem — never credential values.                                                                                                                                               |
| `workerProviderAuth.create/get/cancel`      | `POST /v1/workers/{id}/provider-bindings/{bindingId}/auth-attempts`; `GET/PATCH .../auth-attempts/{authAttemptId}` | `providerAccount:manageOwn` (Developer and Admin); the account's own person only, never an Admin on another person's behalf; create issues a bound, expiring attempt (`remote_device`/`remote_browser`/`terminal` flow), GET returns safe state only. The challenge is delivered once, at create/request time, to the initiating principal; responses are session-scoped and no-store, and protected challenge material is never returned raw or emitted as an event. Terminal-only adapters return an explicit terminal handoff (`flow=terminal`, safe local login instructions) instead of a fabricated remote login.                                     |
| `workerProviderBindings.check`              | `POST /v1/workers/{id}/provider-bindings/{bindingId}/checks`                                                       | `providerAccount:manageOwn`; the account's own person only, Admins included. Reads the machine's latest reported sign-in state for the placement's agent and records it on the placement (`safeProblem` `signed_out` or cleared, `lastCheckedAt`). An unknown report changes nothing. A placement that is `signed_out_on_request` or `not_signed_in` clears only when the person has asked to sign in since the last sign-out or account choice, did not cancel that request, and a report observed after it says signed in. Returns the placement, never a credential.                                                                                     |
| `workerProviderBindings.signOut`            | `POST /v1/workers/{id}/provider-bindings/{bindingId}/sign-outs`                                                    | `providerAccount:manageOwn` for my own placement; another person's needs `worker:manage` (Admin), else `account_not_yours`. Cancels open sign-ins, bumps `authGeneration` and marks the placement `safeProblem` `signed_out_on_request` until a completed sign-in, or a check that reads a signed-in report observed after a new sign-in request. Only the record in Bakery changes; the machine stays signed in until it removes its own folder (#1137 part 2). Audited with the actor and the account owner. Signing out again leaves the placement as it is but is still audited, so it undoes a sign-in request made since the first sign-out.          |
| `workerProviderBindings.chooseAccount`      | `POST /v1/workers/{id}/provider-bindings/{bindingId}/account-choices`                                              | `providerAccount:manageOwn`; points the placement at one of my own accounts for its provider. A placement already on someone else's account, or another person's account, is `account_not_yours`, Admins included. Changes only the account, never the machine, enabled state or billing route. Sets `safeProblem` `not_signed_in` and clears `lastCheckedAt`; the placement is ready again after a completed sign-in, or a check that reads a signed-in report observed after a new sign-in request that was not canceled.                                                                                                                                                                 |
| `workerProviderBindings.disable/enable`     | `POST /v1/workers/{id}/provider-bindings/{bindingId}/turn-offs`, `.../turn-ons`                                     | `worker:manage` (Admin). Turns a placement off or back on for the Agent sign-ins page and the Everyone view. Off records `disabled_by_principal_id` and `disabled_at`, cancels open sign-ins and makes placement refuse the binding (`no_permitted_account`); nothing is signed out. On clears both. A repeat is a no-op. Audited as `workerProviderBindings.disable` / `.enable` and announced as `worker.provider_binding_changed`. Sign-out now also records `signed_out_by_principal_id` and `signed_out_at`. |
| `workerProviderBindings.listAll`            | `GET /v1/provider-bindings?q=&status=`                                                                              | `worker:manage` (Admin). Every person's sign-in on every live machine, keyset-paged by person name, machine name, then id. `q` matches the person or machine name; `status` is `signed_in`, `signed_out`, `off` or `checking`. Rows (`ProviderSignIn`) carry person, agent, provider, plan, machine, status, last checked and who turned it off or signed it out and when. Never the sign-in name, email, billing identity or credential location; `modelProviderAccountId` only on the caller's own rows. |
| `workerProviderBindings.listSignIns`        | `GET /v1/workers/{id}/sign-ins`                                                                                     | `worker:read` (Developer). The same `ProviderSignIn` rows for one machine, for the Accounts tab's Everyone view and for Use by default, which finds the caller's own accounts through `mine` and `modelProviderAccountId`. |
| `worker.reportInventory`                    | `POST /v1/worker/inventory`                                                                                        | Current worker; bounded inventory/check report with report ID, boot ID, expected revision and current generation. Rejected when the report host generation differs from the current credential generation or the expected inventory revision mismatches; components declaring capabilities outside the host's granted set are rejected (`UNPROCESSABLE`). An accepted report bumps `inventory_revision` on component changes and `readiness_revision`, and emits `worker.inventory_changed`/`worker.readiness_changed`. Safe allowlist, bounded response acknowledgment.                                                                                    |
| `worker.heartbeat` (extend)                 | Existing heartbeat route                                                                                           | Current worker; add maintenance assignments/acks and supported provider-auth commands in distinct typed fields. Existing task commands unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `worker.reportMaintenance`                  | `POST /v1/worker/maintenance/{operationId}/reports`                                                                | Current worker + maintenance fence; monotonically sequenced phase/check/receipt reports. Duplicate exact report returns the same result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `worker.reportProviderAuth`                 | `POST /v1/worker/provider-auth-attempts/{id}/reports`                                                              | Current worker + matching binding/auth/host generation; `challenge_requested` -> server-generated bounded challenge stored encrypted (never returned raw); completion -> binds the verified account inside the same organization transaction, deduplicating identity by org+provider+`identity_hash`, bumps the binding `auth_generation` and records a safe redacted result. An identical replayed report returns the same acknowledgment; a changed or duplicate completion is `STATE_CONFLICT`. Cross-binding or stale-generation completion is rejected (`AUTH_FORBIDDEN`/`STATE_CONFLICT`). Credentials never persist.                                 |

A remote sign-in adds three routes to the table above:

- `workerProviderAuth.submitCode`,
  `POST /v1/workers/{id}/provider-bindings/{bindingId}/auth-attempts/{authAttemptId}/codes`:
  `providerAccount:manageOwn`, the starter only. Takes the encrypted code once,
  while the attempt waits for one.
- `worker.listProviderAuthAttempts`, `GET /v1/worker/provider-auth-attempts`:
  current worker. Lists its open remote sign-ins.
- `worker.claimProviderAuthCode`,
  `POST /v1/worker/provider-auth-attempts/{id}/code-claims`: current worker.
  Returns the encrypted code and removes it in the same transaction.

`worker.reportProviderAuth` also takes `link_ready`, `signed_in` and
`failed_with_reason`. The link, both encrypted codes and both public keys are
removed when the attempt ends.

Remote maintenance/auth dispatch uses host-generation-bound assignments through
authenticated heartbeat responses; each kind has its own schema, deadline and
idempotent receipt. Provider auth never piggybacks on a task prompt. A new
verified account discovered during authentication is linked in the same
organization transaction; raw claims do not create a verified account identity.

Expose read/maintenance MCP tools only after the matching registry operation
exists, with the same generated input/output and current grants. Token-producing
enrollment, inspection and interactive auth-challenge routes have no MCP tool.
Every list and error follows
[the shared transport contract](02-transports-and-operations.md); no
machine-specific RPC bus, worker WebSocket or exception hierarchy.

## Errors, limits and notifications

Use `StandardError({ slug, status, params?, cause? })`, throwing guards and
`problemResponse`. Reuse `AUTH_REQUIRED`, `AUTH_FORBIDDEN`, `AUTH_EXPIRED`,
`PRECONDITION_FAILED`, `STATE_CONFLICT`, `UNPROCESSABLE`,
`IDEMPOTENCY_PAYLOAD_MISMATCH`, `MALFORMED_REQUEST`, `BODY_TOO_LARGE`,
`WORKER_UNAVAILABLE`, `DEPENDENCY_UNAVAILABLE`, `DEPENDENCY_TIMEOUT` and
`RATE_LIMITED`. New machine routes map consumed/canceled enrollment races to
`STATE_CONFLICT`, slot-ceiling violations and capability escape attempts in
inventory reports to `UNPROCESSABLE`, and cross-binding or stale-generation
worker provider-auth reports to `AUTH_FORBIDDEN`; see
[Backend rails](04-backend-and-errors.md) for the canonical mappings. Register
bounded machine reason codes in params/check results (for example
`unsupported_platform`, `release_verification_failed`, `externally_managed`,
`check_failed`, `maintenance_in_progress`); they are not another exception tree.
Invalid/expired token responses reveal no foreign-organization identity. After
stream upgrade, use its existing safe problem frame or close/resync path.

Defaults: inventory/check report ≤256 KiB and 100 entries, safe diagnostic text
≤8 KiB, at most 20 maintenance/auth assignments per heartbeat, and one active
mutating maintenance operation per host. Protocol errors and subprocess output
pass explicit allowlists/redaction before events, traces or logs. Use host,
enrollment, operation and trace IDs for correlation. Observe check-in latency,
pairing failure reason, stale duration, update duration/outcome and
reconciliation backlog; do not count installer activity as model token usage.

Create durable organization-visible activity for enrollment success, failed
verification, prolonged disconnection and maintenance terminal outcomes. Notify
the requesting Admin when action is required, using the shared
communication/outbox interfaces; dedupe by resource/generation/transition. A
routine heartbeat or unchanged failed version check is not a notification. If
Slack is unavailable, the web/desktop activity remains authoritative.

## Design-system mapping and acceptance

Reuse the approved Paper shell and existing `Button`, code/log, field, feedback,
status and inspector contracts. Compose the stepper from these primitives, with
no machine-specific palette or font. **Machines** is the product label;
`worker_*` remains internal vocabulary. The page families are inventory,
add-machine details, connect/listen/ready, harnesses, provider bindings, update
review/progress, and settings/recovery.

The 160ms copied feedback and 220ms confirmed-state transition are semantic
additions to the shared motion scale, not per-screen literals:
`--duration-feedback`, `--duration-status` and `--distance-status-enter` (4px).
Keep existing 120/180/240ms roles. The listening signal has a shared
`--duration-listening-cycle` (1200ms) opacity-only loop while subscribed. Stop
the loop when hidden or disconnected. Reduced motion has instant changes and a
static signal. Paper shows static state frames; Storybook demonstrates behavior
with the same tokens. Retain focus, announce state with `aria-live="polite"`,
and never autofocus a success card.

| Acceptance lane   | Evidence required before shipping                                                                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh install     | Clean Linux x64/arm64 and Mac x64/arm64; Node-assisted and native paths; no Deno preinstall; permission refusal, unsupported platform, interrupted download, bad signature, failed service start and idempotent rerun.                                            |
| Enrollment        | Expired/replaced/canceled token; wrong organization; forbidden capability/slot/platform; two registrants racing; lost response retry; exact same-host re-pair; no credential leakage.                                                                             |
| Realtime          | Registered before click; snapshot/subscribe race; duplicate/out-of-order update; expired cursor; tab sleep/reload; early registration followed by verification failure; permission revoked while listening.                                                       |
| Readiness         | Authenticated but unsafe host cannot claim; old check/generation cannot restore ready; offline Mac never reroutes iOS work to Linux; partial capability failure preserves valid capacity.                                                                         |
| Maintenance       | Busy host waits; new claims stop atomically; duplicate delivery; external install protection; concurrent Admin changes; cancel/revoke offline; crash before/after binary switch; worker self-update; incompatible rollback and unknown outcome reconciliation.    |
| Provider bindings | Supported remote flow and terminal fallback; shared-account usage not duplicated; unknown quota; expired login; cross-org account/binding denial; offline disconnect never claims credential erasure.                                                             |
| UI parity         | Light/dark, 320/390 phone and tablet/desktop modes, 200% zoom, keyboard, 44px touch targets, long labels, pseudo-locale/RTL, reduced motion, focus retention, no clipping and all errors/retries. Compare actual Paper component geometry and tokens.             |
| Contract parity   | Reconcile these records/routes/scopes/events into data-model.json, api-catalog.json and transport-schemas.json together; recursive schema descriptions, generated REST/MCP parity, org FKs and matching ERDs. No implementation uses a generic JSON escape hatch. |

All runtime acceptance lanes remain unrun. The approved mocks and this chapter
specify what to build; they do not establish a published installer, installed
daemon or verified machine.
