FROM node:24-trixie-slim
WORKDIR /opt/mygestia
ADD --checksum=sha256:fff17fb1f8917d1ea1308c9736dabe376077458aba000a5dadcce7193a8c538c https://github.com/Cisco-Talos/clamav/releases/download/clamav-1.5.5/clamav-1.5.5.linux.x86_64.deb /tmp/clamav.deb
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates openssl tini util-linux /tmp/clamav.deb \
    && rm -rf /var/lib/apt/lists/* /tmp/clamav.deb \
    && (id clamav >/dev/null 2>&1 || useradd --system --user-group --no-create-home clamav) \
    && mkdir -p /var/lib/clamav /usr/local/etc \
    && (rmdir /usr/local/share/clamav 2>/dev/null || test ! -e /usr/local/share/clamav) \
    && ln -s /var/lib/clamav /usr/local/share/clamav \
    && printf 'DatabaseDirectory /var/lib/clamav\nDatabaseMirror database.clamav.net\n' > /usr/local/etc/freshclam.conf \
    && clamscan --version | grep 'ClamAV 1.5.5' \
    && freshclam --version \
    && clamscan --help | grep -q 'fail-if-cvd-older-than'
COPY package.json package-lock.json ./
RUN npm ci --include=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force
COPY prisma.config.ts tsconfig.json ./
COPY prisma/schema.prisma prisma/schema.prisma
RUN ./node_modules/.bin/prisma generate
COPY src/lib/ src/lib/
COPY ops/transfers/ ops/transfers/
# Le contexte local peut avoir été créé avec umask 077.
RUN chgrp -R clamav package.json tsconfig.json src ops \
    && chmod -R g+rX package.json tsconfig.json src ops \
    && setpriv --reuid=clamav --regid=clamav --clear-groups --no-new-privs \
       node --import tsx ops/transfers/worker.ts --check-imports
ENTRYPOINT ["/usr/bin/tini","--","/bin/sh","ops/transfers/start.sh"]
