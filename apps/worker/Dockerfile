FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

USER root
RUN set -eu; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends --yes \
    bash \
    bubblewrap \
    ca-certificates \
    coreutils \
    git \
    procps \
    util-linux; \
  rm -rf /var/lib/apt/lists/*; \
  test -x /usr/bin/bwrap && test -x /usr/bin/ldd && test -x /usr/bin/git && test -x /usr/bin/mktemp && test -x /usr/local/bin/node
WORKDIR /workspace
