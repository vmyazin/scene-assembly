/**
 * The `FaceScorer` backed by ONNX Runtime: YuNet to find faces, SFace to embed
 * them. The runtime is handed in, so one implementation serves the browser
 * (`onnxruntime-web`) and the scorer container (`onnxruntime-node`) and the two
 * cannot drift apart. This file imports neither package.
 */
import { FACE_DETECT_MIN_SCORE, FACE_NMS_IOU } from '../thresholds';
import { alignedFaceTensor, SFACE_INPUT_SIZE } from './align';
import { cosineSimilarity, l2Normalize } from './embedding';
import { SCORER_ID } from './models';
import type { DetectedFace, FaceEmbedding, FaceScorer, PixelImage } from './types';
import { facesFromYunet, YUNET_INPUT_SIZE, yunetInput, yunetOutputNames, type YunetOutputs } from './yunet';

/** The slice of an ONNX Runtime session this scorer uses. */
export interface OrtSessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown } | undefined>>;
}

/** The slice of the `onnxruntime-web` / `onnxruntime-node` module this scorer uses. */
export interface OrtRuntime {
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => unknown;
  InferenceSession: { create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSessionLike> };
}

export interface OrtFaceScorerOptions {
  ort: OrtRuntime;
  /** The pinned model files' bytes (see `models.ts`). */
  yunet: Uint8Array;
  sface: Uint8Array;
  sessionOptions?: Record<string, unknown>;
}

function numbers(output: { data: unknown } | undefined, name: string): ArrayLike<number> {
  const data = output?.data as ArrayLike<number> | undefined;
  if (!data || typeof data.length !== 'number') throw new Error(`The face model returned no "${name}" output.`);
  return data;
}

export async function createOrtFaceScorer(options: OrtFaceScorerOptions): Promise<FaceScorer> {
  const { ort } = options;
  const detector = await ort.InferenceSession.create(options.yunet, options.sessionOptions);
  const embedder = await ort.InferenceSession.create(options.sface, options.sessionOptions);
  const expected = yunetOutputNames();
  const missing = expected.filter((name) => !detector.outputNames.includes(name));
  if (missing.length > 0 || detector.inputNames.length !== 1 || embedder.inputNames.length !== 1 || embedder.outputNames.length < 1) {
    throw new Error('The face model files are not the pinned YuNet and SFace models.');
  }

  // A session runs one inference at a time; callers may overlap, so runs are queued.
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    id: SCORER_ID,
    detect(image: PixelImage): Promise<DetectedFace[]> {
      return exclusive(async () => {
        if (!(image.width > 0 && image.height > 0) || image.data.length < image.width * image.height * 4) return [];
        const { tensor, scale } = yunetInput(image);
        const feeds = { [detector.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE]) };
        const result = await detector.run(feeds);
        const outputs: YunetOutputs = {};
        for (const name of expected) outputs[name] = numbers(result[name], name);
        return facesFromYunet(outputs, { scale, minScore: FACE_DETECT_MIN_SCORE, maxIou: FACE_NMS_IOU });
      });
    },
    embed(image: PixelImage, face: DetectedFace): Promise<FaceEmbedding> {
      return exclusive(async () => {
        const tensor = alignedFaceTensor(image, face);
        if (!tensor) throw new Error('This face could not be aligned.');
        const feeds = { [embedder.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, SFACE_INPUT_SIZE, SFACE_INPUT_SIZE]) };
        const name = embedder.outputNames[0];
        const embedding = l2Normalize(numbers((await embedder.run(feeds))[name], name));
        if (!embedding) throw new Error('The face model returned an empty embedding.');
        return embedding;
      });
    },
    compare: cosineSimilarity,
  };
}
