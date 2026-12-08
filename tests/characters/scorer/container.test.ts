import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { FACE_MODELS, ORT_VERSION } from '@/lib/characters/scorer/models';
import { SCORER_PORT } from '@/lib/characters/scorer/protocol';

const root = path.resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const dockerfile = read('cloud/containers/face-scorer/Dockerfile');

describe('face scorer image', () => {
  it('downloads exactly the pinned model files, each with its checksum', () => {
    const adds = dockerfile.split('\n').filter((line) => line.startsWith('ADD '));
    expect(adds).toHaveLength(FACE_MODELS.length);
    for (const model of FACE_MODELS) {
      expect(adds).toContainEqual(`ADD --checksum=sha256:${model.sha256} ${model.url} /app/models/${model.file}`);
    }
  });

  it('commits no model file and installs the pinned runtime from a lockfile', () => {
    expect(dockerfile).toMatch(/npm ci --ignore-scripts/);
    const lock = JSON.parse(read('cloud/containers/face-scorer/package-lock.json'));
    expect(lock.packages['node_modules/onnxruntime-node'].version).toBe(ORT_VERSION);
    expect(JSON.parse(read('cloud/containers/face-scorer/package.json')).dependencies).toEqual({ 'onnxruntime-node': ORT_VERSION });
  });

  it('listens on the port the Durable Object calls and does not run as root', () => {
    expect(dockerfile).toContain(`EXPOSE ${SCORER_PORT}`);
    expect(dockerfile).toContain(`PORT=${SCORER_PORT}`);
    expect(dockerfile).toMatch(/^USER node$/m);
  });

  it('is its own image, not the YouTube importer', () => {
    expect(dockerfile).not.toMatch(/yt-dlp\b.*install|pip install/);
    expect(read('cloud/containers/youtube/Dockerfile')).not.toMatch(/onnx/i);
  });

  it('is built from the repository root with a context that carries only what it copies', () => {
    const wrangler = JSON.parse(read('cloud/wrangler.jsonc').replace(/^\s*\/\/.*$/gm, ''));
    const entry = wrangler.containers.find((container: { class_name: string }) => container.class_name === 'FaceScorerContainer');
    expect(entry).toMatchObject({ image: './containers/face-scorer/Dockerfile', image_build_context: '../' });
    const ignore = read('cloud/containers/face-scorer/Dockerfile.dockerignore').split('\n').filter((line) => line && !line.startsWith('#'));
    expect(ignore[0]).toBe('*');
    const copied = [...dockerfile.matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap((match) => match[1].split(' '));
    expect(copied.length).toBeGreaterThan(0);
    for (const source of copied) {
      expect(ignore.some((line) => line === `!${source}` || line === `!${source}/**`), `${source} must be allowed into the build context`).toBe(true);
    }
  });
});
