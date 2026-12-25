import type { ModelInputLimits } from './modelRouting.js';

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
  localPromptLimit?: boolean;
  localDefaults?: string[];
  transport?: ZhiyingTransport;
  totalBytes?: number;
  audioDurationMin?: number;
  audioDurationMax?: number;
  audioDurationTotalMax?: number;
  videoFormats?: string[];
  audioFormats?: string[];
  imageFormats?: string[];
  supportsAudioSwitch?: boolean;
  adaptiveRequiresVideo?: boolean;
  imageMaxPixels?: number;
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
  removal?: {version:string; count:number};
  version: string; editable: boolean; reason?: string;
};
export type ZhiyingCatalogOption = {
  id: string; profile?: ZhiyingModelProfile; reason?: string;
};
