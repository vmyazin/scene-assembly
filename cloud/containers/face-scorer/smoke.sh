#!/usr/bin/env bash
# Builds the scorer image, scores a synthetic clip and checks its chaining JPEG.
# Needs Docker running, ffmpeg, Node and network access for the two pinned models.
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
request='{"result":{"url":"http://face-scorer-files/result.mp4","kind":"video"},"cast":[{"characterId":"smoke","masterUrl":"http://face-scorer-files/master.png"}]}'
answer="$(curl -fsS http://localhost:18080/score -H 'content-type: application/json' -d "$request")"
echo "$answer"
case "$answer" in
  *'"ok":true'*'"status":"unavailable"'*'"reason":"no-face"'*) ;;
  *) echo "/score FAILED" >&2; exit 1 ;;
esac

# At 24 fps the 3.99 s sample is past the last timestamp. A faceless master
# allows the closing frame, so this also exercises the real JPEG fallback.
curl -fsS http://localhost:18080/frame -H 'content-type: application/json' -d "$request" > "$work/frame.json"
node -e '
  const assert = require("node:assert/strict");
  const reply = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  assert.equal(reply.ok, true);
  assert.equal(reply.pick, "last");
  assert.equal(reply.atSeconds, 3.99);
  assert.equal(reply.frame.mimeType, "image/jpeg");
  process.stdout.write(Buffer.from(reply.frame.base64, "base64"));
' < "$work/frame.json" > "$work/frame.jpg"
ffmpeg -v error -xerror -f mjpeg -i "$work/frame.jpg" -frames:v 1 -f null -
echo "smoke ok"
