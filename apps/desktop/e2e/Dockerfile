# The image the desktop app's package and update checks run in (docs/runbooks/desktop-packaging.md):
# the Rust toolchain, the web view and GTK development files the app is built against, and what the
# checks need to run the app without a screen (a virtual display, a message bus and a secret store).
#
#   docker build -t bakery-spike77-linux apps/desktop/e2e
FROM debian:bookworm@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential curl ca-certificates pkg-config file git \
    libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev libssl-dev libsecret-1-dev \
    librsvg2-dev libayatana-appindicator3-dev \
    xvfb xauth dbus dbus-x11 gnome-keyring libsecret-tools \
    xdg-utils desktop-file-utils shared-mime-info \
    procps jq netcat-openbsd python3 python3-gi at-spi2-core \
  && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo PATH=/opt/rust/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ARG RUSTUP_VERSION=1.29.3
RUN set -eu; \
  case "$(uname -m)" in \
    x86_64) triple=x86_64-unknown-linux-gnu; sum=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55 ;; \
    aarch64) triple=aarch64-unknown-linux-gnu; sum=9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282 ;; \
    *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;; \
  esac; \
  curl --proto '=https' --tlsv1.2 -sSf -o /tmp/rustup-init \
    "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/${triple}/rustup-init"; \
  echo "${sum}  /tmp/rustup-init" | sha256sum --check --status; \
  chmod +x /tmp/rustup-init; \
  /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain stable; \
  rm -f /tmp/rustup-init; \
  rustup component add rustfmt clippy
WORKDIR /work
