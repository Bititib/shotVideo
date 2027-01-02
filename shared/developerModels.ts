import type { MusicOperation } from './sunoMusic.js';
import type { ModelInputLimits } from './modelRouting.js';
import type { VideoModelStatus } from './videoModelStatus.js';

export type DeveloperModelKind = 'text' | 'image' | 'video' | 'tts' | 'music' | 'other';
export type DeveloperEndpoint = '/v1/chat/completions' | '/v1/responses' | '/v1/images/generations' | '/v1/images/edits' | '/v1/videos' | '/v1/music';
export interface DeveloperModelPricing {
  currency: 'CNY';
  billing_type: 'per_call' | 'per_token' | 'per_second' | 'per_character';
  unit: 'request' | 'second' | 'million_tokens' | 'character';
  unit_price: number;
  output_unit_price: number;
  resolution_prices: Record<string, number>;
  reasoning_prices?: Record<string, { unit_price: number; output_unit_price: number }>;
  operation_prices?: Partial<Record<MusicOperation,number>>;
}
export interface DeveloperModel {
  id: string;
  canonicalId: string;
  name: string;
  description: string;
  kinds: DeveloperModelKind[];
  endpoints: DeveloperEndpoint[];
  limits: ModelInputLimits | null;
  pricing: DeveloperModelPricing | null;
  available: boolean;
  health: VideoModelStatus | null;
}
export interface DeveloperModelCatalog {
  token: { id: number; name: string; maskedKey: string } | null;
  checkedAt: string;
  items: DeveloperModel[];
}
