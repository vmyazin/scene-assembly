/**
 * The two model files and where they come from. Pinned to a repository
 * revision and a SHA-256, so a changed upstream file fails the integrity check
 * instead of silently changing every score.
 *
 * The weights are not committed (SFace is about 9.9 MB). The browser fetches
 * them the first time a character is involved and keeps them in the Cache API;
 * the scorer container downloads them once, at image build time.
 *
 * Revisions, sizes and hashes were read from the Hugging Face API on
 * 2026-12-08. Both directories are from OpenCV Zoo: YuNet is MIT, SFace is
 * Apache 2.0.
 */

export interface FaceModelFile {
  /** The name it is cached and, on the server, stored under. */
  file: string;
  /** Pinned upstream address: a commit, never a branch. */
  url: string;
  bytes: number;
  sha256: string;
}

const YUNET_REVISION = '3cc26e7f1014a5ee5d74a42acee58bafc9d0a310';
const SFACE_REVISION = '3d7082438a6e4551e840c9b2bb60b71e8da4b524';

/** YuNet face detection with five landmarks, quantised (int8). */
export const YUNET_MODEL: FaceModelFile = {
  file: 'face_detection_yunet_2023mar_int8.onnx',
  url: `https://huggingface.co/opencv/face_detection_yunet/resolve/${YUNET_REVISION}/face_detection_yunet_2023mar_int8.onnx`,
  bytes: 100_416,
  sha256: '321aa5a6afabf7ecc46a3d06bfab2b579dc96eb5c3be7edd365fa04502ad9294',
};

/** SFace identity embedding (128 values) from an aligned 112 x 112 crop, quantised (int8). */
export const SFACE_MODEL: FaceModelFile = {
  file: 'face_recognition_sface_2021dec_int8.onnx',
  url: `https://huggingface.co/opencv/face_recognition_sface/resolve/${SFACE_REVISION}/face_recognition_sface_2021dec_int8.onnx`,
  bytes: 9_896_933,
  sha256: '2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a',
};

export const FACE_MODELS: readonly FaceModelFile[] = [YUNET_MODEL, SFACE_MODEL];

/**
 * The scorer id stored with every score. The part before `@` names the
 * embedding weights; the number after it is bumped when pre- or post-processing
 * changes in a way that moves the numbers, so old and new scores stay
 * distinguishable.
 */
export const SCORER_ID = 'sface-2021dec-int8@1';

/** Pinned with the `onnxruntime-web` dependency and the container's `onnxruntime-node`: one runtime version on both sides. */
export const ORT_VERSION = '1.31.1';

/** Lower-case hex SHA-256 of the bytes. Web Crypto, so it runs in the browser, in Node and in a Worker. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/** Refuses bytes that are not the pinned file. */
export async function verifyModelBytes(model: FaceModelFile, bytes: Uint8Array): Promise<void> {
  if (bytes.byteLength !== model.bytes || (await sha256Hex(bytes)) !== model.sha256) {
    throw new Error(`${model.file} does not match its pinned checksum.`);
  }
}
