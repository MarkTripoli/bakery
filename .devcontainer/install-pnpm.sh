#!/bin/sh
set -eu

prefix=$1
version=12.23.0
case "$(uname -m)" in
  x86_64)
    arch=x64
    sha512=beefcdd67509c4b034208ba66f12ffad1ea578603efbe4906345cbfb928f2753b6932bf32682d060bd626cb18eed346ab19f74c1c95ba047612085afaf742c8a
    ;;
  aarch64)
    arch=arm64
    sha512=44b6f2f13d0221601b963adb9a3697e92dcf6213079cb6d4a7e20370e999218d7ffb0cbc849a10a6330f66557854920697c9592945edc4970b2765d9d73d9257
    ;;
  *) echo "Unsupported pnpm architecture: $(uname -m)" >&2; exit 1 ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
archive="$scratch/pnpm.tgz"
url="https://registry.npmjs.org/@pnpm/exe.linux-${arch}/-/exe.linux-${arch}-${version}.tgz"
for attempt in 1 2 3; do
  if node --input-type=module --eval '
    import { createWriteStream } from "node:fs";
    import { Readable } from "node:stream";
    import { pipeline } from "node:stream/promises";
    const [url, path] = process.argv.slice(1);
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`Download failed: ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(path));
  ' "$url" "$archive"; then
    break
  fi
  if [ "$attempt" = 3 ]; then exit 1; fi
  sleep 2
done
printf '%s  %s\n' "$sha512" "$archive" | sha512sum --check --status -
tar -xzf "$archive" -C "$scratch" package/pnpm package/LICENSE package/THIRD-PARTY-NOTICES.md
install -d "$prefix/bin" "$prefix/share/doc/pnpm"
install -m 0755 "$scratch/package/pnpm" "$prefix/bin/pnpm"
install -m 0644 "$scratch/package/LICENSE" "$scratch/package/THIRD-PARTY-NOTICES.md" "$prefix/share/doc/pnpm"
