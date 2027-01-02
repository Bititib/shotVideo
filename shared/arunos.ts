export const ARUNOS_CHANNEL_TYPE = 'arunos' as const;
export const ARUNOS_BASE_URL = 'https://a.arunos.com';
export const ARUNOS_GPT63_ASTRA_MODEL_ID = 'gpt-6.3-astra';
export const ARUNOS_GPT63_ASTRA_DISPLAY_NAME = 'GPT-6.3 Astra';
export const ARUNOS_DEFAULT_SYNC_MODELS = [ARUNOS_GPT63_ASTRA_MODEL_ID] as const;

export const ARUNOS_GPT63_ASTRA_CONTEXT_WINDOW = 1_050_000;
export const ARUNOS_GPT63_ASTRA_MAX_INPUT_TOKENS = 922_000;
export const ARUNOS_GPT63_ASTRA_MAX_OUTPUT_TOKENS = 128_000;
export const ARUNOS_MAX_CONFIGURABLE_OUTPUT_TOKENS = 1_000_000;

export const ARUNOS_GPT63_ASTRA_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const ARUNOS_GPT_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export const ARUNOS_GENERAL_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ArunosReasoningEffort = typeof ARUNOS_GENERAL_REASONING_EFFORTS[number];

export const ARUNOS_REASONING_EFFORT_LABELS: Record<ArunosReasoningEffort, string> = {
  none: '关闭 (none)',
  minimal: '极低 (minimal)',
  low: '低 (low)',
  medium: '中 (medium)',
  high: '高 (high)',
  xhigh: '超高 (xhigh)',
  max: '极限 (max)',
};

export interface ArunosModelConfig {
  maxOutputTokens: number;
  imageInput: boolean;
  reasoningEfforts: ArunosReasoningEffort[];
  defaultReasoningEffort?: ArunosReasoningEffort | '';
}

/** Documented upstream cost reference only; never auto-applied as website sale price. */
export const ARUNOS_GPT63_ASTRA_REFERENCE_PRICING = {
  inputCnyPerMillion: 1.2,
  cachedInputCnyPerMillion: 0.07,
  outputCnyPerMillion: 6.0,
  longContextThresholdTokens: 272_000,
  checkedAt: '2027-01-02',
  source: 'https://a.arunos.com/docs/astra',
} as const;

export function isArunosGpt63AstraModel(modelId: string | null | undefined): boolean {
  return String(modelId || '').trim().toLowerCase() === ARUNOS_GPT63_ASTRA_MODEL_ID;
}

export function arunosMaxOutputTokens(upstreamModel: string | null | undefined): number {
  return isArunosGpt63AstraModel(upstreamModel) ? ARUNOS_GPT63_ASTRA_MAX_OUTPUT_TOKENS : 65_536;
}

export function arunosAllowedReasoningEfforts(upstreamModel: string | null | undefined): readonly ArunosReasoningEffort[] {
  const lower = String(upstreamModel || '').trim().toLowerCase();
  if (lower === ARUNOS_GPT63_ASTRA_MODEL_ID) return ARUNOS_GPT63_ASTRA_REASONING_EFFORTS;
  if (/^gpt-6(?:\.|$|-)/i.test(lower)) return ARUNOS_GPT_REASONING_EFFORTS;
  return ARUNOS_GENERAL_REASONING_EFFORTS;
}

export function arunosSupportsImageInput(upstreamModel: string | null | undefined): boolean {
  const lower = String(upstreamModel || '').trim().toLowerCase();
  return lower === ARUNOS_GPT63_ASTRA_MODEL_ID || /^gpt-6(?:\.|$|-)|^gemini-/i.test(lower);
}

export function arunosDisplayName(upstreamModel: string): string {
  const trimmed = upstreamModel.trim();
  return isArunosGpt63AstraModel(trimmed) ? ARUNOS_GPT63_ASTRA_DISPLAY_NAME : trimmed;
}

export function arunosDefaultModelConfig(
  upstreamModel: string | null | undefined,
  meta?: { maxOutputTokens?: number },
): ArunosModelConfig {
  const metaOutput = meta?.maxOutputTokens;
  const maxOutputTokens = Number.isSafeInteger(metaOutput) && metaOutput! >= 1 && metaOutput! <= ARUNOS_MAX_CONFIGURABLE_OUTPUT_TOKENS
    ? metaOutput!
    : arunosMaxOutputTokens(upstreamModel);
  return {
    maxOutputTokens,
    imageInput: arunosSupportsImageInput(upstreamModel),
    reasoningEfforts: [...arunosAllowedReasoningEfforts(upstreamModel)],
    defaultReasoningEffort: '',
  };
}

export function validateArunosModelConfig(value: unknown): ArunosModelConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Arunos 模型参数配置格式无效');
  }
  const raw = value as Record<string, unknown>;
  const maxOutputTokens = Number(raw.maxOutputTokens);
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > ARUNOS_MAX_CONFIGURABLE_OUTPUT_TOKENS) {
    throw new Error(`Arunos 最大输出 Tokens 须为 1 至 ${ARUNOS_MAX_CONFIGURABLE_OUTPUT_TOKENS} 的整数`);
  }
  if (typeof raw.imageInput !== 'boolean') {
    throw new Error('Arunos 是否支持看图须为布尔值');
  }
  if (!Array.isArray(raw.reasoningEfforts)) {
    throw new Error('Arunos 推理强度选项须为数组');
  }
  const allowedSet = new Set<string>(ARUNOS_GENERAL_REASONING_EFFORTS);
  const efforts: ArunosReasoningEffort[] = [];
  for (const item of raw.reasoningEfforts) {
    if (typeof item !== 'string' || !allowedSet.has(item)) {
      throw new Error(`Arunos 推理强度选项无效：${String(item)}`);
    }
    if (!efforts.includes(item as ArunosReasoningEffort)) {
      efforts.push(item as ArunosReasoningEffort);
    }
  }
  const rawDefault = raw.defaultReasoningEffort === undefined || raw.defaultReasoningEffort === null
    ? ''
    : raw.defaultReasoningEffort;
  if (typeof rawDefault !== 'string') {
    throw new Error('Arunos 默认推理强度须为字符串');
  }
  const trimmedDefault = rawDefault.trim() as ArunosReasoningEffort | '';
  if (trimmedDefault && !efforts.includes(trimmedDefault)) {
    throw new Error('Arunos 站内默认推理强度须在已勾选的允许推理强度列表中');
  }
  return {
    maxOutputTokens,
    imageInput: raw.imageInput,
    reasoningEfforts: efforts,
    defaultReasoningEffort: trimmedDefault,
  };
}
