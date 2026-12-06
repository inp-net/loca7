#!/bin/sh
cd /app
npx prisma migrate deploy
exec node build/index.js