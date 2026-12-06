FROM denoland/deno:2.9.8@sha256:a0d88a7fcbd44f062cba2748e19df67d30290ad12aa203c7c1e0b12462c483f0

ARG NODE_VERSION=24.23.0
ARG TARGETARCH

USER root
COPY install-pnpm.sh /tmp/install-pnpm.sh
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends --yes \
    ca-certificates=20250419 \
    curl=8.14.1-2+deb13u5 \
    git=1:2.47.3-0+deb13u1 \
    xz-utils=5.8.1-1+deb13u1 \
  && case "${TARGETARCH}" in \
    amd64) node_arch=x64; node_sha=2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369 ;; \
    arm64) node_arch=arm64; node_sha=2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b ;; \
    *) echo "Unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
  esac \
  && curl --fail --silent --show-error --location --retry 3 \
    "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" \
    --output /tmp/node.tar.xz \
  && echo "${node_sha}  /tmp/node.tar.xz" | sha256sum --check --status - \
  && tar --extract --file /tmp/node.tar.xz --strip-components=1 --directory /usr/local \
  && sh /tmp/install-pnpm.sh /usr/local \
  && rm -f /tmp/node.tar.xz /tmp/install-pnpm.sh \
  && rm -rf /var/lib/apt/lists/*

USER deno
