import crypto from 'crypto';
import { sqlite } from '../db/index.js';
import {
  exportSkillMarkdown,
  isValidSkillCategory,
  normalizeSkillCommand,
  parseSkillMarkdown,
  type SkillCategory,
  type SkillParams,
  type SkillRecord,
  type SkillReviewStatus,
  type SkillVariable,
  type SkillVisibility,
} from '../../shared/skills.js';

interface SkillRow {
  id: string;
  name: string;
  command: string;
  description: string;
  category: string;
  model_id: string | null;
  prompt_template: string;
  skill_markdown: string;
  params_json: string;
  variables_json: string;
  cover_url: string;
  reference_urls_json: string;
  tags_json: string;
  visibility: string;
  review_status: string;
  is_featured: number;
  is_builtin: number;
  author_id: number | null;
  author_name: string;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToRecord(row: SkillRow): SkillRecord {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    description: row.description || '',
    category: isValidSkillCategory(row.category) ? row.category : 'video',
    modelId: row.model_id || undefined,
    promptTemplate: row.prompt_template || '',
    skillMarkdown: row.skill_markdown || '',
    params: safeJsonParse<SkillParams>(row.params_json, {}),
    variables: safeJsonParse<SkillVariable[]>(row.variables_json, []),
    coverUrl: row.cover_url || '/showcase/ecom-skincare.jpg',
    referenceUrls: safeJsonParse<string[]>(row.reference_urls_json, []),
    tags: safeJsonParse<string[]>(row.tags_json, []),
    visibility: row.visibility === 'public' ? 'public' : 'private',
    reviewStatus:
      row.review_status === 'hidden' || row.review_status === 'rejected'
        ? row.review_status
        : 'approved',
    isFeatured: Boolean(row.is_featured),
    builtin: Boolean(row.is_builtin),
    authorId: row.author_id ?? null,
    authorName: row.author_name || '创作者',
    usageCount: Number(row.usage_count) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface UpsertSkillInput {
  name?: string;
  command?: string;
  description?: string;
  category?: SkillCategory;
  modelId?: string | null;
  promptTemplate?: string;
  skillMarkdown?: string;
  params?: SkillParams;
  variables?: SkillVariable[];
  coverUrl?: string;
  referenceUrls?: string[];
  tags?: string[];
  visibility?: SkillVisibility;
}

function normalizeSkillInput(input: UpsertSkillInput) {
  const parsed = input.skillMarkdown ? parseSkillMarkdown(input.skillMarkdown) : null;

  const name = (input.name || parsed?.name || '').trim();
  const category: SkillCategory = isValidSkillCategory(input.category)
    ? input.category
    : parsed?.category || 'video';
  const command = normalizeSkillCommand(input.command || parsed?.command || '', name);
  const description = (input.description ?? parsed?.description ?? '').trim();
  const promptTemplate = (input.promptTemplate ?? parsed?.promptTemplate ?? '').trim();
  const modelId = (input.modelId !== undefined ? input.modelId : parsed?.modelId)?.trim() || null;

  const params: SkillParams = {
    ...(parsed?.aspectRatio ? { aspectRatio: parsed.aspectRatio } : {}),
    ...(parsed?.duration ? { duration: parsed.duration } : {}),
    ...(parsed?.resolution ? { resolution: parsed.resolution } : {}),
    ...(input.params || {}),
  };

  const variables: SkillVariable[] = Array.isArray(input.variables)
    ? input.variables
        .filter((v) => v && typeof v.key === 'string' && v.key.trim())
        .map((v) => ({
          key: v.key.trim(),
          label: (v.label || v.key).trim(),
          type: v.type === 'textarea' || v.type === 'select' ? v.type : 'text',
          placeholder: v.placeholder?.trim() || undefined,
          defaultValue: v.defaultValue?.trim() || undefined,
          options: Array.isArray(v.options) ? v.options.map((o) => String(o).trim()).filter(Boolean) : undefined,
          required: Boolean(v.required),
        }))
    : [];

  const tags: string[] = Array.isArray(input.tags)
    ? input.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
    : parsed?.tags || [];

  const referenceUrls: string[] = Array.isArray(input.referenceUrls)
    ? input.referenceUrls.map((u) => String(u).trim()).filter(Boolean).slice(0, 9)
    : [];

  const coverUrl = (input.coverUrl || referenceUrls[0] || '/showcase/ecom-skincare.jpg').trim();
  const visibility: SkillVisibility = input.visibility === 'public' ? 'public' : 'private';

  const skillMarkdown =
    (input.skillMarkdown || '').trim() ||
    exportSkillMarkdown({
      name: name || '未命名 Skill',
      command,
      description,
      category,
      modelId: modelId || undefined,
      params,
      tags,
      promptTemplate,
      skillMarkdown: '',
    });

  return {
    name,
    command,
    description,
    category,
    modelId,
    promptTemplate,
    skillMarkdown,
    params,
    variables,
    coverUrl,
    referenceUrls,
    tags,
    visibility,
  };
}

function getUserDisplayName(userId: number): string {
  const user = sqlite
    .prepare('SELECT username, email FROM users WHERE id = ?')
    .get(userId) as { username?: string | null; email?: string | null } | undefined;
  if (user?.username?.trim()) return user.username.trim();
  if (user?.email?.trim()) return user.email.split('@')[0];
  return `用户#${userId}`;
}

export const SkillService = {
  listForUser(userId?: number, filters?: { category?: string; q?: string }) {
    const publicRows = sqlite
      .prepare(
        `SELECT * FROM skills
         WHERE visibility = 'public' AND review_status = 'approved'
         ORDER BY is_featured DESC, usage_count DESC, updated_at DESC`,
      )
      .all() as SkillRow[];

    const myRows = userId
      ? (sqlite
          .prepare(
            `SELECT * FROM skills
             WHERE author_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(userId) as SkillRow[])
      : [];

    const matchFilter = (record: SkillRecord) => {
      if (filters?.category && filters.category !== 'all' && record.category !== filters.category) {
        return false;
      }
      if (filters?.q?.trim()) {
        const needle = filters.q.trim().toLowerCase();
        const hay = [
          record.name,
          record.command,
          record.description,
          record.promptTemplate,
          record.authorName,
          ...record.tags,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    };

    return {
      publicSkills: publicRows.map(rowToRecord).filter(matchFilter),
      mySkills: myRows.map(rowToRecord).filter(matchFilter),
    };
  },

  getById(id: string): SkillRecord | null {
    const row = sqlite.prepare('SELECT * FROM skills WHERE id = ?').get(id) as SkillRow | undefined;
    return row ? rowToRecord(row) : null;
  },

  create(userId: number, input: UpsertSkillInput, isAdmin = false): SkillRecord {
    const normalized = normalizeSkillInput(input);
    if (!normalized.name) {
      throw new Error('请填写 Skill 名称');
    }
    if (!normalized.promptTemplate && !normalized.skillMarkdown) {
      throw new Error('请填写提示词模板或 SKILL.md 规则内容');
    }

    const id = `skill-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const authorName = isAdmin ? '灵序官方' : getUserDisplayName(userId);
    const isFeatured = isAdmin && normalized.visibility === 'public' ? 1 : 0;

    sqlite
      .prepare(
        `INSERT INTO skills (
          id, name, command, description, category, model_id,
          prompt_template, skill_markdown, params_json, variables_json,
          cover_url, reference_urls_json, tags_json,
          visibility, review_status, is_featured, is_builtin,
          author_id, author_name, usage_count
        ) VALUES (
          @id, @name, @command, @description, @category, @model_id,
          @prompt_template, @skill_markdown, @params_json, @variables_json,
          @cover_url, @reference_urls_json, @tags_json,
          @visibility, 'approved', @is_featured, 0,
          @author_id, @author_name, 0
        )`,
      )
      .run({
        id,
        name: normalized.name,
        command: normalized.command,
        description: normalized.description,
        category: normalized.category,
        model_id: normalized.modelId,
        prompt_template: normalized.promptTemplate,
        skill_markdown: normalized.skillMarkdown,
        params_json: JSON.stringify(normalized.params),
        variables_json: JSON.stringify(normalized.variables),
        cover_url: normalized.coverUrl,
        reference_urls_json: JSON.stringify(normalized.referenceUrls),
        tags_json: JSON.stringify(normalized.tags),
        visibility: normalized.visibility,
        is_featured: isFeatured,
        author_id: userId,
        author_name: authorName,
      });

    return this.getById(id)!;
  },

  update(id: string, userId: number, input: UpsertSkillInput, isAdmin = false): SkillRecord {
    const existing = this.getById(id);
    if (!existing) throw new Error('Skill 不存在');
    if (!isAdmin && existing.authorId !== userId) {
      throw new Error('无权编辑此 Skill');
    }

    const merged = normalizeSkillInput({
      name: input.name ?? existing.name,
      command: input.command ?? existing.command,
      description: input.description ?? existing.description,
      category: input.category ?? existing.category,
      modelId: input.modelId !== undefined ? input.modelId : existing.modelId,
      promptTemplate: input.promptTemplate ?? existing.promptTemplate,
      skillMarkdown: input.skillMarkdown ?? existing.skillMarkdown,
      params: input.params ?? existing.params,
      variables: input.variables ?? existing.variables,
      coverUrl: input.coverUrl ?? existing.coverUrl,
      referenceUrls: input.referenceUrls ?? existing.referenceUrls,
      tags: input.tags ?? existing.tags,
      visibility: input.visibility ?? existing.visibility,
    });

    if (!merged.name) throw new Error('请填写 Skill 名称');

    sqlite
      .prepare(
        `UPDATE skills SET
          name = @name,
          command = @command,
          description = @description,
          category = @category,
          model_id = @model_id,
          prompt_template = @prompt_template,
          skill_markdown = @skill_markdown,
          params_json = @params_json,
          variables_json = @variables_json,
          cover_url = @cover_url,
          reference_urls_json = @reference_urls_json,
          tags_json = @tags_json,
          visibility = @visibility,
          updated_at = datetime('now')
         WHERE id = @id`,
      )
      .run({
        id,
        name: merged.name,
        command: merged.command,
        description: merged.description,
        category: merged.category,
        model_id: merged.modelId,
        prompt_template: merged.promptTemplate,
        skill_markdown: merged.skillMarkdown,
        params_json: JSON.stringify(merged.params),
        variables_json: JSON.stringify(merged.variables),
        cover_url: merged.coverUrl,
        reference_urls_json: JSON.stringify(merged.referenceUrls),
        tags_json: JSON.stringify(merged.tags),
        visibility: merged.visibility,
      });

    return this.getById(id)!;
  },

  setVisibility(id: string, userId: number, visibility: SkillVisibility, isAdmin = false): SkillRecord {
    const existing = this.getById(id);
    if (!existing) throw new Error('Skill 不存在');
    if (!isAdmin && existing.authorId !== userId) {
      throw new Error('无权修改此 Skill 的发布状态');
    }
    sqlite
      .prepare(`UPDATE skills SET visibility = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(visibility, id);
    return this.getById(id)!;
  },

  fork(id: string, userId: number): SkillRecord {
    const source = this.getById(id);
    if (!source) throw new Error('Skill 不存在');
    if (source.visibility !== 'public' && source.authorId !== userId) {
      throw new Error('无权克隆此 Skill');
    }
    return this.create(
      userId,
      {
        name: `${source.name} (我的副本)`,
        command: source.command,
        description: source.description,
        category: source.category,
        modelId: source.modelId,
        promptTemplate: source.promptTemplate,
        skillMarkdown: source.skillMarkdown,
        params: source.params,
        variables: source.variables,
        coverUrl: source.coverUrl,
        referenceUrls: source.referenceUrls,
        tags: source.tags,
        visibility: 'private',
      },
      false,
    );
  },

  delete(id: string, userId: number, isAdmin = false): void {
    const existing = this.getById(id);
    if (!existing) throw new Error('Skill 不存在');
    if (existing.builtin && !isAdmin) {
      throw new Error('官方内置 Skill 不可删除');
    }
    if (!isAdmin && existing.authorId !== userId) {
      throw new Error('无权删除此 Skill');
    }
    sqlite.prepare('DELETE FROM skills WHERE id = ?').run(id);
  },

  incrementUsage(id: string): void {
    sqlite.prepare('UPDATE skills SET usage_count = usage_count + 1 WHERE id = ?').run(id);
  },

  listAllForAdmin(filters?: { category?: string; reviewStatus?: string; q?: string }): SkillRecord[] {
    const rows = sqlite
      .prepare(`SELECT * FROM skills ORDER BY is_featured DESC, updated_at DESC`)
      .all() as SkillRow[];
    return rows
      .map(rowToRecord)
      .filter((record) => {
        if (filters?.category && filters.category !== 'all' && record.category !== filters.category) {
          return false;
        }
        if (filters?.reviewStatus && filters.reviewStatus !== 'all' && record.reviewStatus !== filters.reviewStatus) {
          return false;
        }
        if (filters?.q?.trim()) {
          const needle = filters.q.trim().toLowerCase();
          const hay = `${record.name} ${record.command} ${record.authorName} ${record.description}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });
  },

  adminModerate(
    id: string,
    patch: { reviewStatus?: SkillReviewStatus; isFeatured?: boolean; visibility?: SkillVisibility },
  ): SkillRecord {
    const existing = this.getById(id);
    if (!existing) throw new Error('Skill 不存在');

    const reviewStatus = patch.reviewStatus ?? existing.reviewStatus;
    const isFeatured = patch.isFeatured !== undefined ? (patch.isFeatured ? 1 : 0) : existing.isFeatured ? 1 : 0;
    const visibility = patch.visibility ?? existing.visibility;

    sqlite
      .prepare(
        `UPDATE skills SET review_status = ?, is_featured = ?, visibility = ?, updated_at = datetime('now') WHERE id = ?`,
      )
      .run(reviewStatus, isFeatured, visibility, id);

    return this.getById(id)!;
  },
};
