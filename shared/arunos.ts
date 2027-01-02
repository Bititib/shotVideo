export const ARUNOS_CHANNEL_TYPE = 'arunos' as const;
export const ARUNOS_BASE_URL = 'https://a.arunos.com';
export const ARUNOS_GPT63_ASTRA_MODEL_ID = 'gpt-6.3-astra';
export const ARUNOS_GPT63_ASTRA_DISPLAY_NAME = 'GPT-6.3 Astra';
export const ARUNOS_DEFAULT_SYNC_MODELS = [ARUNOS_GPT63_ASTRA_MODEL_ID] as const;

export const ARUNOS_GPT63_ASTRA_CONTEXT_WINDOW = 1_050_000;
export const ARUNOS_GPT63_ASTRA_MAX_INPUT_TOKENS = 922_000;
export const ARUNOS_GPT63_ASTRA_MAX_OUTPUT_TOKENS = 128_000;

export const ARUNOS_GPT63_ASTRA_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const ARUNOS_GPT_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export const ARUNOS_GENERAL_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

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

export function arunosAllowedReasoningEfforts(upstreamModel: string | null | undefined): readonly string[] {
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
