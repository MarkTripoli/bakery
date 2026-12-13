# ARM CI runner on AGX-32G

AGX-32G (aarch64, 8 cores, 29 GB) runs two GitHub Actions runners for this
repository, `agx32-1` and `agx32-2`, with the labels `self-hosted`, `Linux`,
`ARM64`, `agx32`, `bakery-arm` and `bakery-heavy`. The host is shared with
other projects under the `mtripoli` user: touch only the paths below.

## What takes jobs here

A job lands here only when its `runs-on` set is `[self-hosted, linux,
bakery-heavy]` with no `hetzner` or `X64` label. Today that is
`full / auth browser`. Every pull-request lane stays on `ubuntu-24.04` (#330).

These lanes stay on x64 Hetzner, with the reason measured in run 49053717289:

| lane | why it stays on x64 |
| --- | --- |
| `full / recovery` | the native executor needs a system `/usr/bin/node`; installing it needs root |
| `full / web shell browser` a-d, `ui / storybook browser` | tests miss their 5 s and 20 s budgets on this host |
| `full / integration` | needs `bakery-fast`; earlier ARM64 runs failed onboarding |
| security, native, paper, load | x64-only by decision or by fixture |

## Layout

- `/srv/pool/b1/bakery-gha-runner/agx32-N`: runner install and `_work`
- `~/.config/systemd/user/bakery-gha-runner@.service`: user unit with
  `MemoryMax=11G` and `Nice=10` per instance, so two jobs cannot starve the box
  (the user slice has no CPU controller, so CPU is limited by niceness only)

## Add a runner

1. Download `actions-runner-linux-arm64-<version>.tar.gz` and unpack it into
   `/srv/pool/b1/bakery-gha-runner/agx32-N`.
2. Pipe a registration token into the config without printing it:
   `gh api -X POST repos/MarkTripoli/bakery/actions/runners/registration-token --jq .token | ssh AGX-32G 'cd /srv/pool/b1/bakery-gha-runner/agx32-N && ACTIONS_RUNNER_INPUT_TOKEN="$(cat)" ./config.sh --unattended --url https://github.com/MarkTripoli/bakery --name agx32-N --labels agx32,bakery-arm,bakery-heavy --work _work'`
3. `systemctl --user enable --now bakery-gha-runner@agx32-N`.

## Take a runner out of rotation or remove it

- Pause: `gh api -X DELETE repos/MarkTripoli/bakery/actions/runners/<id>/labels/bakery-heavy`,
  wait for `busy=false`, then `systemctl --user stop bakery-gha-runner@agx32-N`.
- Remove: stop and disable the unit, then pipe a token from
  `repos/MarkTripoli/bakery/actions/runners/remove-token` into
  `ACTIONS_RUNNER_INPUT_TOKEN="$(cat)" ./config.sh remove` and delete the directory.
