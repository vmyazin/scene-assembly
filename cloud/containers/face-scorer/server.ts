/**
 * The face scorer service: a small HTTP server run by Cloudflare Containers.
 * The Durable Object in cloud/src/scoring/container.ts starts it, waits for
 * GET /health and forwards POST /score, and POST /frame for a chained shot.
 *
 * This file is only the Node shell: HTTP, downloads to a temp directory, and
 * ffmpeg for decoding. What is compared with what lives in
 * lib/characters/scorer/ and is the same code the browser runs, so a server
 * score and a browser score mean the same thing. Nothing is kept between
 * requests and nothing is logged about a request but its outcome code.
 */
import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { SFACE_MODEL, verifyModelBytes, YUNET_MODEL } from '../../../lib/characters/scorer/models';
import { createOrtFaceScorer, type OrtRuntime } from '../../../lib/characters/scorer/ort';
import { CHAIN_FRAME_MAX_BYTES, CHAIN_FRAME_MAX_EDGE, SCORER_FRAME_PATH, SCORER_HEALTH_PATH, SCORER_PORT, SCORER_SCORE_PATH } from '../../../lib/characters/scorer/protocol';
import { SCORE_FRAME_MAX_EDGE, scoreSampleTimes } from '../../../lib/characters/scorer/schedule';
import {
  encodeChainJpeg,
  handleChainFrameRequest,
  handleScoreRequest,
  jpegFromRawArgs,
  jpegFrameArgs,
  parseProbe,
  probeArgs,
  rawFrameArgs,
  scaledFrameSize,
  ScoreServiceError,
  tailFrameArgs,
  type ScoreServiceHost,
} from '../../../lib/characters/scorer/service';
import type { FaceScorer, PixelImage, ScoredFrame } from '../../../lib/characters/scorer/types';

const MODEL_DIR = process.env.SCORER_MODEL_DIR ?? '/app/models';
const ALLOWED_ORIGIN = process.env.SCORER_ALLOWED_ORIGIN || undefined;
const PORT = Number(process.env.PORT ?? SCORER_PORT);
const FETCH_TIMEOUT_MS = 60_000;
const FFMPEG_TIMEOUT_MS = 30_000;
/** A score request is two or three links: anything larger is not one. */
const MAX_BODY_BYTES = 32_768;

/** A downloaded file. Each lives in its own directory, removed when the request ends. */
interface Media { dir: string; path: string }

function run(command: 'ffmpeg' | 'ffprobe', args: string[], maxBuffer: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'buffer', maxBuffer, timeout: FFMPEG_TIMEOUT_MS }, (error, stdout) => {
      // The tool's own message can quote the temp path; the caller only needs to know it failed.
      if (error) reject(new ScoreServiceError('decode_failed', `${command} failed`));
      else resolve(stdout);
    });
  });
}

async function fetchMedia(url: string, maxBytes: number): Promise<Media> {
  const dir = await mkdtemp(join(tmpdir(), 'score-'));
  const path = join(dir, 'media');
  try {
    let response: Response;
    try {
      // No redirects: the Worker's media links answer directly, and a redirect could lead anywhere.
      response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch {
      throw new ScoreServiceError('fetch_failed', 'fetch failed');
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new ScoreServiceError('fetch_failed', `fetch answered ${response.status}`);
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new ScoreServiceError('too_large', 'too large');
    }
    let received = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.byteLength;
        done(received > maxBytes ? new ScoreServiceError('too_large', 'too large') : null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), bounded, createWriteStream(path));
    } catch (error) {
      throw error instanceof ScoreServiceError ? error : new ScoreServiceError('fetch_failed', 'download interrupted');
    }
    if (received === 0) throw new ScoreServiceError('fetch_failed', 'empty file');
    return { dir, path };
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function probe(media: Media) {
  const info = parseProbe((await run('ffprobe', probeArgs(media.path), 1 << 20)).toString('utf8'));
  if (!info) throw new ScoreServiceError('decode_failed', 'no video stream');
  return info;
}

function pixels(buffer: Buffer, size: { width: number; height: number }): PixelImage | null {
  const bytes = size.width * size.height * 4;
  if (buffer.byteLength < bytes) return null;
  // The last whole frame: one frame for a seek, the final one for a tail read.
  const start = Math.floor(buffer.byteLength / bytes) * bytes - bytes;
  return { ...size, data: new Uint8Array(buffer.buffer, buffer.byteOffset + start, bytes) };
}

async function decodeImage(media: Media): Promise<PixelImage> {
  const info = await probe(media);
  const size = scaledFrameSize(info.width, info.height, SCORE_FRAME_MAX_EDGE);
  const image = pixels(await run('ffmpeg', rawFrameArgs(media.path, size), size.width * size.height * 4 + 4096), size);
  if (!image) throw new ScoreServiceError('decode_failed', 'no frame');
  return image;
}

async function* videoFrames(media: Media): AsyncGenerator<ScoredFrame> {
  const info = await probe(media);
  const size = scaledFrameSize(info.width, info.height, SCORE_FRAME_MAX_EDGE);
  const frameBytes = size.width * size.height * 4;
  for (const atSeconds of scoreSampleTimes(info.durationSeconds)) {
    let image = pixels(await run('ffmpeg', rawFrameArgs(media.path, size, atSeconds), frameBytes + 4096), size);
    // The last sample sits a hundredth of a second before the end, where a seek can find nothing.
    if (!image && atSeconds > 0) image = pixels(await run('ffmpeg', tailFrameArgs(media.path, size), frameBytes * 32), size);
    // A sample with no frame at all is skipped rather than counted as a frame without a face.
    if (image) yield { image, atSeconds };
  }
}

/** ffmpeg with bytes on standard input, for the closing-frame fallback below. */
function runWithInput(args: string[], input: Uint8Array | Uint8ClampedArray, maxBuffer: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: FFMPEG_TIMEOUT_MS });
    const chunks: Buffer[] = [];
    let length = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.byteLength;
      if (length > maxBuffer) child.kill();
      else chunks.push(chunk);
    });
    child.on('error', () => reject(new ScoreServiceError('decode_failed', 'ffmpeg failed')));
    child.on('close', (code) => (code === 0 && length <= maxBuffer ? resolve(Buffer.concat(chunks)) : reject(new ScoreServiceError('decode_failed', 'ffmpeg failed'))));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/** The checked frame as a JPEG at the chain size. A seek at the very end can find nothing, as in videoFrames: then the closing frame. */
