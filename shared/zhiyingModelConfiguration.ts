import type { ModelInputLimits } from './modelRouting.js';

export const ZHIYING_PUBLIC_NAME = /^Lx-[A-Za-z0-9][A-Za-z0-9._-]{0,115}$/;

/** Relative paths only, reconstructed and validated by the server. */
export type ZhiyingTransport = {
  createPath: string;
  queryPath: string;
  contentPath?: string;
  pollMs: number;
};
export type ZhiyingModelProfile = {
  limits: ModelInputLimits;
  promptMax: number;
  promptMin?: number;
  /** The provider's mixed text budget is independent of the site's character cap. */
  promptMaxNonAscii?: number;
  promptMaxAscii?: number;
  adaptiveRequiresVideo?: boolean;
  /** Present only if the upstream does not offer the same durations at every resolution. */
  durationsByResolution?: Record<string, number[]>;
  localPromptLimit?: boolean;
  localDefaults?: string[];
  transport?: ZhiyingTransport;
  totalBytes?: number;
  imagesTotalBytes?: number;
  audioDurationMin?: number;
  audioDurationMax?: number;
  audioDurationTotalMax?: number;
  videoFormats?: string[];
  audioFormats?: string[];
  imageFormats?: string[];
  supportsAudioSwitch?: boolean;
  distinctReferences?: boolean;
  videoDurationTotal: boolean;
  fileMaxBytes: { image: number; video: number; audio: number };
  avDurationMax?: number;
  videoDurationMin?: number;
  videoDurationMax?: number;
  videoDurationTotalMax?: number;
  referenceMode: boolean;
  directProcessing: boolean;
};
export type ZhiyingModelDraft = {
  modelId: string;
  upstreamModel: string;
  promptMax?: number;
  // Only used for detecting stale forms, never trusted for routing.
  expectedPath?: string;
  limits: ModelInputLimits;
  enabled: boolean;
  routeEnabled: boolean;
};
export type ZhiyingModelConfiguration = ZhiyingModelDraft & {
  /** The public name can change without replacing modelId in pricing, orders or routes. */
  publicName?: string;
  canRename?: boolean;
  removal?: {version:string; count:number};
  version: string; editable: boolean; reason?: string;
};
export type ZhiyingCatalogOption = {
  id: string; profile?: ZhiyingModelProfile; reason?: string;
};
