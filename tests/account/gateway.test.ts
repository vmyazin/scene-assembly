// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountGateway } from '@/lib/account/gateway';
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('account gateway', () => {
  it('forwards account deletion and every saved provider removal through the fixed backend',async()=>{
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN','https://accounts.test');
    const fetcher=vi.fn().mockResolvedValue(Response.json({ok:true}));vi.stubGlobal('fetch',fetcher);
    for(const path of ['profile','connections/pollinations']){
      expect((await accountGateway(new Request(`https://app.test/api/account/${path}`,{method:'DELETE',headers:{origin:'https://app.test','X-Account-Id':'owner'}}))).status).toBe(200);
    }
    expect(fetcher.mock.calls[0][1].headers.get('X-Account-Id')).toBe('owner');
    expect(fetcher.mock.calls[0][1].method).toBe('DELETE');
  });
  it('forwards every character route, and nothing shaped like one that is not', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    const id = '11111111-1111-4111-8111-111111111111';
    const call = (path: string, method = 'GET', body?: string) => accountGateway(new Request(`https://app.test/api/account/${path}`, { method, body, headers: { origin: 'https://app.test' } }));
    for (const [path, method] of [['characters', 'GET'], ['characters', 'POST'], [`characters/${id}`, 'GET'], [`characters/${id}`, 'POST'], [`characters/${id}`, 'DELETE'], [`characters/${id}/views`, 'POST'], [`characters/${id}/views/view_1-a?revision=3`, 'DELETE'], [`characters/${id}/views/view_1-a/access`, 'POST']] as const) {
      expect((await call(path, method, method === 'POST' ? '{}' : undefined)).status).toBe(200);
    }
    expect(String(fetcher.mock.calls[6][0])).toBe(`https://accounts.test/api/account/characters/${id}/views/view_1-a?revision=3`);
    for (const path of ['characters/not-an-id', `characters/${id}/bytes`, `characters/${id}/views/a/access/more`, `characters/${id}/views/a b`, 'characters-export']) {
      expect((await call(path)).status).toBe(404);
    }
    // A character request is larger than the default body cap, and still bounded.
    expect((await call('characters', 'POST', JSON.stringify({ description: 'x'.repeat(20_000) }))).status).toBe(200);
    expect((await call('characters', 'POST', 'x'.repeat(40_000))).status).toBe(413);
    expect((await call('storage', 'POST', 'x'.repeat(3_000))).status).toBe(413);
  });
  it('forwards a browser-scored match for an asset, with room for a full cast and no more', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    const call = (path: string, body: string) => accountGateway(new Request(`https://app.test/api/account/${path}`, { method: 'POST', body, headers: { origin: 'https://app.test', 'content-type': 'application/json' } }));
    // Ten characters' scores are 2 KB with UUID ids and more with the longest id allowed, over the default cap for small posts.
    const matches = Array.from({ length: 10 }, (_, index) => ({ characterId: `${'c'.repeat(63)}${index}`, status: 'scored', cosine: 0.123456789012345, min: 0.123456789012345, minAtSeconds: 12.345678901234567, framesWithFace: 10, framesSampled: 10 }));
    const body = JSON.stringify({ scorer: 'sface-2021dec-int8@1', matches });
    expect(body.length).toBeGreaterThan(2048);
    expect((await call('assets/job-1-0/match', body)).status).toBe(200);
    expect(String(fetcher.mock.calls[0][0])).toBe('https://accounts.test/api/account/assets/job-1-0/match');
    expect(fetcher.mock.calls[0][1].body).toBe(body);
    expect((await call('assets/job-1-0/match', 'x'.repeat(5_000))).status).toBe(413);
    // The wider cap is for this one path only.
    expect((await call('assets/job-1-0/rating', 'x'.repeat(3_000))).status).toBe(413);
    for (const path of ['assets/job-1-0/match/more', 'assets/job-1-0/matches', 'assets/match/job-1-0/x']) expect((await call(path, '{}')).status).toBe(404);
  });
  it('fails gracefully with no backend and does not require guest authentication', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', '');
    const response=await accountGateway(new Request('https://app.test/api/account/session'));
    expect(response.status).toBe(200);expect((await response.json()).account).toBeNull();
  });
  it('forwards only safe headers and preserves multiple cookies and redirects', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const headers = new Headers({ location: 'https://app.test/sign-in' });
    headers.append('set-cookie', '__Host-sa_session=abc; Secure; HttpOnly; Path=/');
    headers.append('set-cookie', '__Host-sa_oauth=; Max-Age=0; Secure; Path=/');
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 303, headers }));
    vi.stubGlobal('fetch', fetcher);
    const response = await accountGateway(new Request('https://app.test/api/account/callback/google?code=x', { headers: { cookie: 'session=x', 'x-user-id': 'forged', authorization: 'Bearer forged', origin: 'https://app.test' } }));
    const [url, options] = fetcher.mock.calls[0];
    expect(String(url)).toBe('https://accounts.test/api/account/callback/google?code=x');
    expect(options.headers.get('x-user-id')).toBeNull();
    expect(options.headers.get('authorization')).toBeNull();
    expect(options.headers.get('cookie')).toBe('session=x');
    expect(options.redirect).toBe('manual');
    expect(response.headers.getSetCookie()).toHaveLength(2);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('forwards a signed-in Relaxed confirmation to the worker', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    const response = await accountGateway(new Request('https://app.test/api/account/relaxed-consent', {
      method: 'POST',
      headers: { origin: 'https://app.test', 'content-type': 'application/json', 'X-Account-Id': 'owner' },
      body: JSON.stringify({ ageConfirmed: true, policyVersion: 1 }),
    }));
    expect(response.status).toBe(200);
    expect(String(fetcher.mock.calls[0][0])).toBe('https://accounts.test/api/account/relaxed-consent');
    expect(fetcher.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ ageConfirmed: true, policyVersion: 1 });
    expect(fetcher.mock.calls[0][1].headers.get('X-Account-Id')).toBe('owner');
  });
  it('rejects unlisted routes and actual oversized bodies', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    expect((await accountGateway(new Request('https://app.test/api/account/admin'))).status).toBe(404);
    expect((await accountGateway(new Request('https://app.test/api/account/sign-in/google', { method: 'POST', body: 'x'.repeat(2049) }))).status).toBe(413);
  });
  it('forwards explicit job lifecycle routes, preserves retry timing, and rejects adjacent actions', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher=vi.fn().mockResolvedValue(Response.json({error:'Busy.'},{status:429,headers:{'Retry-After':'12'}}));vi.stubGlobal('fetch',fetcher);
    for(const action of ['cancel','dismiss','recovery']){
      const response=await accountGateway(new Request(`https://app.test/api/account/jobs/job-1/${action}`,{method:'POST',headers:{origin:'https://app.test','X-Account-Id':'owner'}}));
      expect(response.status).toBe(429);expect(response.headers.get('retry-after')).toBe('12');
    }
    expect(String(fetcher.mock.calls[0][0])).toBe('https://accounts.test/api/account/jobs/job-1/cancel');
    expect(String(fetcher.mock.calls[1][0])).toBe('https://accounts.test/api/account/jobs/job-1/dismiss');
    expect((await accountGateway(new Request('https://app.test/api/account/jobs/job-1/retry',{method:'POST'}))).status).toBe(404);
  });
  it('rejects plaintext upstreams in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'http://localhost:8797');
    expect((await accountGateway(new Request('https://app.test/api/account/session'))).status).toBe(503);
  });
  it('forwards the connected-agent routes and nothing past them', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })));
    for (const path of ['agents', 'agents/agent-1', 'agent-authorizations/request-1']) {
      expect((await accountGateway(new Request(`https://app.test/api/account/${path}`))).status, path).toBe(200);
    }
    for (const path of ['agents/agent-1/extra', 'agent-authorizations', 'agent-authorizations/a/b']) {
      expect((await accountGateway(new Request(`https://app.test/api/account/${path}`))).status, path).toBe(404);
    }
  });
  it('forwards a YouTube import with a long ceiling and the browser abort', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher = vi.fn().mockResolvedValue(Response.json({ uploadId: 'u' }, { status: 201 }));
    vi.stubGlobal('fetch', fetcher);
    const browser = new AbortController();
    const response = await accountGateway(new Request('https://app.test/api/account/youtube-clips', {
      method: 'POST', signal: browser.signal,
      headers: { origin: 'https://app.test', 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://youtu.be/aqz-KE-bpKQ', startSeconds: 1, endSeconds: 9 }),
    }));
    expect(response.status).toBe(201);
    expect(String(fetcher.mock.calls[0][0])).toBe('https://accounts.test/api/account/youtube-clips');
    const forwarded: AbortSignal = fetcher.mock.calls[0][1].signal;
    expect(forwarded.aborted).toBe(false);
    browser.abort();
    expect(forwarded.aborted).toBe(true);
  });
  it('answers a cancelled YouTube import as cancelled, not as an outage', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const browser = new AbortController();
    // Like a real fetch, reject at once when the signal is already aborted.
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url, init: RequestInit) => new Promise((_, reject) => {
      const fail = () => reject(new DOMException('aborted', 'AbortError'));
      if (init.signal!.aborted) fail();
      else init.signal!.addEventListener('abort', fail);
    })));
    const pending = accountGateway(new Request('https://app.test/api/account/youtube-clips', { method: 'POST', signal: browser.signal, headers: { origin: 'https://app.test' }, body: '{}' }));
    browser.abort();
    const response = await pending;
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ error: 'Import cancelled.' });
  });
  it('lets a YouTube import carry a 2048-character link, but no more than 4096 bytes', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher = vi.fn().mockResolvedValue(Response.json({ uploadId: 'u' }, { status: 201 }));
    vi.stubGlobal('fetch', fetcher);
    const url = `https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=${'x'.repeat(2048 - 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&list='.length)}`;
    const body = JSON.stringify({ url, startSeconds: 1, endSeconds: 9, edit: { provider: 'runware', modelId: 'bytedance:seedance@2.5' } });
    expect(body.length).toBeGreaterThan(2048);
    const post = (text: string) => accountGateway(new Request('https://app.test/api/account/youtube-clips', { method: 'POST', headers: { origin: 'https://app.test' }, body: text }));
    expect((await post(body)).status).toBe(201);
    expect(fetcher.mock.calls[0][1].body).toBe(body);
    expect((await post('x'.repeat(4097))).status).toBe(413);
  });
  it('still rejects neighbouring paths', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    vi.stubGlobal('fetch', vi.fn());
    expect((await accountGateway(new Request('https://app.test/api/account/youtube-clips/x', { method: 'POST', headers: { origin: 'https://app.test' }, body: '{}' }))).status).toBe(404);
  });
});

it('forwards bounded import metadata and account spend requests',async()=>{
  process.env.ACCOUNT_WORKER_ORIGIN='https://worker.example.test';
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({ok:true})));
  for(const [path,method] of [['imports','POST'],['imports/fixture-id','DELETE'],['spend?cursor=1:gemini-fixture','GET'],['spend/all','DELETE'],['provider-billing','GET']] as const){
    const response=await accountGateway(new Request(`https://app.example.test/api/account/${path}`,{method,headers:{Origin:'https://app.example.test','X-Account-Id':'owner'},...(method==='POST'?{body:JSON.stringify({metadata:{prompt:'x'.repeat(3000)}})}:{})}));
    expect(response.status).toBe(200);
  }
  const oversized=await accountGateway(new Request('https://app.example.test/api/account/imports',{method:'POST',body:'x'.repeat(32769)}));
  expect(oversized.status).toBe(413);
});
