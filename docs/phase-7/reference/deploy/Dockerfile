# syntax=docker/dockerfile:1
# FiberCore image. Build context: repository root.
#   docker build -f docs/phase-7/reference/deploy/Dockerfile -t fibercore:dev .
# The runtime image holds only Node.js and the single-file build: no npm,
# no compiler, no node_modules. Same artefact as the cPanel/systemd tarball.

FROM node:22-alpine AS build
WORKDIR /src/docs/phase-7/reference
COPY docs/phase-7/reference/package.json docs/phase-7/reference/package-lock.json ./
# Behind a TLS-inspecting proxy, pass its CA without baking it into a layer:
#   docker build --secret id=extra_ca,src=/path/ca.pem --build-arg HTTPS_PROXY=... ...
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi \
 && npm ci --ignore-scripts --omit=optional --no-audit --no-fund \
 && npm install --no-save --ignore-scripts --no-audit --no-fund @esbuild/linux-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')@0.25.12
COPY docs/phase-3/ddl /src/docs/phase-3/ddl
COPY docs/phase-7/reference/src ./src
COPY docs/phase-7/reference/deploy ./deploy
COPY docs/phase-7/reference/build.mjs ./
ARG FC_VERSION=0.7.0-ref
RUN FC_VERSION=$FC_VERSION node build.mjs

FROM node:22-alpine AS runtime
ENV NODE_ENV=production PORT=3000 FC_DATA_DIR=/var/lib/fibercore
# The base image's npm/yarn are not needed at runtime: remove them to shrink the attack surface.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* \
 && mkdir -p /var/lib/fibercore && chown node:node /var/lib/fibercore
WORKDIR /app
COPY --from=build --chown=root:root /src/docs/phase-7/reference/dist/ ./
USER node
EXPOSE 3000
# SNMP trap/syslog listeners run only in FC_ROLE=collector (FC-P7-001 §8).
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 CMD ["node", "server.js", "health"]
STOPSIGNAL SIGTERM
CMD ["node", "server.js"]
