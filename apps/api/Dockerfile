# syntax=docker/dockerfile:1
#
# Build from the REPO ROOT, not this directory:
#   docker build -f apps/api/Dockerfile -t api .
#
# Every platform that builds from a Dockerfile lets you set its path while
# keeping the context at the root, which is what a workspace install needs.

FROM oven/bun:1.3.10-alpine AS build
WORKDIR /repo

# The whole context in one COPY. Listing each workspace manifest separately
# would cache the install layer better, but it has to be edited every time a
# package is added — upkeep a template should not impose on the projects that
# inherit it. `.dockerignore` is what keeps this cheap.
COPY . .

RUN bun install --frozen-lockfile

# `migrations/` is git-ignored in this template, so a clone that has not run
# `db:bootstrap` yet has no folder for the runtime stage to copy. Create it
# rather than fail the build here: the migrate entry point reports an empty
# folder at release time, which is where the remedy is actionable.
RUN mkdir -p packages/infra/db/migrations

RUN bun run --filter api build
RUN bun run --filter @repo/db build

FROM oven/bun:1.3.10-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# `bun build --target bun` bundles the workspace packages and dependencies into
# one file, so the runtime image needs no node_modules at all.
COPY --from=build /repo/apps/api/dist ./dist

# The release step, in the image that runs the app. `db:migrate` cannot run
# here — it needs drizzle-kit and the repo, neither of which this stage has —
# so `@repo/db` bundles a migrate entry the same way the app is bundled. It
# resolves `migrations/` one level up from itself, which is why the folder goes
# beside `dist/` and not inside it. Run it as a pre-deploy, release or one-shot
# task command:
#
#   bun run dist/migrate.js
COPY --from=build /repo/packages/infra/db/dist/migrate.js ./dist/migrate.js
COPY --from=build /repo/packages/infra/db/migrations ./migrations

# Never root. Most platforms do not enforce this, and the one that does will
# fail at deploy time rather than in review.
USER bun

EXPOSE 3001

# Uses the readiness endpoint, so an instance that cannot reach Postgres,
# Redis or the bucket reports unhealthy instead of serving errors.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:3001/ready'); if (!r.ok) process.exit(1)"]

CMD ["bun", "run", "dist/index.js"]
