# Multi-arch (arm64 + amd64) official Playwright base image with Chromium pre-installed
FROM mcr.microsoft.com/playwright:v1.52.0-noble

RUN apt-get update && apt-get install -y --no-install-recommends unzip curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://bun.sh/install | bash

ENV PATH="/root/.bun/bin:${PATH}"
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

WORKDIR /app

COPY package.json tsconfig.json ./
RUN bun install

COPY src ./src

ENV PORT=3001
EXPOSE 3001

CMD ["bun", "run", "src/index.ts"]
