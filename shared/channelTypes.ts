/** Only installed channel protocols may supply execution credentials. */
export const CHANNEL_TYPES = [
  'openai', 'custom', 'gemini', 'grok2api', 'hmstudio', 'wx-haidiyue',
  'yinhe', 'snumom', 'longxia', 'async-video', 'haya', 'miaowu', 'huss', 'blobdraw',
  'apipath', 'megaby', 'mingfei', 'zongheng', 'zongheng-v6k', 'funai', 'mj',
  'siyuetian', 'sudashui', 'pidoi', 'zhiying', 'minikey', 'image2pro', 'suno-api', 'wanfeng', 'muye', 'pokoo', 'maxforai', 'xdeal', 'arunos',
] as const;
export const isSupportedChannelType = (type: unknown): boolean =>
  typeof type === 'string' && CHANNEL_TYPES.some(value => value === type);
