FROM node:24-trixie-slim
WORKDIR /opt/mygestia
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates clamav clamav-freshclam openssl tini util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && clamscan --help | grep -q 'fail-if-cvd-older-than'
COPY package.json package-lock.json ./
RUN npm ci --include=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force
COPY prisma.config.ts tsconfig.json ./
COPY prisma/schema.prisma prisma/schema.prisma
RUN ./node_modules/.bin/prisma generate
COPY src/lib/ src/lib/
COPY ops/transfers/ ops/transfers/
RUN node --import tsx ops/transfers/worker.ts --check-imports
ENTRYPOINT ["/usr/bin/tini","--","/bin/sh","ops/transfers/start.sh"]
