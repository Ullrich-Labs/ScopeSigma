# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

ARG NODE_VERSION=24.22.2
ARG QUALITY_DEPENDENCIES=quality-dependencies

FROM node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS base

ENV NEXT_TELEMETRY_DISABLED=1 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH

# The maintained PGDG repository supplies matching-major clients on both amd64
# and arm64. Every app/test stage needs these tools for fresh browser backups.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tar \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl --fail --silent --show-error \
        https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && echo '0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76  /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc' | sha256sum --strict --check \
    && echo 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main' \
        > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-19 \
    && rm -rf /var/lib/apt/lists/* \
    && pg_dump --version && pg_restore --version && tar --version

RUN curl --fail --silent --show-error --location https://registry.npmjs.org/pnpm/-/pnpm-11.28.9.tgz -o /tmp/pnpm.tgz \
    && echo 'e54b07e5634b7bf4352153e0c8c25bcef2930a29e3d1bdc42a9eaf2ffd4436df  /tmp/pnpm.tgz' | sha256sum --strict --check \
    && npm install --global --offline --no-audit --no-fund /tmp/pnpm.tgz \
    && rm /tmp/pnpm.tgz \
    && mkdir -p /pnpm/store \
    && chown -R node:node /pnpm

WORKDIR /app

RUN mkdir -p /app/.next /backups \
    && chown -R node:node /app /backups

FROM base AS dependencies

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./

USER node

RUN --mount=type=cache,id=scopesigma-pnpm,target=/pnpm/store,uid=1000,gid=1000 \
    pnpm install --frozen-lockfile

FROM dependencies AS source

COPY --chown=node:node . .
RUN pnpm recovery:build-worker

FROM source AS development

ENV NODE_ENV=development

CMD ["pnpm", "dev"]

FROM source AS migration

USER root

# Keep pnpm as the migration launcher; removed files remain in shared base layers.
RUN apt-get purge -y --auto-remove curl \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
        /root/.npm /home/node/.npm \
        /root/.cache/node/corepack /home/node/.cache/node/corepack \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg

USER node

ENV NODE_ENV=production

CMD ["pnpm", "db:migrate"]

# Matching PostgreSQL tools and the existing Node runtime; no host tools required.
FROM postgres:19.0-bookworm@sha256:f4859caf96de494e38efa69ed703b08a5bbd9605e152e604f2daec8841c87c41 AS operations

COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=base /usr/local/LICENSE /usr/local/LICENSE
COPY --from=base /usr/local/lib/node_modules/pnpm /usr/local/lib/node_modules/pnpm

RUN groupadd --gid 1000 node \
    && useradd --uid 1000 --gid node --create-home node \
    && ln -s /usr/local/lib/node_modules/pnpm/bin/pnpm.mjs /usr/local/bin/pnpm \
    && mkdir -p /backups \
    && chown node:node /backups \
    && node --version && pnpm --version && pg_dump --version && pg_restore --version

WORKDIR /app
COPY --from=source --chown=node:node /app /app
ENV NEXT_TELEMETRY_DISABLED=1
USER node
ENTRYPOINT []
CMD ["pnpm", "db:backup"]

FROM source AS build

ARG STANDALONE_BUILD_CONTEXT=full
ENV NODE_ENV=production

RUN pnpm build

# Jammy's browser binaries are compatible with Bookworm's glibc.
FROM mcr.microsoft.com/playwright:v1.64.1-jammy@sha256:a3966b653e8d48a30901889081b616307fca73e0d843a117fadf6609397dac38 AS browsers

FROM dependencies AS quality-dependencies

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

USER root

RUN --mount=from=browsers,source=/ms-playwright,target=/browser-source \
    mkdir /ms-playwright \
    && cp -a /browser-source/chromium* /browser-source/ffmpeg* /ms-playwright/ \
    && pnpm exec playwright install-deps chromium

# Execute the recovery runbooks' Bash/Python blocks during verification.
# procps supplies `ps`, which Stryker (`pnpm test:mutation`) needs to stop its workers.
# git runs the branch/worktree cleanup tests against real temporary repositories (#45).
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 procps git \
    && rm -rf /var/lib/apt/lists/*

FROM ${QUALITY_DEPENDENCIES} AS quality

COPY --chown=node:node . .
RUN pnpm recovery:build-worker

CMD ["pnpm", "verify"]

FROM base AS runtime-rootfs

# Preserve PostgreSQL clients and their dependencies, apt/dpkg, and backup tools.
RUN apt-get purge -y --auto-remove curl \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/lib/node_modules/pnpm /opt/yarn-* /pnpm \
        /root/.npm /home/node/.npm \
        /root/.cache/node/corepack /home/node/.cache/node/corepack \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/pnpm /usr/local/bin/pnpx \
        /usr/local/bin/pn /usr/local/bin/pnx

COPY --from=build /app/.next/standalone /app/
COPY --from=build /app/.next/static /app/.next/static
COPY --from=build /app/public /app/public
# Licence terms ship with the image (AGPL-3.0-or-later; see LICENSING.md).
COPY LICENSE LICENSING.md THIRD_PARTY_NOTICES.md /app/

# Normalize before flattening, including /app and .next inherited from base.
# Keep executable bits; runtime writes belong in /backups or /tmp, not app code.
RUN chown -R root:root /app \
    && chmod -R u=rwX,go=rX /app

# Flatten the stripped rootfs and app so no shipped layer retains the tools
# or duplicates the application just to change its ownership and permissions.
FROM scratch AS runtime

ARG NODE_VERSION

COPY --from=runtime-rootfs / /

ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_VERSION=${NODE_VERSION} \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    NODE_ENV=production \
    PORT=3000

WORKDIR /app

USER node

EXPOSE 3000

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--require", "./.server-hooks/node-response-headers.js", "server.js"]
