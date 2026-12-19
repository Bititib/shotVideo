export type SkillCategory =
  | 'video'
  | 'image'
  | 'comic'
  | 'copywriting'
  | 'tts'
  | 'reconstruction'
  | 'canvas';

export type SkillVisibility = 'private' | 'public';
export type SkillReviewStatus = 'approved' | 'hidden' | 'rejected';

export interface SkillVariable {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select';
  placeholder?: string;
  defaultValue?: string;
  options?: string[];
  required?: boolean;
}

export interface SkillParams {
  aspectRatio?: string;
  duration?: number;
  resolution?: string;
  voiceId?: string;
  [key: string]: string | number | boolean | undefined;
}

export interface SkillRecord {
  id: string;
  name: string;
  command: string;
  description: string;
  category: SkillCategory;
  modelId?: string;
  promptTemplate: string;
  skillMarkdown: string;
  params: SkillParams;
  variables: SkillVariable[];
  coverUrl: string;
  referenceUrls: string[];
  tags: string[];
  visibility: SkillVisibility;
  reviewStatus: SkillReviewStatus;
  isFeatured: boolean;
  builtin: boolean;
  authorId: number | null;
  authorName: string;
  usageCount: number;
  createdAt?: string;
  updatedAt?: string;
}

export const SKILL_CATEGORIES: Array<{
  id: SkillCategory;
  label: string;
  route: string;
  supportsModel: boolean;
  supportsRatio: boolean;
}> = [
  { id: 'video', label: '视频生成', route: '/app/video', supportsModel: true, supportsRatio: true },
  { id: 'image', label: '图片生成', route: '/app/image-gen', supportsModel: true, supportsRatio: true },
  { id: 'comic', label: 'AI 漫剧', route: '/app/comic-drama', supportsModel: false, supportsRatio: true },
  { id: 'copywriting', label: '电商文案', route: '/app/copywriting', supportsModel: true, supportsRatio: false },
  { id: 'tts', label: '语音合成', route: '/app/tts', supportsModel: true, supportsRatio: false },
  { id: 'reconstruction', label: '一键复刻', route: '/app/video-reconstruction', supportsModel: false, supportsRatio: true },
  { id: 'canvas', label: '无限画布', route: '/app/canvas', supportsModel: false, supportsRatio: false },
];

export function isValidSkillCategory(value: unknown): value is SkillCategory {
  return typeof value === 'string' && SKILL_CATEGORIES.some((item) => item.id === value);
}

export function getSkillCategoryMeta(category: SkillCategory) {
  return SKILL_CATEGORIES.find((item) => item.id === category) || SKILL_CATEGORIES[0];
}

export function normalizeSkillCommand(raw: string, fallbackName: string): string {
  const base = (raw || fallbackName || 'custom-skill')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\w\u4e00-\u9fa5-]/g, '')
    .toLowerCase();
  return `/${base || 'custom-skill'}`;
}

/** Extract unique {{variable_name}} placeholders from prompt template or SKILL.md */
export function extractTemplateVariableKeys(text: string): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const regex = /\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5-]+)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const key = match[1].trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/** Interpolate {{key}} placeholders with user-provided values or variable defaults */
export function renderSkillPrompt(
  template: string,
  values: Record<string, string>,
  variables: SkillVariable[] = [],
): string {
  const defaults = new Map<string, string>();
  for (const variable of variables) {
    if (variable.defaultValue !== undefined) {
      defaults.set(variable.key, variable.defaultValue);
    }
  }
  return template.replace(/\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5-]+)\s*\}\}/g, (_full, rawKey: string) => {
    const key = rawKey.trim();
    const provided = values[key];
    if (provided !== undefined && provided.trim() !== '') return provided.trim();
    const fallback = defaults.get(key);
    if (fallback !== undefined && fallback.trim() !== '') return fallback.trim();
    return `{{${key}}}`;
  });
}

export interface ParsedSkillMarkdown {
  name?: string;
  command?: string;
  description?: string;
  category?: SkillCategory;
  modelId?: string;
  aspectRatio?: string;
  duration?: number;
  resolution?: string;
  tags?: string[];
  promptTemplate: string;
  skillMarkdown: string;
  detectedVariableKeys: string[];
}

/** Parse a SKILL.md document with optional YAML frontmatter (`--- ... ---`) */
export function parseSkillMarkdown(rawMarkdown: string): ParsedSkillMarkdown {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n').trim();
  const result: ParsedSkillMarkdown = {
    promptTemplate: normalized,
    skillMarkdown: normalized,
    detectedVariableKeys: [],
  };

  let body = normalized;
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    body = fmMatch[2].trim();
    for (const line of fmBlock.split('\n')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const value = line.slice(colonIdx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!value) continue;
      if (key === 'name') result.name = value;
      else if (key === 'command') result.command = value;
      else if (key === 'description') result.description = value;
      else if (key === 'category' || key === 'mode') {
        if (isValidSkillCategory(value)) result.category = value;
      } else if (key === 'model' || key === 'model_id' || key === 'modelid') {
        result.modelId = value;
      } else if (key === 'aspect_ratio' || key === 'aspectratio' || key === 'ratio') {
        result.aspectRatio = value;
      } else if (key === 'duration') {
        const num = Number(value);
        if (Number.isFinite(num) && num > 0) result.duration = num;
      } else if (key === 'resolution') {
        result.resolution = value;
      } else if (key === 'tags') {
        result.tags = value
          .replace(/^\[|\]$/g, '')
          .split(/[,，]/)
          .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean);
      }
    }
  }

  // If body has a "## Prompt" or "## 提示词模板" section, extract it as promptTemplate
  const promptSectionMatch = body.match(
    /^##\s*(?:Prompt|提示词(?:模板|配方)?)\s*\n+([\s\S]*?)(?=\n##\s|$)/im,
  );
  result.promptTemplate = promptSectionMatch ? promptSectionMatch[1].trim() : body;
  result.detectedVariableKeys = extractTemplateVariableKeys(`${result.promptTemplate}\n${body}`);
  return result;
}

/** Serialize a SkillRecord into a portable SKILL.md string */
export function exportSkillMarkdown(skill: Pick<
  SkillRecord,
  'name' | 'command' | 'description' | 'category' | 'modelId' | 'params' | 'tags' | 'promptTemplate' | 'skillMarkdown'
>): string {
  if (skill.skillMarkdown && skill.skillMarkdown.trim().startsWith('---')) {
    return skill.skillMarkdown.trim();
  }
  const lines = [
    '---',
    `name: ${skill.name}`,
    `command: ${skill.command}`,
    `category: ${skill.category}`,
  ];
  if (skill.description) lines.push(`description: ${skill.description}`);
  if (skill.modelId) lines.push(`model: ${skill.modelId}`);
  if (skill.params?.aspectRatio) lines.push(`aspect_ratio: ${skill.params.aspectRatio}`);
  if (skill.params?.duration) lines.push(`duration: ${skill.params.duration}`);
  if (skill.params?.resolution) lines.push(`resolution: ${skill.params.resolution}`);
  if (skill.tags?.length) lines.push(`tags: [${skill.tags.join(', ')}]`);
  lines.push('---', '');

  if (skill.skillMarkdown && skill.skillMarkdown.trim()) {
    lines.push(skill.skillMarkdown.trim());
  } else {
    lines.push(`# ${skill.name}`, '');
    if (skill.description) {
      lines.push(skill.description, '');
    }
    lines.push('## 提示词模板', '', skill.promptTemplate);
  }
  return lines.join('\n');
}