async function encodeFrame(media: Media, atSeconds: number | undefined): Promise<Uint8Array> {
  const info = await probe(media);
  const size = scaledFrameSize(info.width, info.height, CHAIN_FRAME_MAX_EDGE);
  return encodeChainJpeg(atSeconds, info.durationSeconds,
    () => run('ffmpeg', jpegFrameArgs(media.path, size, atSeconds), CHAIN_FRAME_MAX_BYTES),
    async () => {
      const raw = pixels(await run('ffmpeg', tailFrameArgs(media.path, size), size.width * size.height * 4 * 32), size);
      if (!raw) throw new ScoreServiceError('decode_failed', 'no frame');
      return runWithInput(jpegFromRawArgs(size), raw.data, CHAIN_FRAME_MAX_BYTES);
    },
  );
}

async function loadScorer(): Promise<FaceScorer> {
  const [yunet, sface] = await Promise.all([YUNET_MODEL, SFACE_MODEL].map(async (model) => {
    const bytes = new Uint8Array(await readFile(join(MODEL_DIR, model.file)));
    // The image build already checked these; a second check costs milliseconds and catches a bad layer.
    await verifyModelBytes(model, bytes);
    return bytes;
  }));
  const ort = (await import('onnxruntime-node')) as unknown as { default?: OrtRuntime } & OrtRuntime;
  return createOrtFaceScorer({ ort: ort.default ?? ort, yunet, sface, sessionOptions: { logSeverityLevel: 3 } });
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += (chunk as Buffer).byteLength;
    if (length > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function send(response: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) });
  response.end(text);
}

async function main() {
  await mkdir(tmpdir(), { recursive: true });
  let scorer: Promise<FaceScorer> | null = null;
  const host: ScoreServiceHost<Media> = {
    scorer: () => (scorer ??= loadScorer()),
    fetchMedia,
    decodeImage,
    videoFrames,
    encodeFrame,
    release: (media) => rm(media.dir, { recursive: true, force: true }),
    allowedOrigin: ALLOWED_ORIGIN,
  };
  // Without the one origin links may point at, the service could be told to fetch anything. It refuses to start.
  if (!ALLOWED_ORIGIN) throw new Error('SCORER_ALLOWED_ORIGIN is not set.');

  const server = createServer((request, response) => {
    void (async () => {
      const path = (request.url ?? '').split('?')[0];
      if (request.method === 'GET' && path === SCORER_HEALTH_PATH) {
        // Ready means the models are loaded: the Durable Object waits on this before it sends work.
        try {
          send(response, 200, { ok: true, scorer: (await host.scorer()).id });
        } catch {
          scorer = null;
          send(response, 503, { ok: false, code: 'failed', detail: 'The face models could not be loaded.' });
        }
        return;
      }
      if (request.method === 'POST' && path === SCORER_SCORE_PATH) {
        const reply = await handleScoreRequest(await readBody(request), host);
        console.log(`score ${reply.body.ok ? 'ok' : reply.body.code}`);
        send(response, reply.status, reply.body);
        return;
      }
      if (request.method === 'POST' && path === SCORER_FRAME_PATH) {
        const reply = await handleChainFrameRequest(await readBody(request), host);
        console.log(`frame ${reply.body.ok ? reply.body.pick : reply.body.code}`);
        send(response, reply.status, reply.body);
        return;
      }
      send(response, 404, { ok: false, code: 'invalid', detail: 'Not found.' });
    })().catch(() => {
      if (!response.headersSent) send(response, 500, { ok: false, code: 'failed', detail: 'Scoring failed.' });
    });
  });
  server.listen(PORT, '0.0.0.0', () => console.log(`face scorer listening on ${PORT}`));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => server.close(() => process.exit(0)));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'The face scorer could not start.');
  process.exit(1);
});
