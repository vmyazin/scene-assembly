#!/usr/bin/env bash
# Builds the scorer image and scores one synthetic result outside Cloudflare.
# Needs Docker running and network access for the two pinned model files.
# The "face" here is drawn by ffmpeg and is not a face, so the expected answer
# is "not scored" (no-face): this proves the image builds, the models load, the
# service reads links and ffmpeg decodes, without any person's photo.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
docker build --platform linux/amd64 -f "$here/Dockerfile" -t scene-assembly-face-scorer "$root"
work="$(mktemp -d)"
trap 'docker rm -f face-scorer-smoke face-scorer-files >/dev/null 2>&1 || true; docker network rm face-scorer-smoke >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
ffmpeg -v error -f lavfi -i "testsrc2=size=640x360:rate=24:duration=4" -pix_fmt yuv420p "$work/result.mp4"
ffmpeg -v error -f lavfi -i "testsrc2=size=512x512:duration=1" -frames:v 1 "$work/master.png"
docker network create face-scorer-smoke >/dev/null
docker run -d --rm --name face-scorer-files --network face-scorer-smoke -v "$work:/usr/share/nginx/html:ro" nginx:alpine >/dev/null
docker run -d --rm --name face-scorer-smoke --network face-scorer-smoke --platform linux/amd64 -p 18080:8080 \
  -e SCORER_ALLOWED_ORIGIN=http://face-scorer-files scene-assembly-face-scorer >/dev/null
for _ in $(seq 1 30); do curl -fsS http://localhost:18080/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://localhost:18080/health
echo
answer="$(curl -sS -X POST http://localhost:18080/score -H 'content-type: application/json' \
  -d '{"result":{"url":"http://face-scorer-files/result.mp4","kind":"video"},"cast":[{"characterId":"smoke","masterUrl":"http://face-scorer-files/master.png"}]}')"
echo "$answer"
case "$answer" in
  *'"ok":true'*'"status":"unavailable"'*'"reason":"no-face"'*) echo "smoke ok" ;;
  *) echo "smoke FAILED" >&2; exit 1 ;;
esac
