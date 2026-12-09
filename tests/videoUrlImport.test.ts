import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafePublicUrl,
  detectVideoPlatform,
  extractImportUrl,
  importVideoFromUrl,
  isPrivateOrReservedIp,
  VideoImportError,
} from '../server/services/videoUrlImportService.js';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

describe('videoUrlImportService', () => {
  describe('extractImportUrl & detectVideoPlatform', () => {
    it('extracts TikTok, Douyin, Xiaohongshu, Kuaishou, Bilibili, and direct URLs including share copy text', () => {
      const tiktok = extractImportUrl(
        'https://www.tiktok.com/@lanhaiyu18/video/7715921213603745038?is_from_webapp=1&sender_device=pc',
      );
      expect(tiktok.kind).toBe('external');
      expect(tiktok.platform).toBe('tiktok');
      expect(tiktok.url).toContain('tiktok.com/@lanhaiyu18/video/7715921213603745038');

      const douyin = extractImportUrl(
        '7.43 复制打开抖音，看看【测试作品】精彩瞬间 https://v.douyin.com/iRNBho6u/ 01/05',
      );
      expect(douyin.platform).toBe('douyin');
      expect(douyin.url).toBe('https://v.douyin.com/iRNBho6u/');

      const xhs = extractImportUrl(
        '38 【好物分享】 http://xhslink.com/a/abc123 复制本条信息，打开【小红书】App查看！',
      );
      expect(xhs.platform).toBe('xiaohongshu');
      expect(xhs.url).toBe('http://xhslink.com/a/abc123');

      expect(extractImportUrl('快手分享 https://v.kuaishou.com/xyz789 复制').platform).toBe('kuaishou');
      expect(extractImportUrl('B站视频 https://b23.tv/BV1xx411c7mD').platform).toBe('bilibili');
      expect(extractImportUrl('https://cdn.example.com/clips/demo.mp4?token=1').platform).toBe('direct');
      expect(detectVideoPlatform('https://youtube.com/shorts/abc123')).toBe('youtube');
      expect(detectVideoPlatform('https://www.instagram.com/reel/abc123/')).toBe('instagram');
    });

    it('keeps built-in sample URLs working', () => {
      expect(extractImportUrl('https://sample.local/rainy-letter.mp4')).toEqual({
        kind: 'sample',
        url: 'https://sample.local/rainy-letter.mp4',
        platform: 'sample',
      });
      expect(extractImportUrl('/demo/sample.mp4').kind).toBe('sample');
    });

    it('rejects empty or non-http inputs', () => {
      expect(() => extractImportUrl('')).toThrow(VideoImportError);
      expect(() => extractImportUrl('file:///etc/passwd')).toThrow(VideoImportError);
      expect(() => extractImportUrl('这是一段没有链接的文字')).toThrow(VideoImportError);
    });
  });

  describe('SSRF guard', () => {
    it('blocks private, loopback, link-local, and metadata IPs', async () => {
      expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
      expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
      expect(isPrivateOrReservedIp('::1')).toBe(true);
      expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);

      await expect(assertSafePublicUrl('http://localhost:3000/a.mp4')).rejects.toThrow(/内网|本地/);
      await expect(assertSafePublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/内网|保留/);
      await expect(
        assertSafePublicUrl('https://evil.example.com/video.mp4', {
          lookup: async () => [{ address: '127.0.0.1', family: 4 }],
        }),
      ).rejects.toThrow(/内网/);
    });
  });

  describe('importVideoFromUrl', () => {
    it('downloads direct MP4 streams and cleans up temp dir on caller removal', async () => {
      const payload = Buffer.from('fake-mp4-binary-content');
      const fetchFn = vi.fn(async () =>
        new Response(payload, {
          status: 200,
          headers: {
            'content-type': 'video/mp4',
            'content-length': String(payload.length),
          },
        }),
      ) as unknown as typeof fetch;

      const result = await importVideoFromUrl('https://cdn.example.com/assets/sunset-clip.mp4', {
        lookup: publicLookup,
        fetchFn,
      });

      try {
        expect(result.platform).toBe('direct');
        expect(result.size).toBe(payload.length);
        expect(result.title).toBe('sunset-clip');
        const saved = await fs.readFile(result.filePath);
        expect(saved.equals(payload)).toBe(true);
      } finally {
        await fs.rm(result.tempDir, { recursive: true, force: true });
      }
    });

    it('uses yt-dlp with optional proxy for TikTok links and returns downloaded file + title', async () => {
      const runYtDlp = vi.fn(async (_bin: string, args: string[], cwd: string) => {
        const outPath = path.join(cwd, 'media.mp4');
        await fs.writeFile(outPath, Buffer.from('tiktok-mp4-bytes'));
        expect(args).toContain('--proxy');
        expect(args).toContain('http://127.0.0.1:7890');
        return {
          stdout: `TITLE:TikTok 爆款测试视频\nPATH:${outPath}\n`,
          stderr: '',
        };
      });

      const result = await importVideoFromUrl(
        'https://www.tiktok.com/@lanhaiyu18/video/7715921213603745038?is_from_webapp=1',
        {
          lookup: publicLookup,
          runYtDlp,
          env: { VIDEO_IMPORT_PROXY: 'http://127.0.0.1:7890' },
        },
      );

      try {
        expect(runYtDlp).toHaveBeenCalledTimes(1);
        expect(result.platform).toBe('tiktok');
        expect(result.title).toBe('TikTok 爆款测试视频');
        expect(result.size).toBe('tiktok-mp4-bytes'.length);
      } finally {
        await fs.rm(result.tempDir, { recursive: true, force: true });
      }
    });

    it('falls back to configured third-party parser API when yt-dlp hits platform login/cookie wall', async () => {
      const runYtDlp = vi.fn(async () => {
        const err: any = new Error('yt-dlp failed');
        err.stderr = 'ERROR: [Douyin] Fresh cookies (not necessarily logged in) are needed';
        throw err;
      });

      const videoBytes = Buffer.from('douyin-no-watermark-mp4');
      const fetchFn = vi.fn(async (input: any) => {
        const url = String(input);
        if (url.startsWith('https://parser.example.com/api')) {
          return new Response(
            JSON.stringify({
              data: {
                title: '抖音热门带货视频',
                nwm_video_url: 'https://video-cdn.example.com/douyin-clean.mp4',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(videoBytes, {
          status: 200,
          headers: { 'content-type': 'video/mp4', 'content-length': String(videoBytes.length) },
        });
      }) as unknown as typeof fetch;

      const result = await importVideoFromUrl('复制打开抖音 https://v.douyin.com/iRNBho6u/', {
        lookup: publicLookup,
        runYtDlp,
        fetchFn,
        env: {
          VIDEO_IMPORT_PARSER_API_URL: 'https://parser.example.com/api',
          VIDEO_IMPORT_PARSER_API_KEY: 'secret-token',
        },
      });

      try {
        expect(result.platform).toBe('douyin');
        expect(result.title).toBe('抖音热门带货视频');
        expect(result.size).toBe(videoBytes.length);
      } finally {
        await fs.rm(result.tempDir, { recursive: true, force: true });
      }
    });

    it('returns actionable error when yt-dlp is not installed and no fallback parser is configured', async () => {
      const runYtDlp = vi.fn(async () => {
        const err: any = new Error('spawn yt-dlp ENOENT');
        err.code = 'ENOENT';
        throw err;
      });

      await expect(
        importVideoFromUrl('https://www.tiktok.com/@demo/video/123456', {
          lookup: publicLookup,
          runYtDlp,
          env: {},
        }),
      ).rejects.toThrow(/未安装 yt-dlp/);
    });
  });
});
