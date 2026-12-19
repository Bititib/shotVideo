export type ModelReadinessStatus = 'ready' | 'warning' | 'blocked' | 'disabled';

export type ModelReadinessIssueCode =
  | 'model_disabled'
  | 'no_channel'
  | 'channel_disabled'
  | 'no_price'
  | 'inherited_price'
  | 'no_tier'
  | 'no_spec'
  | 'spec_disabled'
  | 'low_success_rate';

export interface ModelReadinessIssue {
  code: ModelReadinessIssueCode;
  severity: 'error' | 'warning' | 'info';
  label: string;
}

export interface ModelOverviewChannelRef {
  id: number;
  name: string;
  type: string;
  active: boolean;
  upstreamModel: string | null;
  source: 'channel' | 'spec_route';
}

export interface ModelOverviewPricing {
  status: 'configured' | 'inherited' | 'missing';
  ruleId: number | null;
  modelPattern: string | null;
  billingType: 'per_call' | 'per_token' | 'per_second' | 'per_character' | null;
  inputPrice: number | null;
  outputPrice: number | null;
  extraParams: Record<string, any>;
}

export interface ModelOverviewSpecSummary {
  exists: boolean;
  enabled: boolean;
  kind: 'image' | 'video' | null;
  resolutions: string[];
  ratios: string[];
  maxImages: number | null;
  maxVideos: number | null;
  maxAudios: number | null;
  durationLabel: string | null;
  routeCount: number;
}

export interface ModelOverviewTierAccess {
  tierId: number;
  name: string;
  displayName: string;
  allowed: boolean;
}

export interface ModelOverviewSuccessRate24h {
  total: number;
  succeeded: number;
  failed: number;
  rate: number | null;
}

export interface ModelOverviewItem {
  id: number;
  modelId: string;
  displayName: string;
  provider: string;
  description: string;
  capabilities: string[];
  primaryKind: 'video' | 'image' | 'text' | 'tts' | 'music' | 'other';
  isActive: boolean;
  readiness: ModelReadinessStatus;
  issues: ModelReadinessIssue[];
  channels: ModelOverviewChannelRef[];
  activeChannelCount: number;
  pricing: ModelOverviewPricing;
  spec: ModelOverviewSpecSummary;
  tiers: ModelOverviewTierAccess[];
  authorizedTierCount: number;
  freeTierAllowed: boolean;
  successRate24h: ModelOverviewSuccessRate24h;
}

export interface ModelOverviewSummary {
  total: number;
  ready: number;
  warning: number;
  blocked: number;
  disabled: number;
  missingChannel: number;
  missingPrice: number;
  missingTier: number;
}

export interface ModelOverviewResponse {
  checkedAt: string;
  summary: ModelOverviewSummary;
  tiers: Array<{ id: number; name: string; displayName: string; sortOrder: number }>;
  items: ModelOverviewItem[];
}
