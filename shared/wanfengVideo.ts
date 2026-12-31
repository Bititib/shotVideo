export const WANFENG_CHANNEL_TYPE = 'wanfeng';
export const WANFENG_BASE_URL = 'https://api.pro666.top';

export function wanfengBaseUrl(url: string) {
  if (!/^https:\/\/api\.pro666\.top(?:\/v1)?\/?$/i.test(url.trim())) {
    throw new Error('晚风统一视频接口地址应为 ' + WANFENG_BASE_URL);
  }
  return WANFENG_BASE_URL;
}
