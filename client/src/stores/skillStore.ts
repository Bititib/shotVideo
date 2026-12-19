import { create } from 'zustand';
import {
  exportSkillMarkdown,
  normalizeSkillCommand,
  type SkillCategory,
  type SkillRecord,
  type SkillVisibility,
} from '../../../shared/skills';
import { skillsApi, type SaveSkillPayload } from '../api/skills';

export type SkillTargetMode = 'video' | 'image';

/** Unified Skill type used across ExploreHubPage, SkillsPage, and AdminSkillsPage */
export interface UserSkill extends SkillRecord {
  /** Backward-compatible convenience field for home composer video/image toggle */
  mode: SkillTargetMode;
  aspectRatio: string;
  referenceUrl?: string;
}

const STORAGE_KEY = 'lx_custom_skills_v1';

export function toUserSkill(record: SkillRecord): UserSkill {
  return {
    ...record,
    mode: record.category === 'image' ? 'image' : 'video',
    aspectRatio: record.params?.aspectRatio || '16:9',
    referenceUrl: record.referenceUrls?.[0] || record.coverUrl,
  };
}

export const BUILTIN_SKILLS: UserSkill[] = [
  toUserSkill({
    id: 'builtin-amz-scene',
    name: '白底转欧美实景',
    command: '/amz-scene',
    description: '保持商品瓶身与标签细节一致，一键替换欧美高级电商实景主图',
    category: 'image',
    promptTemplate:
      '保持参考图中{{商品名称}}瓶身与标签细节完全一致，置于{{摆放场景}}，清晨柔和侧逆光穿过窗纱，极简高级电商主图质感',
    skillMarkdown: '',
    params: { aspectRatio: '3:4' },
    variables: [
      { key: '商品名称', label: '商品名称', type: 'text', defaultValue: '护肤精华液', placeholder: '如：维C精华瓶 / 蓝牙耳机' },
      { key: '摆放场景', label: '目标场景', type: 'select', defaultValue: '北欧大理石洗漱台面', options: ['北欧大理石洗漱台面', '法式原木梳妆台', '阳光客厅胡桃木茶几', '极简微水泥展台'] },
    ],
    coverUrl: '/showcase/ecom-skincare.jpg',
    referenceUrls: ['/showcase/ecom-skincare.jpg'],
    tags: ['电商', '主图', '换背景'],
    visibility: 'public',
    reviewStatus: 'approved',
    isFeatured: true,
    builtin: true,
    authorId: null,
    authorName: '灵序官方',
    usageCount: 0,
  }),
  toUserSkill({
    id: 'builtin-beauty-hook',
    name: '美妆 3 秒流体钩子',
    command: '/beauty-hook',
    description: '带货短视频黄金前 3 秒商业质感大片开场运镜配方',
    category: 'video',
    promptTemplate:
      '保持 @图1 {{产品描述}}外观一致，{{光影氛围}}掠过黑曜石水面泛起慢动作涟漪，微距推镜特写，商业广告大片质感',
    skillMarkdown: '',
    params: { aspectRatio: '16:9', duration: 5 },
    variables: [
      { key: '产品描述', label: '产品名称/形态', type: 'text', defaultValue: '高定香水瓶', placeholder: '如：高定香水瓶 / 金色面霜罐' },
      { key: '光影氛围', label: '光影风格', type: 'select', defaultValue: '落日琥珀金光', options: ['落日琥珀金光', '冷冽月光银辉', '清晨柔白自然光', '赛博霓虹粉紫光'] },
    ],
    coverUrl: '/showcase/ecom-perfume.jpg',
    referenceUrls: ['/showcase/ecom-perfume.jpg'],
    tags: ['带货', '广告大片', '流体'],
    visibility: 'public',
    reviewStatus: 'approved',
    isFeatured: true,
    builtin: true,
    authorId: null,
    authorName: '灵序官方',
    usageCount: 0,
  }),
  toUserSkill({
    id: 'builtin-drama-lock',
    name: '漫剧主角锁脸预设',
    command: '/drama-lock',
    description: '漫剧连续镜头中锁定主角五官与服装一致性的电影感运镜配方',
    category: 'video',
    promptTemplate:
      '保持 @图1 主角面部五官与服装一致，{{情绪动作}}，{{环境氛围}}，镜头轻柔环绕推进，电影级浅景深情绪特写',
    skillMarkdown: '',
    params: { aspectRatio: '16:9', duration: 5 },
    variables: [
      { key: '情绪动作', label: '角色情绪与动作', type: 'text', defaultValue: '微微抬头望向远处，眼神坚定' },
      { key: '环境氛围', label: '场景与光影', type: 'text', defaultValue: '黄昏雨巷暖光逆光发丝细节' },
    ],
    coverUrl: '/comic-styles/3d-fantasy-v1.webp',
    referenceUrls: ['/comic-styles/3d-fantasy-v1.webp'],
    tags: ['漫剧', '角色一致', '电影感'],
    visibility: 'public',
    reviewStatus: 'approved',
    isFeatured: true,
    builtin: true,
    authorId: null,
    authorName: '灵序官方',
    usageCount: 0,
  }),
  toUserSkill({
    id: 'builtin-comic-noir',
    name: '高对比美漫分镜',
    command: '/comic-noir',
    description: '强戏剧光影、冷暖撞色与清晰墨线的美式视觉小说分镜配方',
    category: 'image',
    promptTemplate:
      '高对比度美式视觉小说插画风格，描绘{{画面主体}}，戏剧化硬光与冷暖撞色阴影，张力构图，清晰墨线与颗粒质感',
    skillMarkdown: '',
    params: { aspectRatio: '16:9' },
    variables: [
      { key: '画面主体', label: '画面主体与情节', type: 'textarea', defaultValue: '雨夜天台披着风衣的侦探背影，远景城市霓虹闪烁' },
    ],
    coverUrl: '/comic-styles/graphic-comic-v1.webp',
    referenceUrls: ['/comic-styles/graphic-comic-v1.webp'],
    tags: ['分镜', '美漫', '插画'],
    visibility: 'public',
    reviewStatus: 'approved',
    isFeatured: true,
    builtin: true,
    authorId: null,
    authorName: '灵序官方',
    usageCount: 0,
  }),
];

