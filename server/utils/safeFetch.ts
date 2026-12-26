import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch as undiciFetch, type Dispatcher, type RequestInit as UndiciRequestInit } from 'undici';

export class SafeFetchError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'SafeFetchError';
    this.status = status;
    this.code = code;
  }
}

const ALLOWED_PORTS = new Set(['', '80', '443']);
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
]);
const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

function isPrivateIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true;                             // 0.0.0.0/8 ("this network")
  if (a === 10) return true;                            // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true;    // 100.64.0.0/10 (CGNAT / RFC6598)
  if (a === 127) return true;                           // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true;              // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;     // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true;     // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true;     // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true;   // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true;              // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true;  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true;   // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true;                            // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const withoutZone = ip.split('%')[0].toLowerCase();
  if (!withoutZone) return null;

  // Handle dotted-quad IPv4 suffix (e.g., ::ffff:127.0.0.1)
  let normalized = withoutZone;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (net.isIPv4(ipv4Part)) {
      const octets = ipv4Part.split('.').map(Number);
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
    } else {
      return null;
    }
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parsePart(halves[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parsePart(halves[0]);
  const right = parsePart(halves[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = stripBrackets(rawIp.trim()).split('%')[0];
  const version = net.isIP(ip);
  if (version === 4) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    return isPrivateIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }
  if (version === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;

    const allZero = g.every(v => v === 0);
    if (allZero) return true;                                                          // ::/128
    if (g.slice(0, 7).every(v => v === 0) && g[7] === 1) return true;                  // ::1/128
    if (g.slice(0, 5).every(v => v === 0) && g[5] === 0xffff) {                        // ::ffff:0:0/96 (IPv4-mapped)
      return isPrivateIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
    }
    if (g.slice(0, 6).every(v => v === 0)) {                                           // ::/96 (IPv4-compatible)
      return isPrivateIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      // 64:ff9b::/96 (NAT64 well-known prefix)
      return isPrivateIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;            // 64:ff9b:1::/48 (local NAT64)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;        // 100::/64 (discard)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                               // 2001:db8::/32 (documentation)
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true;                    // 2001:10::/28 (ORCHID)
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0020) return true;                    // 2001:20::/28 (ORCHIDv2)
    if (g[0] === 0x2002) {                                                             // 2002::/16 (6to4)
      return isPrivateIpv4Octets(g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff);
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true;                                       // fc00::/7 (ULA)
    if ((g[0] & 0xffc0) === 0xfe80) return true;                                       // fe80::/10 (link-local)
    if ((g[0] & 0xffc0) === 0xfec0) return true;                                       // fec0::/10 (site-local)
    if ((g[0] & 0xff00) === 0xff00) return true;                                       // ff00::/8 (multicast)
    return false;
  }
  // Fail closed for unrecognized strings
  return true;
}

export function assertSafePublicHttpUrl(rawUrl: unknown): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new SafeFetchError('请输入有效的链接', 400, 'INVALID_URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SafeFetchError('请输入有效的图片或视频链接', 400, 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SafeFetchError('仅支持 HTTP 或 HTTPS 链接', 400, 'UNSUPPORTED_PROTOCOL');
  }

  if (parsed.username || parsed.password) {
    throw new SafeFetchError('不允许包含认证信息的链接', 400, 'CREDENTIALS_NOT_ALLOWED');
  }

  const host = stripBrackets(parsed.hostname.toLowerCase()).replace(/\.+$/, '');
  if (!host) {
    throw new SafeFetchError('请输入有效的链接', 400, 'INVALID_URL');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    BLOCKED_HOSTNAME_SUFFIXES.some(suffix => host.endsWith(suffix))
  ) {
    throw new SafeFetchError('不允许访问内网或受限地址', 400, 'PRIVATE_ADDRESS_BLOCKED');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new SafeFetchError('不允许访问内网或受限地址', 400, 'PRIVATE_ADDRESS_BLOCKED');
    }
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new SafeFetchError('仅支持标准 HTTP 或 HTTPS 端口', 400, 'DISALLOWED_PORT');
  }

  return parsed;
}

export type ResolveAllFn = (hostname: string) => Promise<dns.LookupAddress[]>;

const defaultResolveAll: ResolveAllFn = async (hostname: string) => {
  return await dns.promises.lookup(hostname, { all: true, verbatim: true });
};

export async function resolveAndValidateHost(
  hostname: string,
  resolveAll: ResolveAllFn = defaultResolveAll,
): Promise<dns.LookupAddress[]> {
  const host = stripBrackets(hostname.toLowerCase()).replace(/\.+$/, '');
  const ipVersion = net.isIP(host);
  if (ipVersion) {
    if (isPrivateOrReservedIp(host)) {
      throw new SafeFetchError('不允许访问内网或受限地址', 400, 'PRIVATE_ADDRESS_BLOCKED');
    }
    return [{ address: host, family: ipVersion }];
  }

  let records: dns.LookupAddress[];
  try {
    records = await resolveAll(host);
  } catch {
    throw new SafeFetchError('无法解析目标域名或目标地址不可达', 502, 'DNS_FAILED');
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SafeFetchError('无法解析目标域名或目标地址不可达', 502, 'DNS_EMPTY');
  }

  // Reject if ANY resolved address is private/reserved (blocks dual-homed DNS rebinding).
  for (const rec of records) {
    if (!rec?.address || isPrivateOrReservedIp(rec.address)) {
      throw new SafeFetchError('不允许访问内网或受限地址', 400, 'PRIVATE_ADDRESS_BLOCKED');
    }
  }

  return records;
}

export function createSafeDispatcher(resolveAll: ResolveAllFn = defaultResolveAll): Dispatcher {
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        const wantsAll = typeof options === 'object' && options !== null && Boolean((options as dns.LookupAllOptions).all);
        const requestedFamily = typeof options === 'number'
          ? options
          : (typeof options === 'object' && options !== null && typeof options.family === 'number' ? options.family : 0);

        void resolveAndValidateHost(hostname, resolveAll)
          .then(records => {
            const filtered = requestedFamily === 4 || requestedFamily === 6
              ? records.filter(r => r.family === requestedFamily)
              : records;
            const chosen = filtered.length > 0 ? filtered : records;
            if (wantsAll) {
              (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(null, chosen);
            } else {
              (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
                null,
                chosen[0].address,
                chosen[0].family,
              );
            }
          })
          .catch(err => {
            (callback as (err: NodeJS.ErrnoException | null, address: any, family?: any) => void)(err, '', 0);
          });
      },
    },
  });
}

