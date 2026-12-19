import crypto from 'crypto';
import { sqlite } from '../db/index.js';

export type ShowcaseCategory = 'ecom' | 'drama' | 'other';
export type ShowcaseMediaType = 'video' | 'image';
export type ShowcaseReviewStatus = 'approved' | 'hidden' | 'rejected';

export interface ShowcaseWorkRecord {
  id: string;
  contentId: number | null;
  userId: number;
  authorName: string;
  title: string;
  mediaType: ShowcaseMediaType;
  mediaUrl: string;
  coverUrl: string;
  category: ShowcaseCategory;
  prompt: string;
  modelId?: string;
  aspectRatio: string;
  allowRemix: boolean;
  reviewStatus: ShowcaseReviewStatus;
  isFeatured: boolean;
  likesCount: number;
  remixCount: number;
  likedByMe: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ShowcaseRow {
  id: string;
  content_id: number | null;
  user_id: number;
  author_name: string;
  title: string;
  media_type: string;
  media_url: string;
  cover_url: string;
  category: string;
  prompt: string;
  model_id: string | null;
  aspect_ratio: string;
  allow_remix: number;
  review_status: string;
  is_featured: number;
  likes_count: number;
  remix_count: number;
  created_at: string;
  updated_at: string;
}

function getUserDisplayName(userId: number): string {
  const row = sqlite
    .prepare('SELECT username, email FROM users WHERE id = ?')
    .get(userId) as { username?: string | null; email?: string | null } | undefined;
  if (row?.username?.trim()) return row.username.trim();
  if (row?.email?.trim()) return row.email.split('@')[0];
  return `创作者#${userId}`;
}

function rowToRecord(row: ShowcaseRow, likedIds?: Set<string>): ShowcaseWorkRecord {
  const allowRemix = Boolean(row.allow_remix);
  return {
    id: row.id,
    contentId: row.content_id ?? null,
    userId: row.user_id,
    authorName: row.author_name || '创作者',
    title: row.title,
    mediaType: row.media_type === 'image' ? 'image' : 'video',
    mediaUrl: row.media_url,
    coverUrl: row.cover_url || row.media_url,
    category: row.category === 'ecom' || row.category === 'drama' ? row.category : 'other',
    prompt: allowRemix ? row.prompt || '' : '',
    modelId: allowRemix ? row.model_id || undefined : undefined,
    aspectRatio: row.aspect_ratio || '16:9',
    allowRemix,
    reviewStatus:
      row.review_status === 'hidden' || row.review_status === 'rejected'
        ? row.review_status
        : 'approved',
    isFeatured: Boolean(row.is_featured),
    likesCount: Number(row.likes_count) || 0,
    remixCount: Number(row.remix_count) || 0,
    likedByMe: likedIds ? likedIds.has(row.id) : false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getLikedSet(userId?: number): Set<string> {
  if (!userId) return new Set();
  const rows = sqlite
    .prepare('SELECT work_id FROM showcase_likes WHERE user_id = ?')
    .all(userId) as Array<{ work_id: string }>;
  return new Set(rows.map((r) => r.work_id));
}

export interface PublishShowcaseInput {
  contentId?: number;
  title?: string;
  mediaType?: ShowcaseMediaType;
  mediaUrl?: string;
  coverUrl?: string;
  category?: ShowcaseCategory;
  prompt?: string;
  modelId?: string;
  aspectRatio?: string;
  allowRemix?: boolean;
}

export const ShowcaseService = {
  listPublic(userId?: number, filters?: { category?: string; limit?: number }): ShowcaseWorkRecord[] {
    const limit = Math.min(Math.max(Number(filters?.limit) || 40, 1), 100);
    const likedIds = getLikedSet(userId);
    const rows =
      filters?.category && filters.category !== 'all'
        ? (sqlite
            .prepare(
              `SELECT * FROM showcase_works
               WHERE review_status = 'approved' AND category = ?
               ORDER BY is_featured DESC, likes_count DESC, created_at DESC
               LIMIT ?`,
            )
            .all(filters.category, limit) as ShowcaseRow[])
        : (sqlite
            .prepare(
              `SELECT * FROM showcase_works
               WHERE review_status = 'approved'
               ORDER BY is_featured DESC, likes_count DESC, created_at DESC
               LIMIT ?`,
            )
            .all(limit) as ShowcaseRow[]);
    return rows.map((row) => rowToRecord(row, likedIds));
  },

  listMine(userId: number): ShowcaseWorkRecord[] {
    const likedIds = getLikedSet(userId);
    const rows = sqlite
      .prepare('SELECT * FROM showcase_works WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as ShowcaseRow[];
    return rows.map((row) => rowToRecord(row, likedIds));
  },

  publish(userId: number, input: PublishShowcaseInput): ShowcaseWorkRecord {
    let mediaUrl = (input.mediaUrl || '').trim();
    let coverUrl = (input.coverUrl || '').trim();
    let mediaType: ShowcaseMediaType = input.mediaType === 'image' ? 'image' : 'video';
    let title = (input.title || '').trim();
    let prompt = (input.prompt || '').trim();
    let modelId = (input.modelId || '').trim() || null;
    let aspectRatio = (input.aspectRatio || '16:9').trim();
    const contentId = Number.isInteger(input.contentId) ? Number(input.contentId) : null;

    if (contentId !== null) {
      const content = sqlite
        .prepare('SELECT * FROM contents WHERE id = ? AND user_id = ?')
        .get(contentId, userId) as any;
      if (!content) {
        throw new Error('未找到对应的生成记录或无权发布');
      }
      if (content.status !== 'completed') {
        throw new Error('仅支持发布已生成完成的成片');
      }
      mediaType = content.type === 'image_gen' ? 'image' : 'video';
      let resultObj: any = null;
      try {
        resultObj = typeof content.result === 'string' ? JSON.parse(content.result) : content.result;
      } catch {
        resultObj = null;
      }
      if (!mediaUrl) {
        mediaUrl =
          resultObj?.videoUrl ||
          resultObj?.url ||
          (Array.isArray(resultObj?.images) ? resultObj.images[0]?.url || resultObj.images[0] : '') ||
          '';
      }
      if (!coverUrl) {
        coverUrl = resultObj?.thumbnailUrl || resultObj?.coverUrl || mediaUrl;
      }
      if (!title) {
        title = (content.title || content.prompt || '社区成片').slice(0, 60);
      }
      if (!prompt) {
        prompt = content.prompt || '';
      }
      if (!modelId && content.model_used) {
        modelId = String(content.model_used);
      }
      if (resultObj?.aspectRatio) {
        aspectRatio = String(resultObj.aspectRatio);
      }
    }

    if (!mediaUrl) {
      throw new Error('缺少可发布的成片地址');
    }
    if (!title) {
      title = '社区创作作品';
    }

    const category: ShowcaseCategory =
      input.category === 'ecom' || input.category === 'drama' ? input.category : 'other';
    const allowRemix = input.allowRemix === false ? 0 : 1;
    const authorName = getUserDisplayName(userId);

    // If same content_id already published by this user, update it cleanly
    if (contentId !== null) {
      const existing = sqlite
        .prepare('SELECT id FROM showcase_works WHERE user_id = ? AND content_id = ?')
        .get(userId, contentId) as { id: string } | undefined;
      if (existing) {
        sqlite
          .prepare(
            `UPDATE showcase_works
             SET title = ?, category = ?, allow_remix = ?, review_status = 'approved', updated_at = datetime('now')
             WHERE id = ?`,
          )
          .run(title, category, allowRemix, existing.id);
        const updated = sqlite.prepare('SELECT * FROM showcase_works WHERE id = ?').get(existing.id) as ShowcaseRow;
        return rowToRecord(updated, getLikedSet(userId));
      }
    }

    const id = `work-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    sqlite
      .prepare(
        `INSERT INTO showcase_works (
          id, content_id, user_id, author_name, title,
          media_type, media_url, cover_url, category,
          prompt, model_id, aspect_ratio, allow_remix,
          review_status, is_featured, likes_count, remix_count
        ) VALUES (
          @id, @content_id, @user_id, @author_name, @title,
          @media_type, @media_url, @cover_url, @category,
          @prompt, @model_id, @aspect_ratio, @allow_remix,
          'approved', 0, 0, 0
        )`,
      )
      .run({
        id,
        content_id: contentId,
        user_id: userId,
        author_name: authorName,
        title,
        media_type: mediaType,
        media_url: mediaUrl,
        cover_url: coverUrl || mediaUrl,
        category,
        prompt,
        model_id: modelId,
        aspect_ratio: aspectRatio,
        allow_remix: allowRemix,
      });

    const created = sqlite.prepare('SELECT * FROM showcase_works WHERE id = ?').get(id) as ShowcaseRow;
    return rowToRecord(created, getLikedSet(userId));
  },

  toggleLike(workId: string, userId: number): { liked: boolean; likesCount: number } {
    const work = sqlite.prepare('SELECT id, likes_count FROM showcase_works WHERE id = ?').get(workId) as
      | { id: string; likes_count: number }
      | undefined;
    if (!work) throw new Error('作品不存在');

    const existing = sqlite
      .prepare('SELECT 1 FROM showcase_likes WHERE work_id = ? AND user_id = ?')
      .get(workId, userId);

    if (existing) {
      sqlite.prepare('DELETE FROM showcase_likes WHERE work_id = ? AND user_id = ?').run(workId, userId);
      sqlite
        .prepare('UPDATE showcase_works SET likes_count = MAX(0, likes_count - 1) WHERE id = ?')
        .run(workId);
      const updated = sqlite.prepare('SELECT likes_count FROM showcase_works WHERE id = ?').get(workId) as {
        likes_count: number;
      };
      return { liked: false, likesCount: updated.likes_count };
    }

    sqlite.prepare('INSERT INTO showcase_likes (work_id, user_id) VALUES (?, ?)').run(workId, userId);
    sqlite.prepare('UPDATE showcase_works SET likes_count = likes_count + 1 WHERE id = ?').run(workId);
    const updated = sqlite.prepare('SELECT likes_count FROM showcase_works WHERE id = ?').get(workId) as {
      likes_count: number;
    };
    return { liked: true, likesCount: updated.likes_count };
  },

  recordRemix(workId: string): void {
    sqlite.prepare('UPDATE showcase_works SET remix_count = remix_count + 1 WHERE id = ?').run(workId);
  },

  delete(workId: string, userId: number, isAdmin = false): void {
    const work = sqlite.prepare('SELECT user_id FROM showcase_works WHERE id = ?').get(workId) as
      | { user_id: number }
      | undefined;
    if (!work) throw new Error('作品不存在');
    if (!isAdmin && work.user_id !== userId) {
      throw new Error('无权下架此作品');
    }
    sqlite.prepare('DELETE FROM showcase_likes WHERE work_id = ?').run(workId);
    sqlite.prepare('DELETE FROM showcase_works WHERE id = ?').run(workId);
  },

  listAllForAdmin(): ShowcaseWorkRecord[] {
    const rows = sqlite
      .prepare('SELECT * FROM showcase_works ORDER BY is_featured DESC, created_at DESC')
      .all() as ShowcaseRow[];
    return rows.map((r) => rowToRecord(r));
  },

  adminModerate(
    workId: string,
    patch: { reviewStatus?: ShowcaseReviewStatus; isFeatured?: boolean },
  ): ShowcaseWorkRecord {
    const existing = sqlite.prepare('SELECT * FROM showcase_works WHERE id = ?').get(workId) as
      | ShowcaseRow
      | undefined;
    if (!existing) throw new Error('作品不存在');
    const reviewStatus = patch.reviewStatus ?? existing.review_status;
    const isFeatured =
      patch.isFeatured !== undefined ? (patch.isFeatured ? 1 : 0) : existing.is_featured;
    sqlite
      .prepare(
        `UPDATE showcase_works SET review_status = ?, is_featured = ?, updated_at = datetime('now') WHERE id = ?`,
      )
      .run(reviewStatus, isFeatured, workId);
    const updated = sqlite.prepare('SELECT * FROM showcase_works WHERE id = ?').get(workId) as ShowcaseRow;
    return rowToRecord(updated);
  },
};
