# Bakery server image: API, dispatcher, pre-deploy and CLI tasks all run from
# this one image (infra/railway/server-entrypoint.sh picks the mode). Build from
# the repository root:
#   docker build -f apps/server/Dockerfile -t bakery-server .
# The build context needs a non-empty .bakery-release-sha (the deploy writes the
# commit SHA there before upload); the build fails without it.

# ---- shared tooling: Node 24 + the exec boundary's host tools --------------
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS tooling

USER root
COPY .devcontainer/install-pnpm.sh /tmp/install-pnpm.sh
RUN set -eu; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends --yes \
    bash \
    bubblewrap \
    ca-certificates \
    coreutils \
    ffmpeg \
    git=1:2.47.3-0+deb13u1 \
    libc-bin \
    libvips-tools \
    procps \
    tini \
    util-linux; \
  rm -rf /var/lib/apt/lists/*; \
  ln -s /usr/bin/tini /tini; \
  install -d -o 1000 -g 1000 -m 0700 /home/node/.bakery; \
  install -d -o 1000 -g 1000 -m 0755 /var/lib/bakery; \
  install -d -o 1000 -g 1000 -m 0700 /var/lib/bakery/skills; \
  sh /tmp/install-pnpm.sh /usr/local; \
  rm -f /tmp/install-pnpm.sh; \
  test -x /usr/local/bin/node && test -x /usr/bin/bwrap && test -x /usr/bin/ldd \
    && test -x /usr/bin/env && test -x /usr/bin/readlink && test -x /usr/bin/mktemp \
    && test -x /usr/bin/true && test -x /usr/bin/git && test -x /usr/bin/stat \
    && test -x /usr/bin/vips && test -x /usr/bin/ffmpeg && test -x /usr/bin/prlimit && test -x /usr/bin/bash && test -x /tini \
    && ! command -v deno

# ---- build: install dependencies ------------------------------------------
USER 1000:1000
WORKDIR /workspace

FROM tooling AS build
USER root
WORKDIR /workspace
COPY . /workspace
RUN test -s /workspace/.bakery-release-sha
RUN set -eu; \
  pnpm install --frozen-lockfile --ignore-scripts --store-dir /tmp/pnpm-store \
    --filter "@bakery/server..."; \
  rm -rf /tmp/pnpm-store /root/.cache /root/.local; \
  chmod -R go-w,a+rX /workspace

FROM tooling AS worker-build
USER root
WORKDIR /workspace
COPY . /workspace
RUN set -eu; \
  pnpm install --frozen-lockfile --ignore-scripts --store-dir /tmp/pnpm-store \
    --filter bakery --filter "@bakery/worker..."; \
  version="0.0.0-build.$(head -c 12 .bakery-release-sha)"; \
  node --experimental-transform-types --no-warnings \
    packages/worker-bootstrap/scripts/build-worker-release.ts \
    --release "$version" --out /workspace/.worker-build/bakery-worker; \
  printf '%s\n' "$version" > /workspace/.worker-build/bakery-worker.version; \
  test -s /workspace/.worker-build/bakery-worker; \
  chmod -R go-w,a+rX /workspace/.worker-build
USER 1000:1000

# ---- runtime ---------------------------------------------------------------
FROM tooling AS runtime
USER root
COPY --from=build /workspace /workspace
COPY --from=worker-build /workspace/.worker-build /workspace/.worker-build
USER 1000:1000
ENV HOME=/home/node
WORKDIR /workspace
ENTRYPOINT []
CMD ["bash", "/workspace/infra/railway/server-entrypoint.sh", "api"]
