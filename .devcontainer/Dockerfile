FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

USER root
COPY install-pnpm.sh /tmp/install-pnpm.sh
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends --yes \
    bubblewrap \
    ca-certificates=20250419+deb13u1 \
    git=1:2.47.3-0+deb13u1 \
    procps \
    tini \
    util-linux \
  && ln -s /usr/bin/tini /tini \
  && install -d -o 1000 -g 1000 -m 0700 /home/node/.bakery \
  && install -d -o 1000 -g 1000 -m 0755 /var/lib/bakery \
  && install -d -o 1000 -g 1000 -m 0700 /var/lib/bakery/skills \
  && sh /tmp/install-pnpm.sh /usr/local \
  && rm -f /tmp/install-pnpm.sh \
  && rm -rf /var/lib/apt/lists/*

USER node
