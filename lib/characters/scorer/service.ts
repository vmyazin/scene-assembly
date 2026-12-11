/**
 * The scorer container's request handling, apart from its Node shell
 * (`cloud/containers/face-scorer/server.ts`) so it is tested here without
 * Docker, ffmpeg or a model. The shell supplies how bytes are fetched and
 * decoded; this file decides what is compared with what and what is answered.
 *
 * Same scoring as the browser: `scoreFrames` against each character's master
 * image, the same sample times, the same frame size. The answer is numbers.
 * Nothing is kept after a request, and no embedding leaves this function.
 */
import type { ResultMatch } from '../types';
import { chainMasters, pickChainFrame, type ChainFrameCheck } from '../chain';
import {
  CHAIN_FRAME_MAX_BYTES,
  parseScoreServiceRequest,
  type ChainFrameServiceMatch,
  type ChainFrameServiceResponse,
  type ScoreServiceFailureCode,
  type ScoreServiceMatch,
  type ScoreServiceRequest,
  type ScoreServiceResponse,
} from './protocol';
import { scoreSampleTimes } from './schedule';
import { embedMaster, scoreFrames, type CastMaster } from './score';
import type { FaceScorer, PixelImage, ScoredFrame } from './types';

/** A master image is a character view: at most 20 MB in account storage. */
export const SERVICE_MAX_MASTER_BYTES = 20_000_000;
/** The same ceiling the browser applies before it reads a clip for scoring. */
export const SERVICE_MAX_RESULT_BYTES = 512 * 1024 * 1024;

/** Thrown by a host function to say which refusal this is. The message never carries a link. */
export class ScoreServiceError extends Error {
  constructor(readonly code: ScoreServiceFailureCode, message: string) {
    super(message);
  }
}

/**
 * What the host provides. `M` is however it holds downloaded bytes (a temp
 * file path in the container).
 */
export interface ScoreServiceHost<M> {
  scorer(): Promise<FaceScorer>;
  /** Downloads a link. Throws `ScoreServiceError('too_large')` past `maxBytes`, `'fetch_failed'` when it cannot be read. */
  fetchMedia(url: string, maxBytes: number): Promise<M>;
  /** Throws `ScoreServiceError('decode_failed')` for bytes that are not an image. */
  decodeImage(media: M): Promise<PixelImage>;
  /** The clip's frames at the shared sample times, decoded one at a time. */
  videoFrames(media: M): AsyncIterable<ScoredFrame>;
  /**
   * One frame as a JPEG for a chained shot: the frame shown at `atSeconds`
   * (the closing frame when a seek that close to the end finds nothing), or
   * the image itself for a still. Long edge at most CHAIN_FRAME_MAX_EDGE.
   * Only `/frame` uses it.
   */
  encodeFrame?(media: M, atSeconds: number | undefined): Promise<Uint8Array>;
  /** Called for everything `fetchMedia` returned, whatever happened, so nothing outlives the request. */
  release(media: M): Promise<void>;
  /** The one origin links may point at. */
  allowedOrigin?: string;
  now?: () => number;
}

export interface ScoreServiceReply {
  status: number;
  body: ScoreServiceResponse;
}

const STATUS: Record<ScoreServiceFailureCode, number> = { invalid: 400, fetch_failed: 502, too_large: 413, decode_failed: 422, failed: 500 };

const DETAIL: Record<ScoreServiceFailureCode, string> = {
  invalid: 'Malformed score request.',
  fetch_failed: 'A file could not be read.',
  too_large: 'A file is too large to score.',
  decode_failed: 'A file could not be decoded.',
  failed: 'Scoring failed.',
};

function refusal(code: ScoreServiceFailureCode): ScoreServiceReply {
  // A fixed sentence per code, never the error's own text: that can quote a signed link.
  return { status: STATUS[code], body: { ok: false, code, detail: DETAIL[code] } };
}

function wire(match: ResultMatch): ScoreServiceMatch {
  if (match.status !== 'scored') return { characterId: match.characterId, status: 'unavailable', reason: match.status === 'unavailable' ? match.reason ?? 'scorer-failed' : 'scorer-failed' };
  return {
    characterId: match.characterId,
    status: 'scored',
    cosine: match.cosine,
    min: match.min,
    ...(match.minAtSeconds !== undefined ? { minAtSeconds: match.minAtSeconds } : {}),
    framesWithFace: match.framesWithFace,
    framesSampled: match.framesSampled,
  };
}

