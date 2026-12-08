import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { FACE_MODELS, ORT_VERSION, SCORER_ID, SFACE_MODEL, sha256Hex, verifyModelBytes, YUNET_MODEL } from '@/lib/characters/scorer/models';

const root = path.resolve(__dirname, '../../..');
const json = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

describe('face model files', () => {
  it('pins each file to a commit on the OpenCV repositories, never a branch', () => {
    expect(YUNET_MODEL.url).toMatch(/^https:\/\/huggingface\.co\/opencv\/face_detection_yunet\/resolve\/[0-9a-f]{40}\/face_detection_yunet_2023mar_int8\.onnx$/);
    expect(SFACE_MODEL.url).toMatch(/^https:\/\/huggingface\.co\/opencv\/face_recognition_sface\/resolve\/[0-9a-f]{40}\/face_recognition_sface_2021dec_int8\.onnx$/);
    for (const model of FACE_MODELS) {
      expect(model.url.endsWith(`/${model.file}`)).toBe(true);
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(model.bytes).toBeGreaterThan(50_000);
    }
  });

  it('uses the quantised weights, so the first use of a character stays a small download', () => {
    expect(FACE_MODELS.every((model) => model.file.endsWith('_int8.onnx'))).toBe(true);
    expect(FACE_MODELS.reduce((sum, model) => sum + model.bytes, 0)).toBeLessThan(11_000_000);
  });

  it('names the scorer after the embedding weights, with a version to bump', () => {
    expect(SCORER_ID).toMatch(/^sface-2021dec-int8@\d+$/);
  });

  it('refuses bytes that are not the pinned file, without downloading anything', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    await expect(verifyModelBytes(YUNET_MODEL, new Uint8Array(YUNET_MODEL.bytes))).rejects.toThrow(/pinned checksum/);
    await expect(verifyModelBytes(YUNET_MODEL, new Uint8Array(12))).rejects.toThrow(/pinned checksum/);
    const fake = { file: 'abc.onnx', url: 'https://example.invalid/abc.onnx', bytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
    await expect(verifyModelBytes(fake, new TextEncoder().encode('abc'))).resolves.toBeUndefined();
  });

  it('runs one ONNX Runtime version in the browser and in the scorer container', () => {
    expect(json('package.json').dependencies['onnxruntime-web']).toBe(ORT_VERSION);
    expect(json('cloud/containers/face-scorer/package.json').dependencies['onnxruntime-node']).toBe(ORT_VERSION);
  });

  it('keeps the weights out of the repository', () => {
    const ignored = readFileSync(path.join(root, '.gitignore'), 'utf8');
    expect(ignored).toMatch(/\*\.onnx/);
  });
});