function loadLocalSkills(): UserSkill[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item: any) =>
      toUserSkill({
        id: item.id || `local-${Date.now()}`,
        name: item.name || '未命名 Skill',
        command: item.command || '/custom',
        description: item.description || '',
        category: (item.category || item.mode || 'video') as SkillCategory,
        modelId: item.modelId,
        promptTemplate: item.promptTemplate || '',
        skillMarkdown: item.skillMarkdown || '',
        params: item.params || { aspectRatio: item.aspectRatio || '16:9' },
        variables: Array.isArray(item.variables) ? item.variables : [],
        coverUrl: item.coverUrl || '/showcase/ecom-skincare.jpg',
        referenceUrls: Array.isArray(item.referenceUrls)
          ? item.referenceUrls
          : item.referenceUrl
            ? [item.referenceUrl]
            : [],
        tags: Array.isArray(item.tags) ? item.tags : [],
        visibility: item.visibility === 'public' ? 'public' : 'private',
        reviewStatus: 'approved',
        isFeatured: false,
        builtin: false,
        authorId: item.authorId ?? null,
        authorName: item.authorName || '本地草稿',
        usageCount: Number(item.usageCount) || 0,
      }),
    );
  } catch {
    return [];
  }
}

function persistLocalSkills(skills: UserSkill[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(skills));
  } catch {
    // ignore quota errors
  }
}

interface LegacyAddSkillInput {
  name: string;
  command: string;
  mode: SkillTargetMode;
  promptTemplate: string;
  aspectRatio: string;
  coverUrl: string;
  referenceUrl?: string;
}

