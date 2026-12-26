import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assertSafePublicHttpUrl,
  isPrivateOrReservedIp,
  safeFetch,
  SafeFetchError,
} from '../server/utils/safeFetch.js';
import { createProxyRouter } from '../server/routes/proxy.js';
import { createAuthRouter, createLoginLimiters } from '../server/routes/auth.js';
import { buildHelmetOptions, resolveTrustProxy } from '../server/app.js';
import { AdminService, PUBLIC_SETTING_KEYS } from '../server/services/adminService.js';
import { db } from '../server/db/index.js';
import { settings } from '../server/db/schema.js';
import { initDatabase } from '../server/db/seed.js';
import { inArray } from 'drizzle-orm';

async function startTestServer(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function closeTestServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
}

describe('V-01: SSRF protection in safeFetch and /api/proxy', () => {
  it('classifies private, loopback, metadata, CGNAT, and IPv4-mapped IPv6 addresses as restricted', () => {
    const blocked = [
      '127.0.0.1',
      '127.255.255.254',
      '0.0.0.0',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '64:ff9b::127.0.0.1',
      '64:ff9b::10.0.0.1',
      'not-an-ip',
    ];
    for (const ip of blocked) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    const allowed = [
      '93.184.216.34',
      '8.8.8.8',
      '1.1.1.1',
      '2606:2800:220:1:248:1893:25c8:1946',
      '::ffff:93.184.216.34',
    ];
    for (const ip of allowed) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be allowed`).toBe(false);
    }
  });

  it('rejects private IP encodings, localhost, non-http schemes, credentials, and non-standard ports', () => {
    const blockedUrls = [
      'file:///etc/passwd',
      'data:image/png;base64,AAAA',
      'ftp://example.com/a.png',
      'http://user:pass@example.com/a.png',
      'http://127.0.0.1:3000/',
      'http://127.0.0.1:3001/',
      'http://localhost:3000/',
      'http://sub.localhost/',
      'http://0.0.0.0:3000/',
      'http://2130706433:3000/',
      'http://0x7f000001:3000/',
      'http://[::1]:3000/',
      'http://[::ffff:127.0.0.1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'https://example.com:8443/a.png',
    ];

    for (const url of blockedUrls) {
      expect(() => assertSafePublicHttpUrl(url), `expected ${url} to throw`).toThrow(SafeFetchError);
    }

    expect(assertSafePublicHttpUrl('https://cdn.example.com/a.png').hostname).toBe('cdn.example.com');
    expect(assertSafePublicHttpUrl('http://cdn.example.com:80/a.png').hostname).toBe('cdn.example.com');
  });

  it('blocks DNS resolving to private IPs (including dual-homed) and redirects to internal hosts', async () => {
    const fetchSpy = vi.fn();

    // Dual-homed DNS returning public + loopback
    await expect(
      safeFetch('https://dual.example.com/img.png', {
        resolveAll: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ],
        fetchImpl: fetchSpy as any,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'PRIVATE_ADDRESS_BLOCKED' });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Redirect from public host -> loopback
    const redirectFetch = vi.fn().mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:3000/secret' } }),
    );
    await expect(
      safeFetch('https://public.example.com/start', {
        resolveAll: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: redirectFetch as any,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'PRIVATE_ADDRESS_BLOCKED' });
    expect(redirectFetch).toHaveBeenCalledTimes(1);

    // Cross-origin redirect strips Referer and succeeds on public target
    const hopFetch = vi.fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://cdn.other.example/final.png' } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } }),
      );
    const okRes = await safeFetch('https://origin.example/start', {
      headers: { Referer: 'https://origin.example/page', 'User-Agent': 'test' },
      resolveAll: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: hopFetch as any,
    });
    expect(okRes.status).toBe(200);
    const secondCallHeaders = hopFetch.mock.calls[1][1].headers as Record<string, string>;
    expect(secondCallHeaders.Referer).toBeUndefined();
    expect(secondCallHeaders['User-Agent']).toBe('test');
  });

  it('prevents port-scanning oracle and enforces strict MIME & size checks on /api/proxy/image and /api/proxy/video', async () => {
    const fetchMock = vi.fn();
    const app = express();
    app.use(express.json());
    app.use('/api/proxy', createProxyRouter({
      auth: (_req, _res, next) => next(),
      safeFetchImpl: (url, opts) => safeFetch(url, {
        ...opts,
        resolveAll: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: fetchMock as any,
      }),
    }));

    const { server, baseUrl } = await startTestServer(app);
    try {
      // Open vs closed loopback ports return identical 400 error without touching network
      const r3000 = await fetch(`${baseUrl}/api/proxy/image`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'http://127.0.0.1:3000/' }),
      });
      const r3001 = await fetch(`${baseUrl}/api/proxy/image`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'http://127.0.0.1:3001/' }),
      });
      expect(r3000.status).toBe(400);
      expect(r3001.status).toBe(400);
      expect(await r3000.json()).toEqual(await r3001.json());

      // Query string tiktok.com bypass attempt on loopback is blocked
      const rTrick = await fetch(`${baseUrl}/api/proxy/video`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'http://127.0.0.1:3000/?q=tiktok.com' }),
      });
      expect(rTrick.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();

      // Rejects SVG and text/plain on /image
      fetchMock.mockResolvedValueOnce(
        new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
      );
      const rSvg = await fetch(`${baseUrl}/api/proxy/image`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://cdn.example.com/x.svg' }),
      });
      expect(rSvg.status).toBe(422);

      fetchMock.mockResolvedValueOnce(
        new Response('secret text', { status: 200, headers: { 'content-type': 'text/plain' } }),
      );
      const rText = await fetch(`${baseUrl}/api/proxy/image`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://cdn.example.com/secret.txt' }),
      });
      expect(rText.status).toBe(422);

      // Allows valid PNG with nosniff header
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      fetchMock.mockResolvedValueOnce(
        new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(pngBytes.length) } }),
      );
      const rPng = await fetch(`${baseUrl}/api/proxy/image`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://cdn.example.com/ok.png' }),
      });
      expect(rPng.status).toBe(200);
      expect(rPng.headers.get('content-type')).toBe('image/png');
      expect(rPng.headers.get('x-content-type-options')).toBe('nosniff');
      expect(new Uint8Array(await rPng.arrayBuffer())).toEqual(pngBytes);

      // Rejects non-video application/octet-stream on /video, allows MP4 magic bytes
      fetchMock.mockResolvedValueOnce(
        new Response('NOT_A_VIDEO_FILE', { status: 200, headers: { 'content-type': 'application/octet-stream' } }),
      );
      const rBadBin = await fetch(`${baseUrl}/api/proxy/video`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://cdn.example.com/dump.bin' }),
      });
      expect(rBadBin.status).toBe(422);

      const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
      fetchMock.mockResolvedValueOnce(
        new Response(mp4Bytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } }),
      );
      const rMp4 = await fetch(`${baseUrl}/api/proxy/video`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://cdn.example.com/clip.mp4' }),
      });
      expect(rMp4.status).toBe(200);
      expect(rMp4.headers.get('content-type')).toBe('video/mp4');
      expect(Buffer.from(await rMp4.arrayBuffer())).toEqual(mp4Bytes);
    } finally {
      await closeTestServer(server);
    }
  });
});

describe('V-02: /api/settings public allowlist', () => {
  const testInternalKeys = [
    'model_specification_routes_v1_test_leak',
    'model_specification_health_v1_test_leak',
    'internal_channel_model_ownership_v1_test_leak',
    'bb_hss_mo_source_v1_test_leak',
    'minikey_model_configurations_999_test_leak',
  ];

  beforeAll(async () => {
    await initDatabase();
    for (const key of testInternalKeys) {
      db.insert(settings).values({ key, value: '{"secret":"internal"}' }).onConflictDoNothing().run();
    }
  });

  afterAll(() => {
    db.delete(settings).where(inArray(settings.key, testInternalKeys)).run();
  });

  it('returns only whitelisted public keys and never exposes internal routing/health settings', () => {
    const result = AdminService.getPublicSettings();
    const returnedKeys = Object.keys(result);
    const allowed = new Set<string>(PUBLIC_SETTING_KEYS);

    expect(returnedKeys.length).toBeGreaterThan(0);
    for (const key of returnedKeys) {
      expect(allowed.has(key), `unexpected public key leaked: ${key}`).toBe(true);
    }
    for (const internalKey of testInternalKeys) {
      expect(result[internalKey]).toBeUndefined();
    }
  });
});

describe('V-03: docker-compose port binding', () => {
  it('binds container port 3000 exclusively to host 127.0.0.1:3001', () => {
    const composePath = path.resolve(process.cwd(), 'docker-compose.yml');
    const content = fs.readFileSync(composePath, 'utf8');
    expect(content).toContain('"127.0.0.1:3001:3000"');
    expect(content).not.toMatch(/-\s*["']3001:3000["']/);
  });
});

describe('V-04: trust proxy hardening and login dual-bucket rate limiting', () => {
  it('never resolves trust proxy to permissive boolean true', () => {
    expect(resolveTrustProxy(undefined)).toBe(1);
    expect(resolveTrustProxy('')).toBe(1);
    expect(resolveTrustProxy('true')).toBe(1);
    expect(resolveTrustProxy('false')).toBe(false);
    expect(resolveTrustProxy('0')).toBe(false);
    expect(resolveTrustProxy('2')).toBe(2);
    expect(resolveTrustProxy('loopback')).toBe('loopback');
  });

  it('throttles brute-force logins by account and IP, ignoring forged extra X-Forwarded-For hops, and skips successful logins', async () => {
    const { loginIpLimiter, loginAccountLimiter } = createLoginLimiters({
      windowMs: 60_000,
      maxPerIp: 5,
      maxPerAccount: 3,
    });
    const loginFn = vi.fn(async ({ email, password }: { email: string; password: string }) => {
      if (password === 'correct-pass') {
        return { token: 'ok-token', user: { id: 1, email } } as any;
      }
      throw { status: 401, message: '邮箱或密码错误' };
    });

    const app = express();
    app.set('trust proxy', resolveTrustProxy('1'));
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ loginIpLimiter, loginAccountLimiter, loginFn }));

    const { server, baseUrl } = await startTestServer(app);
    try {
      // 1) Successful logins do not exhaust rate limits
      for (let i = 0; i < 4; i++) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
          body: JSON.stringify({ email: 'good@example.com', password: 'correct-pass' }),
        });
        expect(res.status).toBe(200);
      }

      // 2) Account bucket triggers at 4th failed attempt even across different client IPs
      for (let i = 0; i < 3; i++) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${i + 1}` },
          body: JSON.stringify({ email: 'victim@example.com', password: 'wrong' }),
        });
        expect(res.status).toBe(401);
        expect(res.headers.get('ratelimit-limit')).toBeTruthy();
      }
      const blockedAccount = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
        body: JSON.stringify({ email: 'victim@example.com', password: 'wrong' }),
      });
      expect(blockedAccount.status).toBe(429);
      expect(blockedAccount.headers.get('retry-after')).toBeTruthy();

      // 3) IP bucket triggers across distinct emails even when attacker prepends forged X-Forwarded-For IPs
      // With trust proxy = 1, Express uses the RIGHTMOST hop (real proxy peer 203.0.113.50), ignoring forged prefix.
      for (let i = 0; i < 5; i++) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': `10.99.0.${i + 1}, 203.0.113.50`,
          },
          body: JSON.stringify({ email: `spray${i}@example.com`, password: 'wrong' }),
        });
        expect(res.status).toBe(401);
      }
      const blockedIp = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '10.99.0.250, 203.0.113.50',
        },
        body: JSON.stringify({ email: 'spray-final@example.com', password: 'wrong' }),
      });
      expect(blockedIp.status).toBe(429);
      expect(blockedIp.headers.get('retry-after')).toBeTruthy();
    } finally {
      await closeTestServer(server);
    }
  });
});

describe('V-05: Production Content-Security-Policy and inline handler removal', () => {
  it('emits strict CSP in production and disables it in development for Vite HMR', async () => {
    expect(buildHelmetOptions('development')).toEqual({ contentSecurityPolicy: false });

    const app = express();
    app.use(helmet(buildHelmetOptions('production')));
    app.get('/ping', (_req, res) => res.json({ ok: true }));

    const { server, baseUrl } = await startTestServer(app);
    try {
      const res = await fetch(`${baseUrl}/ping`);
      const csp = res.headers.get('content-security-policy') || '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob:");
      expect(csp).toContain("script-src-attr 'none'");
      expect(csp).toContain("worker-src 'self' blob:");
      expect(csp).toContain("child-src 'self' blob:");
      expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    } finally {
      await closeTestServer(server);
    }
  });

  it('removes inline onload handlers from client/index.html', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'client/index.html'), 'utf8');
    expect(html).not.toMatch(/\bonload\s*=/i);
  });
});
