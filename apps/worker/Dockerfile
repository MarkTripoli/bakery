FROM denoland/deno:bin-2.9.8@sha256:b507583d3c68ba69f3ed2ce5969ae5b8b70f43421c781279c7aea06435263543 AS repository-check-deno

FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

USER root
COPY --from=repository-check-deno /deno /usr/bin/deno
RUN set -eu; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends --yes \
    bash \
    bubblewrap \
    ca-certificates \
    coreutils \
    git \
    iproute2 \
    procps \
    util-linux; \
  rm -rf /var/lib/apt/lists/*; \
  ln -s /usr/local/bin/node /usr/bin/node; \
  test -x /usr/bin/node && test -x /usr/bin/deno && test -x /usr/bin/bwrap && test -x /usr/bin/ldd && test -x /usr/bin/git && test -x /usr/bin/mktemp && test -x /usr/bin/ip && test -x /usr/bin/unshare && test -x /usr/local/bin/node
WORKDIR /workspace
