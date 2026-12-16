export const MUYE_BASE_URL = 'https://muye.si/v1';
export const MUYE_MODEL_ROUTE_PREFIX = 'admin-channel-model-muye-';

export type MuyeMode = {
  ratios: string[];
  seconds: number[];
  minSeconds?: number;
  maxSeconds?: number;
  minImages?: number;
  maxImages?: number;
  minVideos?: number;
  maxVideos?: number;
  minAudios?: number;
  maxAudios?: number;
};
export type MuyeProfile = {
  capabilities: string[];
  modes: Record<string,MuyeMode>;
  promptMaxLength?: number;
  ratios: string[];
};
