# Bakery web image: the static SPA plus a Caddy reverse proxy to the API.
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t bakery-web .
# Runtime variables: BAKERY_API_UPSTREAM (host:port of the API, required),
# PORT (default 8080), BAKERY_WEB_TRUSTED_PROXIES, BAKERY_WEB_CLIENT_IP_HEADER.
# Build variables: the Sentry ARG block before the Vite build; without them the
# bundle is uninstrumented.

# ---- build: Vite production bundle on Node ---------------------------------
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS build

USER root
COPY .devcontainer/install-pnpm.sh /tmp/install-pnpm.sh
RUN set -eu; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends --yes \
    ca-certificates \
    git=1:2.47.3-0+deb13u1; \
  rm -rf /var/lib/apt/lists/*; \
  sh /tmp/install-pnpm.sh /usr/local; \
  rm -f /tmp/install-pnpm.sh; \
  test -x /usr/bin/git && test -x /usr/bin/bash && test -x /usr/bin/prlimit && test -x /usr/bin/stat

WORKDIR /workspace
COPY . /workspace
RUN pnpm install --frozen-lockfile --ignore-scripts --store-dir /tmp/pnpm-store \
    --filter "@bakery/web..." \
  && rm -rf /tmp/pnpm-store
# Browser telemetry (#353). A Vite bundle bakes its DSN in at build time, and
# Railway hands a Dockerfile build its service variables only through ARG: an
# undeclared VITE_SENTRY_* is simply absent, so Sentry.init never runs and a
# browser failure on the deployed site is reported nowhere. Declared here rather
# than at the top of the stage so changing a value does not invalidate the
# install layer. Empty defaults keep an ordinary `docker build` uninstrumented;
# vite.config.ts decides from the values.
ARG VITE_SENTRY_ENABLED=""
ARG VITE_SENTRY_ENVIRONMENT=""
ARG VITE_SENTRY_DSN=""
ARG VITE_SENTRY_TRACES_SAMPLE_RATE=""
# Source-map upload. Reporting and upload are separate decisions: an
# instrumented build must declare SENTRY_UPLOAD_SOURCEMAPS true/1 or false/0,
# and the empty default below makes an instrumented build with no declaration
# fail at SENTRY_BUILD_UPLOAD_DECISION_REQUIRED rather than quietly ship
# minified frames. With it false the deployment reports browser failures
# without the organization auth token (#353, #523); the target and token below
# are then unused.
# `docker build --check` warns SecretsUsedInArgOrEnv here and its usual
# answer, RUN --mount=type=secret, is not available: Railway injects a service
# variable into a Dockerfile build as a build argument and nothing else. The
# token stays in this stage, which is discarded; the published image is the
# Caddy stage below and copies only dist, so no shipped layer holds it.
ARG SENTRY_UPLOAD_SOURCEMAPS=""
ARG SENTRY_ORG=""
ARG SENTRY_PROJECT=""
ARG SENTRY_AUTH_TOKEN=""
# VITE_SENTRY_RELEASE is deliberately not a build argument. The SDK and the
# uploaded maps must name the release the site actually serves, so it comes from
# the SHA the deploy stamped into .bakery-release-sha (deploy-qa.yml), never
# from a variable that can go stale against the bundle.
RUN set -eu; \
  if [ -n "$VITE_SENTRY_DSN" ] && [ -z "$VITE_SENTRY_ENVIRONMENT" ]; then \
    echo "VITE_SENTRY_DSN is set with no VITE_SENTRY_ENVIRONMENT: a production build defaults to the production telemetry environment, so QA events would be labelled production" >&2; \
    exit 1; \
  fi; \
  if [ -s /workspace/.bakery-release-sha ]; then \
    export VITE_SENTRY_RELEASE="bakery@$(tr -d '[:space:]' < /workspace/.bakery-release-sha)"; \
  elif [ -n "$VITE_SENTRY_DSN" ]; then \
    echo "VITE_SENTRY_DSN is set but .bakery-release-sha is missing or empty: an instrumented bundle must name the deployed SHA" >&2; \
    exit 1; \
  fi; \
  BAKERY_ENV=production pnpm --filter @bakery/web exec vite build; \
  test -s apps/web/dist/index.html; \
  test -z "$(find apps/web/dist -name '*.map' -print -quit)"

# ---- runtime: Caddy ---------------------------------------------------------
FROM caddy:2.11.8-alpine@sha256:f6228111e5fafa1a5238258d0858e103f10599b8d1659a146e7726681a002bb9 AS runtime
# Caddy writes nothing durable (admin off, no autosave, no ACME), but it still
# wants writable XDG directories; point them at /tmp for the unprivileged user.
ENV XDG_DATA_HOME=/tmp/caddy-data \
    XDG_CONFIG_HOME=/tmp/caddy-config
COPY --from=build /workspace/apps/web/dist /srv/bakery
COPY infra/railway/Caddyfile /etc/caddy/Caddyfile
RUN mkdir -p /tmp/caddy-data /tmp/caddy-config \
  && chown -R 10001:10001 /tmp/caddy-data /tmp/caddy-config \
  && chmod -R a+rX /srv/bakery /etc/caddy
USER 10001:10001
EXPOSE 8080
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