const defaultSafeDispatcher = createSafeDispatcher();

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  resolveAll?: ResolveAllFn;
  fetchImpl?: (input: string, init: UndiciRequestInit) => Promise<Response>;
}

export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const resolveAll = options.resolveAll ?? defaultResolveAll;
  const dispatcher = !options.fetchImpl
    ? (options.resolveAll ? createSafeDispatcher(resolveAll) : defaultSafeDispatcher)
    : undefined;
  const doFetch = options.fetchImpl ?? ((input, init) => undiciFetch(input, init) as unknown as Promise<Response>);

  let currentUrl = assertSafePublicHttpUrl(rawUrl);
  const initialOrigin = currentUrl.origin;
  let redirects = 0;

  while (true) {
    // Pre-validate DNS even when a custom fetchImpl is injected in unit tests.
    await resolveAndValidateHost(currentUrl.hostname, resolveAll);

    const requestHeaders = { ...(options.headers || {}) };
    if (currentUrl.origin !== initialOrigin) {
      delete requestHeaders.Referer;
      delete requestHeaders.referer;
      delete requestHeaders.Authorization;
      delete requestHeaders.authorization;
      delete requestHeaders.Cookie;
      delete requestHeaders.cookie;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      res = await doFetch(currentUrl.toString(), {
        method: 'GET',
        headers: requestHeaders,
        redirect: 'manual',
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (err: any) {
      clearTimeout(timer);
      if (err instanceof SafeFetchError) throw err;
      if (err?.cause instanceof SafeFetchError) throw err.cause;
      if (controller.signal.aborted) {
        throw new SafeFetchError('请求目标地址超时', 504, 'UPSTREAM_TIMEOUT');
      }
      throw new SafeFetchError('无法连接到目标地址', 502, 'UPSTREAM_UNREACHABLE');
    }
    clearTimeout(timer);

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location) {
        throw new SafeFetchError('目标地址重定向无效', 502, 'INVALID_REDIRECT');
      }
      redirects += 1;
      if (redirects > maxRedirects) {
        throw new SafeFetchError('目标地址重定向次数过多', 502, 'TOO_MANY_REDIRECTS');
      }
      let nextUrlStr: string;
      try {
        nextUrlStr = new URL(location, currentUrl).toString();
      } catch {
        throw new SafeFetchError('目标地址重定向无效', 502, 'INVALID_REDIRECT');
      }
      currentUrl = assertSafePublicHttpUrl(nextUrlStr);
      continue;
    }

    return res;
  }
}
