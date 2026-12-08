# syntax=docker/dockerfile:1
# The face scorer, run by Cloudflare Containers (linux/amd64): a Node HTTP service
# with ONNX Runtime and ffmpeg that compares a saved result to each character's
# master image and answers with numbers. The Durable Object in
# cloud/src/scoring/container.ts starts it and forwards POST /score.
#
# Build context is the REPOSITORY ROOT (wrangler.jsonc sets image_build_context),
# because the service bundles lib/characters/scorer, the same pre- and
# post-processing the browser runs. Dockerfile.dockerignore beside this file keeps
# everything else out of the context.
#
# Separate from the YouTube importer image on purpose: that one is rebuilt whenever
# yt-dlp breaks, and scoring must not ride that cycle.
ARG FFMPEG_TAG=9.0.2
ARG NODE_TAG=24-bookworm-slim
FROM mwader/static-ffmpeg:${FFMPEG_TAG} AS ffmpeg

FROM node:${NODE_TAG} AS build
WORKDIR /src/cloud/containers/face-scorer
COPY cloud/containers/face-scorer/package.json cloud/containers/face-scorer/package-lock.json ./
# Scripts off: onnxruntime-node's install script only fetches GPU providers, and
# the CPU binaries this image uses ship inside the package.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY lib/characters /src/lib/characters
COPY cloud/containers/face-scorer/server.ts cloud/containers/face-scorer/modules.d.ts ./
RUN npm run bundle
RUN npm prune --omit=dev --ignore-scripts

FROM node:${NODE_TAG}
ENV NODE_ENV=production PORT=8080 SCORER_MODEL_DIR=/app/models
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/
# The model files are not in the repository. Each is fetched once here from the
# pinned revision and refused unless it matches its SHA-256. These two lines must
# name the same files as lib/characters/scorer/models.ts; tests/characters/scorer/
# container.test.ts fails if they drift.
ADD --checksum=sha256:321aa5a6afabf7ecc46a3d06bfab2b579dc96eb5c3be7edd365fa04502ad9294 https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar_int8.onnx /app/models/face_detection_yunet_2023mar_int8.onnx
ADD --checksum=sha256:2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec_int8.onnx /app/models/face_recognition_sface_2021dec_int8.onnx
RUN chmod 0444 /app/models/*.onnx
WORKDIR /app
COPY --from=build /src/cloud/containers/face-scorer/node_modules ./node_modules
COPY --from=build /src/cloud/containers/face-scorer/dist/server.mjs ./server.mjs
# Results and masters are written to /tmp for the length of one request and removed.
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
