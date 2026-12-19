export type MediaPlatform = 'douyin' | 'tiktok' | 'youtube' | 'direct';

const TRAILING_PUNCTUATION_RE = /[),.;!?'"\]}>]+$/;
const HTTP_URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i;
const SCHEMELESS_MEDIA_URL_RE =
  /(?:^|[\s\u4e00-\u9fff])((?:(?:v|www|m|live)\.douyin\.com|(?:www\.)?iesdouyin\.com|(?:vm|vt|www|m)\.tiktok\.com|youtu\.be|(?:www\.|m\.)?youtube\.com)\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/i;

function trimExtractedUrl(raw: string): string {
  return raw.trim().replace(TRAILING_PUNCTUATION_RE, (suffix) => {
    // Keep trailing '/' intact for short links like https://v.douyin.com/xxxx/
    return suffix.startsWith('/') ? '/' : '';
  });
}

/**
 * Extracts a clean HTTP(S) media URL from plain URLs or noisy mobile share copy
 * such as "8.41 hoQ:/ ... https://v.douyin.com/xxxx/ 复制此链接...".
 */
export function extractShareUrl(input: string): string | null {
  const text = String(input || '').trim();
  if (!text) return null;

  const directMatch = text.match(HTTP_URL_RE);
  if (directMatch?.[0]) {
    const cleaned = trimExtractedUrl(directMatch[0]);
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      return null;
    }
  }

  const schemelessMatch = text.match(SCHEMELESS_MEDIA_URL_RE);
  if (schemelessMatch?.[1]) {
    const cleaned = `https://${trimExtractedUrl(schemelessMatch[1])}`;
    try {
      const parsed = new URL(cleaned);
      return parsed.toString();
    } catch {
      return null;
    }
  }

  return null;
}

export function isDouyinHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'douyin.com'
    || host.endsWith('.douyin.com')
    || host === 'iesdouyin.com'
    || host.endsWith('.iesdouyin.com');
}

export function isTikTokHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'tiktok.com' || host.endsWith('.tiktok.com');
}

export function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'youtube.com'
    || host.endsWith('.youtube.com')
    || host === 'youtu.be';
}

export function detectMediaPlatform(rawUrl: string): MediaPlatform | null {
  const extracted = extractShareUrl(rawUrl) || rawUrl.trim();
  try {
    const parsed = new URL(extracted);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isDouyinHost(parsed.hostname)) return 'douyin';
    if (isTikTokHost(parsed.hostname)) return 'tiktok';
    if (isYouTubeHost(parsed.hostname)) return 'youtube';
    return 'direct';
  } catch {
    return null;
  }
}

/**
 * Extracts numeric Douyin aweme_id from share, web video, slides/note, or modal_id URLs.
 */
export function extractDouyinItemId(rawUrl: string): { itemId: string; isNote: boolean } | null {
  const extracted = extractShareUrl(rawUrl) || rawUrl.trim();
  try {
    const parsed = new URL(extracted);
    if (!isDouyinHost(parsed.hostname)) return null;

    const modalId = parsed.searchParams.get('modal_id') || parsed.searchParams.get('vid');
    if (modalId && /^\d{10,25}$/.test(modalId)) {
      return { itemId: modalId, isNote: false };
    }

    const pathMatch = parsed.pathname.match(/\/(?:share\/)?(video|note|slides)\/(\d{10,25})/i);
    if (pathMatch) {
      const kind = pathMatch[1].toLowerCase();
      return {
        itemId: pathMatch[2],
        isNote: kind === 'note' || kind === 'slides',
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function buildDouyinCanonicalUrl(itemId: string, isNote = false): string {
  return `https://www.douyin.com/${isNote ? 'note' : 'video'}/${itemId}`;
}

export function buildIesDouyinShareUrl(itemId: string, isNote = false): string {
  return `https://www.iesdouyin.com/share/${isNote ? 'slides' : 'video'}/${itemId}/`;
}
