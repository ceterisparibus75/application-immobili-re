#!/bin/sh
set -eu
umask 077
# Le volume appartient à root au premier démarrage. Aucun document n'y est déposé.
install -d -o clamav -g clamav -m 0700 /var/lib/clamav /tmp/mg-private
export TMPDIR=/tmp/mg-private
exec setpriv --reuid=clamav --regid=clamav --clear-groups --no-new-privs \
  node --import tsx ops/transfers/worker.ts
