#!/bin/sh
# Entrada do container da API/worker.
# Só quem atende HTTP aplica as migrations, para dois containers não disputarem o mesmo lock.
set -e
cd /app/apps/api
node dist/server.js --check-env
if [ "${APP_ROLE:-all}" != "worker" ]; then
  node /app/node_modules/prisma/build/index.js migrate deploy --schema prisma/schema.prisma
fi
exec node dist/server.js