async function score<M>(request: ScoreServiceRequest, host: ScoreServiceHost<M>, held: M[]): Promise<ScoreServiceReply> {
  const scorer = await host.scorer();
  const cast: CastMaster[] = [];
  for (const member of request.cast) {
    const master = await host.fetchMedia(member.masterUrl, SERVICE_MAX_MASTER_BYTES);
    held.push(master);
    cast.push({ characterId: member.characterId, embedding: await embedMaster(scorer, await host.decodeImage(master)) });
  }
  let result: M;
  try {
    result = await host.fetchMedia(request.result.url, SERVICE_MAX_RESULT_BYTES);
  } catch (error) {
    // A clip too large to score is an answer, not a failure: every character reads "not scored".
    if (error instanceof ScoreServiceError && error.code === 'too_large') {
      return { status: 200, body: { ok: true, scorer: scorer.id, matches: request.cast.map((member) => ({ characterId: member.characterId, status: 'unavailable', reason: 'too-large' })) } };
    }
    throw error;
  }
  held.push(result);
  const frames: AsyncIterable<ScoredFrame> | ScoredFrame[] = request.result.kind === 'video' ? host.videoFrames(result) : [{ image: await host.decodeImage(result) }];
  const matches = await scoreFrames({ scorer, frames, cast, scoredBy: 'server', now: host.now });
  return { status: 200, body: { ok: true, scorer: scorer.id, matches: matches.map(wire) } };
}

/** One `POST /score`. Always answers; never throws. */
export async function handleScoreRequest<M>(body: unknown, host: ScoreServiceHost<M>): Promise<ScoreServiceReply> {
  const request = parseScoreServiceRequest(body, host.allowedOrigin);
  if (!request) return refusal('invalid');
  const held: M[] = [];
  try {
    return await score(request, host, held);
  } catch (error) {
    return refusal(error instanceof ScoreServiceError ? error.code : 'failed');
  } finally {
    await Promise.all(held.map((media) => host.release(media).catch(() => undefined)));
  }
}

function chainWire(check: ChainFrameCheck): ChainFrameServiceMatch[] {
  return check.matches.map(({ characterId, cosine, status }) => ({ characterId, cosine, status }));
}

/** Base64 without Buffer, so this file stays host-independent. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

async function chainFrame<M>(request: ScoreServiceRequest, host: ScoreServiceHost<M>, held: M[]): Promise<ChainFrameServiceReply> {
  if (!host.encodeFrame) return { status: 500, body: { ok: false, code: 'failed', detail: DETAIL.failed } };
  const scorer = await host.scorer();
  const members: { characterId: string; name: string; master: PixelImage }[] = [];
  for (const member of request.cast) {
    const master = await host.fetchMedia(member.masterUrl, SERVICE_MAX_MASTER_BYTES);
    held.push(master);
    members.push({ characterId: member.characterId, name: member.characterId, master: await host.decodeImage(master) });
  }
  const masters = await chainMasters(scorer, members);
  const result = await host.fetchMedia(request.result.url, SERVICE_MAX_RESULT_BYTES);
  held.push(result);
  // In time order with the closing frame last, as pickChainFrame expects.
  const frames: { image: PixelImage; atSeconds?: number }[] = [];
  if (request.result.kind === 'video') for await (const frame of host.videoFrames(result)) frames.push(frame);
  else frames.push({ image: await host.decodeImage(result) });
  if (frames.length === 0) throw new ScoreServiceError('decode_failed', 'no frame');
  const pick = await pickChainFrame(scorer, masters, frames);
  if (pick.kind === 'none') return { status: 200, body: { ok: true, scorer: scorer.id, pick: 'none', matches: chainWire(pick.last), ...(pick.last.atSeconds !== undefined ? { atSeconds: pick.last.atSeconds } : {}) } };
  // The very frame that was checked, at its sample time, at the larger chain size.
  const atSeconds = frames[pick.index].atSeconds;
  const jpeg = await host.encodeFrame(result, atSeconds);
  if (jpeg.byteLength === 0 || jpeg.byteLength > CHAIN_FRAME_MAX_BYTES) throw new ScoreServiceError('decode_failed', 'frame not encoded');
  return {
    status: 200,
    body: {
      ok: true, scorer: scorer.id, pick: pick.kind,
      ...(atSeconds !== undefined ? { atSeconds } : {}),
      matches: chainWire(pick.check),
      ...(pick.kind === 'earlier' ? { last: chainWire(pick.last) } : {}),
      frame: { mimeType: 'image/jpeg', base64: toBase64(jpeg) },
    },
  };
}

/**
 * One `POST /frame`: the frame a chained shot continues from, checked against
 * every master first (`pickChainFrame`). Always answers; never throws.
 */
