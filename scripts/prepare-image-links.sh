#!/bin/bash
set -e

if [ -f "public/data/rolling-images.json" ]; then
    echo "rolling-images.json already exists, skipping..."
    exit 0
fi
cd scripts
pnpm install --frozen-lockfile --no-optional
pnpm run build
pnpm exec playwright install chromium
node dist/main.js "../public/data/rolling-images.json"
