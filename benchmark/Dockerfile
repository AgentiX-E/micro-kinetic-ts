# RCABench leaderboard submission image for the Micro-Kinetic deterministic engine.
#
# The leaderboard controller (`OperationsPAI/rcabench-leaderboard`) builds this
# file from the repository root at a pinned 40-hex commit, mounts one datapack's
# `converted/` directory at `/input` (read-only) and runs
# `containers/run_algorithm.py` with `--network none`, `--workdir /app`,
# `--entrypoint .venv/bin/python` and `PYTHONPATH=/app`.
#
# Two stages, because the runtime container needs neither pnpm nor the TS
# sources: the build stage bundles `benchmarks/src/run-fse26.ts` into one
# self-contained ESM file, and the runtime stage carries only Node, a venv with
# the two pinned Python requirements, the converters, the adapter and that
# bundle.

# ── Build stage: bundle the engine ────────────────────────────────────────
FROM node:22-bookworm-slim AS bundle
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
# `--ignore-scripts` skips the repository's husky prepare hook (there is no
# `.git` in the build context); no dependency in the bundle's closure needs an
# install script to resolve. The optional onnxruntime-node is installed with
# the lockfile's closure and then removed in the same layer — the offline Node
# engine never loads it, and it is ~500 MB — as is the pnpm store, whose files
# node_modules already hard-links.
RUN pnpm install --frozen-lockfile --ignore-scripts \
    && rm -rf node_modules/.pnpm/onnxruntime-node@* node_modules/onnxruntime-node "$(pnpm store path)"
COPY tsconfig.json tsconfig.base.json ./
COPY src ./src
COPY benchmarks/src ./benchmarks/src
COPY scripts/build-leaderboard-bundle.mjs ./scripts/
RUN node scripts/build-leaderboard-bundle.mjs

# ── Runtime stage: the contestant ─────────────────────────────────────────
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
# `node:22-bookworm-slim` carries no CA bundle; copy one so apt can reach
# Debian over HTTPS (and only HTTPS) before `ca-certificates` exists.
COPY --from=python:3.11-slim-bookworm /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/requirements-fse26.txt scripts/requirements-leaderboard.txt /app/scripts/
RUN python3 -m venv /app/.venv \
    && /app/.venv/bin/pip install --no-cache-dir --disable-pip-version-check \
        -r /app/scripts/requirements-fse26.txt \
        -r /app/scripts/requirements-leaderboard.txt
COPY --from=bundle /app/dist-leaderboard/run-fse26.mjs /app/dist-leaderboard/run-fse26.mjs
COPY scripts/fse26_convert.py scripts/ops_lite_convert.py scripts/leaderboard_adapter.py /app/scripts/
ENV PYTHONPATH=/app