export interface ChainFrameServiceReply {
  status: number;
  body: ChainFrameServiceResponse;
}

export async function handleChainFrameRequest<M>(body: unknown, host: ScoreServiceHost<M>): Promise<ChainFrameServiceReply> {
  const refusal = (code: ScoreServiceFailureCode): ChainFrameServiceReply => ({ status: STATUS[code], body: { ok: false, code, detail: DETAIL[code] } });
  const request = parseScoreServiceRequest(body, host.allowedOrigin);
  if (!request) return refusal('invalid');
  const held: M[] = [];
  try {
    return await chainFrame(request, host, held);
  } catch (error) {
    return refusal(error instanceof ScoreServiceError ? error.code : 'failed');
  } finally {
    await Promise.all(held.map((media) => host.release(media).catch(() => undefined)));
  }
}

/**
 * The last sample can fall after the final frame's timestamp. ffmpeg can
 * either fail the JPEG seek or emit no bytes. Only that sample may use the
 * tail, since an earlier frame may have been chosen because the last drifted.
 */
export async function encodeChainJpeg(
  atSeconds: number | undefined,
  durationSeconds: number,
  seek: () => Promise<Uint8Array>,
  encodeTail: () => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const closing = atSeconds !== undefined && atSeconds > 0 && atSeconds === scoreSampleTimes(durationSeconds).at(-1);
  try {
    const jpeg = await seek();
    if (jpeg.byteLength > 0) return jpeg;
  } catch (error) {
    if (!closing || !(error instanceof ScoreServiceError) || error.code !== 'decode_failed') throw error;
  }
  if (!closing) throw new ScoreServiceError('decode_failed', 'no frame');
  return encodeTail();
}

/** ffmpeg arguments that write the frame at `atSeconds` (the first frame without it) as one JPEG of the given size to standard output. */
export function jpegFrameArgs(path: string, size: { width: number; height: number }, atSeconds?: number): string[] {
  return [
    '-v', 'error', '-nostdin', '-noautorotate',
    ...(atSeconds !== undefined ? ['-ss', atSeconds.toFixed(3)] : []),
    '-i', path,
    '-frames:v', '1',
    '-vf', `scale=${size.width}:${size.height}:flags=area`,
    '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1',
  ];
}

/** ffmpeg arguments that read one raw RGBA frame of this size from standard input and write it as a JPEG: the closing-frame fallback. */
export function jpegFromRawArgs(size: { width: number; height: number }): string[] {
  return [
    '-v', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${size.width}x${size.height}`, '-i', 'pipe:0',
    '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1',
  ];
}

/** A frame's size once its long edge is at most `maxEdge`. Even numbers are not needed for raw frames. */
export function scaledFrameSize(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * ffmpeg arguments that write exactly one raw RGBA frame of the given size to
 * standard output. `atSeconds` seeks before decoding, which is fast and lands
 * on the frame shown at that instant; without it the first frame is read (a
 * still image). Rotation metadata is ignored so the stated size is the size
 * that arrives.
 */
export function rawFrameArgs(path: string, size: { width: number; height: number }, atSeconds?: number): string[] {
  return [
    '-v', 'error', '-nostdin', '-noautorotate',
    ...(atSeconds !== undefined ? ['-ss', atSeconds.toFixed(3)] : []),
    '-i', path,
    '-frames:v', '1',
    '-vf', `scale=${size.width}:${size.height}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
  ];
}

/**
 * The fallback for a sample so close to the end that the seek finds no frame:
 * decode the last moments and keep the final frame of what comes out.
 */
export function tailFrameArgs(path: string, size: { width: number; height: number }, tailSeconds = 0.25): string[] {
  return [
    '-v', 'error', '-nostdin', '-noautorotate',
    '-sseof', `-${tailSeconds}`,
    '-i', path,
    '-vf', `scale=${size.width}:${size.height}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
  ];
}

/** ffprobe arguments for the first video stream's size and the container's duration, as JSON. */
export function probeArgs(path: string): string[] {
  return ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', path];
}

/** Reads `probeArgs` output. Null when there is no video stream with a usable size. */
export function parseProbe(output: string): { width: number; height: number; durationSeconds: number } | null {
  let parsed: { streams?: { width?: unknown; height?: unknown }[]; format?: { duration?: unknown } };
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  const stream = parsed.streams?.[0];
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width > 16_384 || height > 16_384) return null;
  const duration = Number(parsed.format?.duration);
  return { width, height, durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : 0 };
}
