import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Parsed the way providers-config.test.ts parses it: whole-line comments stripped.
const config = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));

describe('agent MCP deployment configuration', () => {
  it('points production at a real OAuth namespace, the Images binding and an https MCP origin', () => {
    const production = config('wrangler.jsonc');
    expect(production.kv_namespaces).toEqual([{ binding: 'OAUTH_KV', id: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
    expect(production.images).toEqual({ binding: 'IMAGES' });
    expect(production.vars.MCP_ORIGIN).toMatch(/^https:\/\/[^/]+$/);
  });

  it('serves a custom MCP domain without switching off workers.dev, which media links and the app gateway use', () => {
    const production = config('wrangler.jsonc');
    const host = new URL(production.vars.MCP_ORIGIN).hostname;
    if (host.endsWith('.workers.dev')) return;
    expect(production.routes).toEqual(expect.arrayContaining([{ pattern: host, custom_domain: true }]));
    expect(production.workers_dev).toBe(true);
  });

  it('gives the preview Worker its own namespace', () => {
    const preview = config('wrangler.preview.jsonc');
    expect(preview.kv_namespaces[0].id).toMatch(/^[0-9a-f]{32}$/);
    expect(preview.kv_namespaces[0].id).not.toBe(config('wrangler.jsonc').kv_namespaces[0].id);
  });

  it('runs the YouTube importer as a capped container on a request-signal Worker, without forcing Docker on pnpm dev', () => {
    const production = config('wrangler.jsonc');
    expect(production.containers).toContainEqual(expect.objectContaining({ class_name: 'YouTubeImporter', max_instances: 3, image: './containers/youtube/Dockerfile' }));
    expect(production.durable_objects.bindings).toContainEqual({ name: 'YOUTUBE_IMPORTER', class_name: 'YouTubeImporter' });
    expect(production.exports.YouTubeImporter).toEqual({ type: 'durable-object', storage: 'sqlite' });
    expect(production.compatibility_flags).toContain('enable_request_signal');
    expect(production.dev.enable_containers).toBe(false);
    expect(config('wrangler.preview.jsonc').containers).toBeUndefined();
  });

  it('runs the face scorer as its own capped container, built from the repository root so it can bundle the shared scorer code', () => {
    const production = config('wrangler.jsonc');
    const scorer = production.containers.find((entry: { class_name: string }) => entry.class_name === 'FaceScorerContainer');
    expect(scorer).toEqual({ class_name: 'FaceScorerContainer', image: './containers/face-scorer/Dockerfile', image_build_context: '../', max_instances: 3, instance_type: 'standard-1' });
    // Separate from the importer: two container applications, two classes, two bindings.
    expect(production.containers).toHaveLength(2);
    expect(production.durable_objects.bindings).toContainEqual({ name: 'FACE_SCORER', class_name: 'FaceScorerContainer' });
    expect(production.exports.FaceScorerContainer).toEqual({ type: 'durable-object', storage: 'sqlite' });
    expect(config('wrangler.preview.jsonc').containers).toBeUndefined();
    expect(config('wrangler.preview.jsonc').durable_objects).toBeUndefined();
  });
});
