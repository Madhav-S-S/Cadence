#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js and npm are required. Install Node.js LTS and try again."
  exit 1
fi

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  echo "Created .env. Check your Google OAuth values before signing in."
fi

if [ ! -d node_modules/express ]; then
  npm install
fi

URL="http://localhost:3005"
if curl -fsS "$URL/healthz" >/dev/null 2>&1; then
  echo "Cadence is already running."
else
  (npm start > cadence-server.log 2>&1 & echo $! > .cadence.pid)
  for _ in $(seq 1 25); do
    if curl -fsS "$URL/healthz" >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi

if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 &
elif command -v open >/dev/null 2>&1; then open "$URL"
else echo "Open $URL in your browser."
fi
echo "Cadence is ready at $URL"
