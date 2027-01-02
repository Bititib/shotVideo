import type { MediaKind, ModelInputLimits } from './modelRouting.js';

export const CHANNEL_MODEL_ROUTE_PREFIX = 'admin-channel-model-';
export const FUNAI_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'funai-';
export const ASYNC_VIDEO_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'async-video-';
export const MJ_NEW_API_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'mjnewapi-';
export const NEW_TOKEN_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'newtoken-';
export const MEGABY_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'megaby-';
export const WANFENG_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'wanfeng-';
export const YINHE_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'yinhe-';
export const HM_STUDIO_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'hmstudio-';
export const WX_HAIDIYUE_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'wxhaidiyue-';
export const LONGXIA_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'longxia-';
export const MIAOWU_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'miaowu-';
export const SUDASHUI_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'sudashui-';
export const HAYA_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'haya-';
export const JULUN_MODEL_ROUTE_PREFIX = CHANNEL_MODEL_ROUTE_PREFIX + 'julun-';
export const channelVideoProtocols = {
  snumom: { prefix: CHANNEL_MODEL_ROUTE_PREFIX + 'snumom-', label: 'snumom 视频 JSON', multimedia: true, manualOnly: false },
  wanfeng: { prefix: WANFENG_MODEL_ROUTE_PREFIX, label: '晚风统一视频', multimedia: true, manualOnly: false },
  yinhe: { prefix: YINHE_MODEL_ROUTE_PREFIX, label: '银河视频', multimedia: true, manualOnly: false },
  'async-video': { prefix: ASYNC_VIDEO_MODEL_ROUTE_PREFIX, label: 'Vx-乐异步视频', multimedia: false, manualOnly: false },
  mjnewapi: { prefix: MJ_NEW_API_MODEL_ROUTE_PREFIX, label: 'MJNewAPI 视频 JSON', multimedia: true, manualOnly: false },
  newtoken: { prefix: NEW_TOKEN_MODEL_ROUTE_PREFIX, label: 'NewToken Seedance 视频', multimedia: true, manualOnly: false },
  megaby: { prefix: MEGABY_MODEL_ROUTE_PREFIX, label: 'Megaby 视频', multimedia: true, manualOnly: false },
  wxhaidiyue: { prefix: WX_HAIDIYUE_MODEL_ROUTE_PREFIX, label: '海底月视频', multimedia: true, manualOnly: true },
  longxia: { prefix: LONGXIA_MODEL_ROUTE_PREFIX, label: 'LongXia 视频', multimedia: true, manualOnly: true },
  miaowu: { prefix: MIAOWU_MODEL_ROUTE_PREFIX, label: '喵呜视频', multimedia: true, manualOnly: true },
  sudashui: { prefix: SUDASHUI_MODEL_ROUTE_PREFIX, label: '苏打水视频', multimedia: true, manualOnly: true },
  haya: { prefix: HAYA_MODEL_ROUTE_PREFIX, label: 'Haya 视频', multimedia: true, manualOnly: true },
  julun: { prefix: JULUN_MODEL_ROUTE_PREFIX, label: '巨轮视频', multimedia: true, manualOnly: true },
} as const;
export type ChannelVideoProtocol = keyof typeof channelVideoProtocols;
export const STANDARD_CHANNEL_IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'] as const;
export const STANDARD_CHANNEL_VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const;

export const APIPATH_MANUAL_ROUTE_PREFIX = 'admin-channel-model-apipath-manual-';

export type ChannelModelDraft = {
  funai?: import('./funAi.js').FunAiConfiguration;
  arunos?: import('./arunos.js').ArunosModelConfig;
  originalModelId?: string;
  apipathManual?: boolean;
  snumom?: { billingType: 'per_call' | 'per_second'; referenceVideoBilling: boolean };
  modelId: string;
  displayName: string;
  upstreamModel: string;
  kind: MediaKind | 'text';
  limits: ModelInputLimits;
  specificationEnabled?: boolean;
  routeEnabled?: boolean;
};

export type ChannelModelConfiguration = {
  funai?: ChannelModelDraft['funai'];
  arunos?: import('./arunos.js').ArunosModelConfig;
  apipathManual?: boolean;
  snumom?: ChannelModelDraft['snumom'];
  modelId: string;
  displayName: string;
  upstreamModel: string;
  capabilities: string[];
  limits: ModelInputLimits | null;
  enabled: boolean;
  editable: boolean;
  custom?: boolean;
  linkedChannelCount?: number;
  specificationEnabled?: boolean;
  routeEnabled?: boolean;
};

export type ChannelModelConfigurations = {
  funai?: boolean;
  models: ChannelModelConfiguration[];
  canAdd: boolean;
  huss?: boolean;
  image2pro?: boolean;
  apipath?: boolean;
  muye?: boolean;
  pokoo?: boolean;
  maxforai?: boolean;
  xdeal?: boolean;
  arunos?: boolean;
  hmstudio?: boolean;
  canSync: boolean;
  protocol?: ChannelVideoProtocol;
  addUnavailableReason?: string;
  version: string;
};

export type Image2proImageOptions = { referenceLimitPublished?: boolean; customRatios: boolean; customResolutions: boolean; maxImages: number };
export type Image2proUpstreamPricing = {
  video?: number | null;
  textPerRequest?: number | null;
  note?: string;
  textToImage: number | null;
  imageToImage: number | null;
  unit: string;
  checkedAt: string;
  source: string;
};
export type ChannelModelCatalogEntry = { muye?: import('./muye.js').MuyeProfile; arunos?: import('./arunos.js').ArunosModelConfig; id: string; unavailableReason?: string; apipathKeyKinds?: string[]; kind?: MediaKind | 'text'; imageOptions?: Image2proImageOptions; upstreamPricing?: Image2proUpstreamPricing; imageEvidence?: { checkedAt: string; notes: string[] }; limits?: ModelInputLimits };
export type ChannelModelRequestPreview = { method: string; path: string; headers?: Record<string,string>; body: Record<string, unknown> };