interface SkillState {
  publicSkills: UserSkill[];
  customSkills: UserSkill[];
  activeSkill: UserSkill | null;
  loading: boolean;
  loadedFromServer: boolean;
  mountSkill: (skill: UserSkill | null) => void;
  fetchSkills: () => Promise<void>;
  createSkill: (payload: SaveSkillPayload, authenticated: boolean) => Promise<UserSkill>;
  updateSkill: (id: string, payload: Partial<SaveSkillPayload>, authenticated: boolean) => Promise<UserSkill>;
  togglePublish: (id: string, visibility: SkillVisibility) => Promise<UserSkill>;
  forkSkill: (id: string) => Promise<UserSkill>;
  deleteSkill: (id: string, authenticated: boolean) => Promise<void>;
  recordUse: (id: string) => void;
  /** Legacy local helpers kept for backward compatibility */
  addCustomSkill: (input: LegacyAddSkillInput) => UserSkill;
  removeCustomSkill: (id: string) => void;
}

export const useSkillStore = create<SkillState>((set, get) => ({
  publicSkills: BUILTIN_SKILLS,
  customSkills: loadLocalSkills(),
  activeSkill: null,
  loading: false,
  loadedFromServer: false,

  mountSkill: (skill) => set({ activeSkill: skill }),

  fetchSkills: async () => {
    set({ loading: true });
    try {
      const data = await skillsApi.list();
      const serverPublic = (data.publicSkills || []).map(toUserSkill);
      const serverMine = (data.mySkills || []).map(toUserSkill);
      const localDrafts = loadLocalSkills().filter((item) => item.id.startsWith('custom-'));
      set({
        publicSkills: serverPublic.length > 0 ? serverPublic : BUILTIN_SKILLS,
        customSkills: [...serverMine, ...localDrafts],
        loading: false,
        loadedFromServer: true,
      });
    } catch {
      set({ loading: false });
    }
  },

  createSkill: async (payload, authenticated) => {
    if (authenticated) {
      try {
        const { skill } = await skillsApi.create(payload);
        const mapped = toUserSkill(skill);
        set((state) => ({
          customSkills: [mapped, ...state.customSkills.filter((s) => s.id !== mapped.id)],
          publicSkills:
            mapped.visibility === 'public'
              ? [mapped, ...state.publicSkills.filter((s) => s.id !== mapped.id)]
              : state.publicSkills,
        }));
        return mapped;
      } catch (err) {
        if (payload.visibility === 'public') throw err;
        // Private draft offline fallback
      }
    }

    // Fallback to local draft when not logged in
    const command = normalizeSkillCommand(payload.command || '', payload.name);
    const localSkill = toUserSkill({
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: payload.name.trim(),
      command,
      description: payload.description?.trim() || '',
      category: payload.category,
      modelId: payload.modelId || undefined,
      promptTemplate: payload.promptTemplate.trim(),
      skillMarkdown:
        payload.skillMarkdown?.trim() ||
        exportSkillMarkdown({
          name: payload.name.trim(),
          command,
          description: payload.description?.trim() || '',
          category: payload.category,
          modelId: payload.modelId || undefined,
          params: payload.params || {},
          tags: payload.tags || [],
          promptTemplate: payload.promptTemplate.trim(),
          skillMarkdown: '',
        }),
      params: payload.params || { aspectRatio: '16:9' },
      variables: payload.variables || [],
      coverUrl: payload.coverUrl || payload.referenceUrls?.[0] || '/showcase/ecom-skincare.jpg',
      referenceUrls: payload.referenceUrls || [],
      tags: payload.tags || [],
      visibility: 'private',
      reviewStatus: 'approved',
      isFeatured: false,
      builtin: false,
      authorId: null,
      authorName: '本地草稿',
      usageCount: 0,
    });
    const nextLocal = [localSkill, ...loadLocalSkills()];
    persistLocalSkills(nextLocal);
    set((state) => ({
      customSkills: [localSkill, ...state.customSkills],
    }));
    return localSkill;
  },

  updateSkill: async (id, payload, authenticated) => {
    if (authenticated && !id.startsWith('custom-')) {
      const { skill } = await skillsApi.update(id, payload);
      const mapped = toUserSkill(skill);
      set((state) => ({
        customSkills: state.customSkills.map((s) => (s.id === id ? mapped : s)),
        publicSkills:
          mapped.visibility === 'public'
            ? [mapped, ...state.publicSkills.filter((s) => s.id !== id)]
            : state.publicSkills.filter((s) => s.id !== id),
        activeSkill: state.activeSkill?.id === id ? mapped : state.activeSkill,
      }));
      return mapped;
    }

    const existing = get().customSkills.find((s) => s.id === id);
    if (!existing) throw new Error('Skill 不存在');
    const updated = toUserSkill({
      ...existing,
      ...payload,
      modelId: payload.modelId === null ? undefined : (payload.modelId ?? existing.modelId),
      command: normalizeSkillCommand(payload.command ?? existing.command, payload.name ?? existing.name),
      params: payload.params ?? existing.params,
      variables: payload.variables ?? existing.variables,
      referenceUrls: payload.referenceUrls ?? existing.referenceUrls,
      tags: payload.tags ?? existing.tags,
    });
    const nextLocal = loadLocalSkills().map((s) => (s.id === id ? updated : s));
    persistLocalSkills(nextLocal);
    set((state) => ({
      customSkills: state.customSkills.map((s) => (s.id === id ? updated : s)),
      activeSkill: state.activeSkill?.id === id ? updated : state.activeSkill,
    }));
    return updated;
  },

  togglePublish: async (id, visibility) => {
    const { skill } = await skillsApi.publish(id, visibility);
    const mapped = toUserSkill(skill);
    set((state) => ({
      customSkills: state.customSkills.map((s) => (s.id === id ? mapped : s)),
      publicSkills:
        mapped.visibility === 'public'
          ? [mapped, ...state.publicSkills.filter((s) => s.id !== id)]
          : state.publicSkills.filter((s) => s.id !== id),
    }));
    return mapped;
  },

  forkSkill: async (id) => {
    const { skill } = await skillsApi.fork(id);
    const mapped = toUserSkill(skill);
    set((state) => ({
      customSkills: [mapped, ...state.customSkills.filter((s) => s.id !== mapped.id)],
    }));
    return mapped;
  },

  deleteSkill: async (id, authenticated) => {
    if (authenticated && !id.startsWith('custom-')) {
      await skillsApi.remove(id);
    } else {
      const nextLocal = loadLocalSkills().filter((item) => item.id !== id);
      persistLocalSkills(nextLocal);
    }
    set((state) => ({
      customSkills: state.customSkills.filter((item) => item.id !== id),
      publicSkills: state.publicSkills.filter((item) => item.id !== id),
      activeSkill: state.activeSkill?.id === id ? null : state.activeSkill,
    }));
  },

  recordUse: (id) => {
    if (!id.startsWith('custom-')) {
      void skillsApi.recordUse(id);
    }
    set((state) => ({
      publicSkills: state.publicSkills.map((s) => (s.id === id ? { ...s, usageCount: s.usageCount + 1 } : s)),
      customSkills: state.customSkills.map((s) => (s.id === id ? { ...s, usageCount: s.usageCount + 1 } : s)),
    }));
  },

  addCustomSkill: (input) => {
    const command = normalizeSkillCommand(input.command, input.name);
    const created = toUserSkill({
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: input.name,
      command,
      description: '',
      category: input.mode,
      promptTemplate: input.promptTemplate,
      skillMarkdown: '',
      params: { aspectRatio: input.aspectRatio },
      variables: [],
      coverUrl: input.coverUrl,
      referenceUrls: input.referenceUrl ? [input.referenceUrl] : [input.coverUrl],
      tags: [],
      visibility: 'private',
      reviewStatus: 'approved',
      isFeatured: false,
      builtin: false,
      authorId: null,
      authorName: '本地草稿',
      usageCount: 0,
    });
    const nextLocal = [created, ...loadLocalSkills()];
    persistLocalSkills(nextLocal);
    set((state) => ({ customSkills: [created, ...state.customSkills] }));
    return created;
  },

  removeCustomSkill: (id) => {
    const nextLocal = loadLocalSkills().filter((item) => item.id !== id);
    persistLocalSkills(nextLocal);
    set((state) => ({
      customSkills: state.customSkills.filter((item) => item.id !== id),
      activeSkill: state.activeSkill?.id === id ? null : state.activeSkill,
    }));
  },
}));
