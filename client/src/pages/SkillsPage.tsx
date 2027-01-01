import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Copy,
  Download,
  Edit3,
  FileCode2,
  Globe,
  Lock,
  Play,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  SKILL_CATEGORIES,
  exportSkillMarkdown,
  extractTemplateVariableKeys,
  getSkillCategoryMeta,
  parseSkillMarkdown,
  renderSkillPrompt,
  type SkillCategory,
  type SkillVariable,
  type SkillVisibility,
} from '../../../shared/skills';
import { useSkillStore, type UserSkill } from '../stores/skillStore';
import { useAuthStore } from '../stores/authStore';
import { saveStudioHandoff } from '../utils/studioHandoff';
import { fetchVideoModels, getCachedVideoModels } from '../api/video';
import { fetchImageModels, getCachedImageModels } from '../api/imageGen';
import { useReferenceFiles } from './useReferenceFiles';
import { analysisApi, getCachedAnalysisModels, getCachedTtsModels } from '../api/analysis';

const DEFAULT_COVERS = [
  '/showcase/ecom-skincare.jpg',
  '/showcase/ecom-perfume.jpg',
  '/showcase/ecom-coffee.jpg',
  '/comic-styles/3d-fantasy-v1.webp',
  '/comic-styles/semi-real-v1.webp',
  '/comic-styles/graphic-comic-v1.webp',
];

const ASPECT_RATIO_PRESETS = ['16:9', '9:16', '3:4', '4:3', '1:1', '21:9'];

interface ModelOption {
  id: string;
  name: string;
}

export default function SkillsPage() {
  const navigate = useNavigate();
  const { user, isAuthenticated, openLoginModal } = useAuthStore();
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin';
  const {
    publicSkills,
    customSkills,
    loading,
    fetchSkills,
    mountSkill,
    createSkill,
    updateSkill,
    togglePublish,
    forkSkill,
    deleteSkill,
    recordUse,
  } = useSkillStore();

  const [activeTab, setActiveTab] = useState<'plaza' | 'mine'>('plaza');
  const [categoryFilter, setCategoryFilter] = useState<'all' | SkillCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [notice, setNotice] = useState('');

  // Dynamic model options fetched from real backend endpoints
  const [modelsByCategory, setModelsByCategory] = useState<Partial<Record<SkillCategory, ModelOption[]>>>(() => ({
    video: (getCachedVideoModels() || []).map((m) => ({ id: m.id, name: m.name || m.id })),
    image: (getCachedImageModels() || []).map((m) => ({ id: m.id, name: m.name || m.id })),
    tts: (getCachedTtsModels() || []).map((m) => ({ id: m.modelId, name: m.displayName || m.modelId })),
    copywriting: (getCachedAnalysisModels() || []).map((m) => ({ id: m.modelId, name: m.displayName || m.modelId })),
  }));

  // Editor Modal State (Create or Edit)
  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<'visual' | 'markdown'>('visual');
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState('');

  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<SkillCategory>('video');
  const [modelId, setModelId] = useState('');
  const [aspectRatio, setAspectRatio] = useState('16:9');
  const [duration, setDuration] = useState<string>('5');
  const [resolution, setResolution] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [promptTemplate, setPromptTemplate] = useState('');
  const [skillMarkdown, setSkillMarkdown] = useState('');
  const [variables, setVariables] = useState<SkillVariable[]>([]);
  const [coverUrl, setCoverUrl] = useState(DEFAULT_COVERS[0]);
  const [referenceUrls, setReferenceUrls] = useState<string[]>([DEFAULT_COVERS[0]]);
  const [visibility, setVisibility] = useState<SkillVisibility>('private');

  const imageInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const readImages = useReferenceFiles();
  const latestReferences = useRef(referenceUrls);
  latestReferences.current = referenceUrls;
  const mdFileInputRef = useRef<HTMLInputElement>(null);

  // Runner Modal State
  const [runningSkill, setRunningSkill] = useState<UserSkill | null>(null);
  const [runnerValues, setRunnerValues] = useState<Record<string, string>>({});
  const [runnerExtraNote, setRunnerExtraNote] = useState('');

  useEffect(() => {
    void fetchSkills();
  }, [fetchSkills, isAuthenticated]);

  useEffect(() => {
    if (!showEditor) return;
    let active = true;
    Promise.all([
      fetchVideoModels().catch(() => null),
      fetchImageModels().catch(() => null),
      analysisApi.getTtsModels().catch(() => null),
      analysisApi.getAvailableModels().catch(() => null),
    ]).then(([vidRes, imgRes, ttsRes, anaRes]) => {
      if (!active) return;
      setModelsByCategory((prev) => ({
        ...prev,
        video: vidRes ? vidRes.map((m) => ({ id: m.id, name: m.name || m.id })) : prev.video,
        image: imgRes ? imgRes.map((m) => ({ id: m.id, name: m.name || m.id })) : prev.image,
        tts: ttsRes ? ttsRes.map((m) => ({ id: m.modelId, name: m.displayName || m.modelId })) : prev.tts,
        copywriting: anaRes ? anaRes.map((m) => ({ id: m.modelId, name: m.displayName || m.modelId })) : prev.copywriting,
      }));
    });
    return () => {
      active = false;
    };
  }, [showEditor]);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((curr) => (curr === msg ? '' : curr)), 3200);
  };

  const displayedSkills = useMemo(() => {
    const source = activeTab === 'plaza' ? publicSkills : customSkills;
    const q = searchQuery.trim().toLowerCase();
    return source.filter((sk) => {
      if (categoryFilter !== 'all' && sk.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = `${sk.name} ${sk.command} ${sk.description} ${sk.promptTemplate} ${sk.authorName} ${sk.tags.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [activeTab, publicSkills, customSkills, categoryFilter, searchQuery]);

  const openCreateModal = (initialTab: 'visual' | 'markdown' = 'visual') => {
    setEditingId(null);
    setEditorTab(initialTab);
    setEditorError('');
    setName('');
    setCommand('');
    setDescription('');
    setCategory('video');
    setModelId('');
    setAspectRatio('16:9');
    setDuration('5');
    setResolution('');
    setTagsText('');
    setPromptTemplate('');
    setSkillMarkdown('');
    setVariables([]);
    setCoverUrl(DEFAULT_COVERS[0]);
    setReferenceUrls([DEFAULT_COVERS[0]]);
    setVisibility('private');
    setShowEditor(true);
  };

  const openEditModal = (sk: UserSkill) => {
    setEditingId(sk.id);
    setEditorTab('visual');
    setEditorError('');
    setName(sk.name);
    setCommand(sk.command);
    setDescription(sk.description || '');
    setCategory(sk.category);
    setModelId(sk.modelId || '');
    setAspectRatio(sk.params?.aspectRatio || '16:9');
    setDuration(sk.params?.duration ? String(sk.params.duration) : '5');
    setResolution(sk.params?.resolution || '');
    setTagsText((sk.tags || []).join(', '));
    setPromptTemplate(sk.promptTemplate || '');
    setSkillMarkdown(sk.skillMarkdown || exportSkillMarkdown(sk));
    setVariables(sk.variables ? sk.variables.map((v) => ({ ...v })) : []);
    setCoverUrl(sk.coverUrl || DEFAULT_COVERS[0]);
    setReferenceUrls(sk.referenceUrls?.length ? [...sk.referenceUrls] : [sk.coverUrl || DEFAULT_COVERS[0]]);
    setVisibility(sk.visibility);
    setShowEditor(true);
  };

  const syncVariablesFromText = (text: string) => {
    const keys = extractTemplateVariableKeys(text);
    setVariables((prev) => {
      const existingMap = new Map<string, SkillVariable>(prev.map((v) => [v.key, v]));
      const next: SkillVariable[] = [];
      for (const key of keys) {
        const existingVar = existingMap.get(key);
        next.push(
          existingVar || {
            key,
            label: key,
            type: 'text',
            placeholder: `请输入 ${key}`,
            defaultValue: '',
          },
        );
      }
      // Keep manually added variables not yet referenced
      for (const v of prev) {
        if (!keys.includes(v.key)) next.push(v);
      }
      return next;
    });
  };

  const applyParsedMarkdownToForm = (raw: string) => {
    const parsed = parseSkillMarkdown(raw);
    setSkillMarkdown(parsed.skillMarkdown);
    if (parsed.name) setName(parsed.name);
    if (parsed.command) setCommand(parsed.command);
    if (parsed.description) setDescription(parsed.description);
    if (parsed.category) setCategory(parsed.category);
    if (parsed.modelId) setModelId(parsed.modelId);
    if (parsed.aspectRatio) setAspectRatio(parsed.aspectRatio);
    if (parsed.duration) setDuration(String(parsed.duration));
    if (parsed.resolution) setResolution(parsed.resolution);
    if (parsed.tags?.length) setTagsText(parsed.tags.join(', '));
    if (parsed.promptTemplate) setPromptTemplate(parsed.promptTemplate);
    if (parsed.detectedVariableKeys.length) {
      syncVariablesFromText(`${parsed.promptTemplate}\n${parsed.skillMarkdown}`);
    }
  };

  const handleImportMdFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        if (!showEditor) openCreateModal('markdown');
        applyParsedMarkdownToForm(reader.result);
        flashNotice(`已导入 ${file.name} 并自动解析参数与变量`);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleUploadReferenceImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from<File>(e.target.files ?? []);
    e.target.value = '';
    if (!files.length || importing) return;
    if (files.length + referenceUrls.length > 9) { setEditorError('最多添加 9 张参考图'); return; }
    setImporting(true);
    setEditorError('');
    try {
      // Guest and offline drafts store up to nine inline images in localStorage.
      const local = !isAuthenticated || editingId?.startsWith('custom-');
      const urls = await readImages(files, modelId, image => {
        if (latestReferences.current !== referenceUrls) throw new Error('参考图已变化，请重新添加');
        return image.dataUrl;
      }, local ? 256 * 1024 : undefined);
      if (!referenceUrls.length) setCoverUrl(urls[0]);
      setReferenceUrls([...referenceUrls, ...urls]);
    } catch (error: any) {
      if (latestReferences.current === referenceUrls) setEditorError(error?.message || '参考图读取失败');
    } finally { setImporting(false); }
  };

  const handleSaveSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (importing) return;
    setEditorError('');
    const effectiveMarkdown =
      editorTab === 'markdown' && skillMarkdown.trim() ? skillMarkdown.trim() : skillMarkdown.trim();
    const parsedFromMd = effectiveMarkdown ? parseSkillMarkdown(effectiveMarkdown) : null;
    const finalName = (name.trim() || parsedFromMd?.name || '').trim();
    const finalPrompt = (promptTemplate.trim() || parsedFromMd?.promptTemplate || '').trim();

    if (!finalName) {
      setEditorError('请填写 Skill 名称（或在 SKILL.md frontmatter 中指定 name）');
      return;
    }
    if (!finalPrompt && !effectiveMarkdown) {
      setEditorError('请填写提示词模板或 SKILL.md 规则内容');
      return;
    }
    if (visibility === 'public' && !isAuthenticated) {
      openLoginModal();
      return;
    }

    const tags = tagsText
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const parsedDuration = Number(duration);
    const params = {
      ...(aspectRatio.trim() ? { aspectRatio: aspectRatio.trim() } : {}),
      ...(category === 'video' && Number.isFinite(parsedDuration) && parsedDuration > 0
        ? { duration: parsedDuration }
        : {}),
      ...(resolution.trim() ? { resolution: resolution.trim() } : {}),
    };

    const payload = {
      name: finalName,
      command: command.trim() || undefined,
      description: description.trim(),
      category,
      modelId: modelId.trim() || null,
      promptTemplate: finalPrompt,
      skillMarkdown:
        effectiveMarkdown ||
        exportSkillMarkdown({
          name: finalName,
          command: command.trim() || `/${finalName}`,
          description: description.trim(),
          category,
          modelId: modelId.trim() || undefined,
          params,
          tags,
          promptTemplate: finalPrompt,
          skillMarkdown: '',
        }),
      params,
      variables,
      coverUrl: coverUrl || referenceUrls[0] || DEFAULT_COVERS[0],
      referenceUrls: referenceUrls.length ? referenceUrls : [coverUrl || DEFAULT_COVERS[0]],
      tags,
      visibility,
    };

    setSaving(true);
    try {
      if (editingId) {
        await updateSkill(editingId, payload, isAuthenticated);
        flashNotice('Skill 已更新');
      } else {
        await createSkill(payload, isAuthenticated);
        flashNotice(
          visibility === 'public'
            ? 'Skill 已创建并发布到 Skill 广场'
            : isAuthenticated
              ? 'Skill 已保存到我的云端配方库'
              : '已保存到本地草稿（登录后可云端同步与发布到广场）',
        );
        setActiveTab(visibility === 'public' ? 'plaza' : 'mine');
      }
      setShowEditor(false);
    } catch (err: any) {
      setEditorError(err.message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleMountToHome = (skill: UserSkill) => {
    mountSkill(skill);
    navigate('/');
  };

  const executeSkillHandoff = (skill: UserSkill, finalPrompt: string) => {
    mountSkill(skill);
    recordUse(skill.id);
    const meta = getSkillCategoryMeta(skill.category);
    saveStudioHandoff({
      prompt: finalPrompt,
      modelId: skill.modelId,
      referenceUrl: skill.referenceUrls?.[0] || skill.coverUrl,
      aspectRatio: skill.params?.aspectRatio || skill.aspectRatio || '16:9',
      duration: skill.params?.duration,
      mode: skill.category,
      createdAt: Date.now(),
    });
    const modelQuery = skill.modelId ? `?model=${encodeURIComponent(skill.modelId)}` : '';
    navigate(`${meta.route}${modelQuery}`);
  };

  const handleOpenRunnerOrRun = (skill: UserSkill) => {
    const detectedKeys = extractTemplateVariableKeys(skill.promptTemplate || '');
    const effectiveVars: SkillVariable[] =
      skill.variables?.length > 0
        ? skill.variables
        : detectedKeys.map((key) => ({ key, label: key, type: 'text', placeholder: `请输入 ${key}` }));

    if (effectiveVars.length > 0 || (skill.skillMarkdown && skill.skillMarkdown.includes('##'))) {
      const defaults: Record<string, string> = {};
      for (const v of effectiveVars) {
        defaults[v.key] = v.defaultValue || '';
      }
      setRunnerValues(defaults);
      setRunnerExtraNote('');
      setRunningSkill({ ...skill, variables: effectiveVars });
      return;
    }

    executeSkillHandoff(skill, skill.promptTemplate);
  };

  const handleDownloadMarkdown = (skill: UserSkill) => {
    const md = exportSkillMarkdown(skill);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${skill.command.replace(/^\/+/, '') || 'SKILL'}.md`;
    a.click();
    URL.revokeObjectURL(url);
    flashNotice(`已导出 ${a.download}`);
  };

  const handleFork = async (skill: UserSkill) => {
    if (!isAuthenticated) {
      openLoginModal();
      return;
    }
    try {
      await forkSkill(skill.id);
      setActiveTab('mine');
      flashNotice(`已将「${skill.name}」克隆到「我的 Skill」，可自由二改`);
    } catch (err: any) {
      flashNotice(err.message || '克隆失败');
    }
  };

  const handleTogglePublish = async (skill: UserSkill) => {
    if (!isAuthenticated) {
      openLoginModal();
      return;
    }
    const nextVis: SkillVisibility = skill.visibility === 'public' ? 'private' : 'public';
    try {
      await togglePublish(skill.id, nextVis);
      flashNotice(nextVis === 'public' ? `「${skill.name}」已发布到 Skill 广场` : `「${skill.name}」已撤回为私有`);
    } catch (err: any) {
      flashNotice(err.message || '更新发布状态失败');
    }
  };

  const handleDelete = async (skill: UserSkill) => {
    try {
      await deleteSkill(skill.id, isAuthenticated);
      flashNotice(`已删除「${skill.name}」`);
    } catch (err: any) {
      flashNotice(err.message || '删除失败');
    }
  };

  const currentCategoryMeta = getSkillCategoryMeta(category);
  const availableModels = modelsByCategory[category] || [];

  const renderedRunnerPrompt = useMemo(() => {
    if (!runningSkill) return '';
    const base = renderSkillPrompt(runningSkill.promptTemplate || '', runnerValues, runningSkill.variables || []);
    return runnerExtraNote.trim() ? `${base}，${runnerExtraNote.trim()}` : base;
  }, [runningSkill, runnerValues, runnerExtraNote]);

  return (
    <div className="lx-commercial-page h-full overflow-y-auto px-3.5 sm:px-8 pt-4 sm:pt-7 pb-16">
      <div className="max-w-6xl mx-auto space-y-4 sm:space-y-5">
        {/* Header */}
        <div className="flex items-start sm:items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-indigo-400" />
              <span>Skill 创作广场</span>
            </h1>
            <p className="text-xs lx-muted mt-1">
              绑定真实模型、动态变量参数与 SKILL.md 规则包，支持云端保存、一键发布到广场供全站复用
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={mdFileInputRef}
              type="file"
              accept=".md,.markdown,.txt"
              onChange={handleImportMdFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => mdFileInputRef.current?.click()}
              className="px-3.5 py-2 rounded-full text-xs font-medium lx-pill flex items-center gap-1.5 cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>导入 SKILL.md</span>
            </button>
            <button
              type="button"
              onClick={() => openCreateModal('visual')}
              className="lx-send-btn px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>新建 Skill</span>
            </button>
          </div>
        </div>

        {notice && (
          <div className="px-4 py-2.5 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-xs flex items-center justify-between">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="cursor-pointer opacity-70 hover:opacity-100">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Tabs + Search + Category Filters */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between flex-wrap gap-2.5 sm:gap-3">
            <div className="inline-flex p-1 rounded-full lx-card gap-1 overflow-x-auto max-w-full [&::-webkit-scrollbar]:hidden">
              <button
                type="button"
                onClick={() => setActiveTab('plaza')}
                className={`px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  activeTab === 'plaza' ? 'lx-send-btn' : 'lx-muted hover:text-current'
                }`}
              >
                Skill 广场 ({publicSkills.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('mine')}
                className={`px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  activeTab === 'mine' ? 'lx-send-btn' : 'lx-muted hover:text-current'
                }`}
              >
                我的 Skill ({customSkills.length})
              </button>
              <button
                type="button"
                onClick={() => navigate('/app/community')}
                className="px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer lx-muted hover:text-current"
              >
                社区成片广场 →
              </button>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 lx-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索名称、/指令、标签或作者…"
                className="w-full pl-8 pr-3 py-1.5 rounded-full lx-card text-xs outline-none"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`px-3 py-1 rounded-full text-xs shrink-0 cursor-pointer ${
                categoryFilter === 'all' ? 'lx-pill is-active' : 'lx-pill'
              }`}
            >
              全部能力
            </button>
            {SKILL_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategoryFilter(cat.id)}
                className={`px-3 py-1 rounded-full text-xs shrink-0 cursor-pointer ${
                  categoryFilter === cat.id ? 'lx-pill is-active' : 'lx-pill'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* Grid */}
        {loading && displayedSkills.length === 0 ? (
          <div className="py-16 text-center text-xs lx-muted">正在加载 Skill 广场…</div>
        ) : displayedSkills.length === 0 ? (
          <div className="lx-card rounded-2xl p-12 text-center space-y-3">
            <p className="text-sm font-medium">
              {activeTab === 'mine' ? '你还没有创建自己的 Skill' : '没有匹配当前筛选条件的 Skill'}
            </p>
            <p className="text-xs lx-muted">
              可以把常用模型、参数、多参考图与 SKILL.md 规则打包成一键复用的创作配方
            </p>
            <button
              type="button"
              onClick={() => openCreateModal('visual')}
              className="lx-send-btn px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>新建第一个 Skill</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {displayedSkills.map((sk) => {
              const catMeta = getSkillCategoryMeta(sk.category);
              const canManage = isAdmin || (user && sk.authorId === user.id) || sk.id.startsWith('custom-');
              const varCount = sk.variables?.length || extractTemplateVariableKeys(sk.promptTemplate || '').length;

              return (
                <div key={sk.id} className="lx-card rounded-2xl overflow-hidden group flex flex-col">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => handleOpenRunnerOrRun(sk)}
                    onKeyDown={(e) => e.key === 'Enter' && handleOpenRunnerOrRun(sk)}
                    className="h-44 overflow-hidden relative cursor-pointer"
                  >
                    <img
                      src={sk.coverUrl}
                      alt={sk.name}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                    <div className="lx-card-vignette absolute inset-0" />
                    <div className="absolute top-3 left-3 flex items-center gap-1.5 flex-wrap pr-10">
                      <span className="lx-glass-badge px-2.5 py-0.5 rounded-full text-[11px]">
                        {catMeta.label}
                        {sk.params?.aspectRatio ? ` · ${sk.params.aspectRatio}` : ''}
                      </span>
                      {sk.isFeatured && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-500/85 text-white font-medium inline-flex items-center gap-0.5">
                          <Star className="w-2.5 h-2.5 fill-current" /> 精选
                        </span>
                      )}
                      {activeTab === 'mine' && (
                        <span className="lx-glass-badge px-2 py-0.5 rounded-full text-[10px] inline-flex items-center gap-1">
                          {sk.visibility === 'public' ? <Globe className="w-2.5 h-2.5" /> : <Lock className="w-2.5 h-2.5" />}
                          {sk.visibility === 'public' ? '已公开' : '私有'}
                        </span>
                      )}
                    </div>

                    {canManage && !sk.builtin && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(sk);
                        }}
                        aria-label={`删除 ${sk.name}`}
                        className="lx-glass-badge absolute top-3 right-3 w-7 h-7 rounded-full flex items-center justify-center hover:bg-rose-500/80 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[11px] text-white/85">
                      <span className="truncate">{sk.authorName}</span>
                      <span className="shrink-0 opacity-85">{sk.usageCount} 次使用</span>
                    </div>
                  </div>

                  <div className="p-4 flex-1 flex flex-col gap-2.5">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-sm truncate">{sk.name}</div>
                        <code className="text-[11px] lx-muted shrink-0">{sk.command}</code>
                      </div>
                      {sk.description && (
                        <p className="text-xs lx-muted mt-1 line-clamp-2 leading-relaxed">{sk.description}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      {sk.modelId && (
                        <span className="px-2 py-0.5 rounded-md bg-indigo-500/12 text-indigo-400 truncate max-w-[160px]">
                          模型: {sk.modelId}
                        </span>
                      )}
                      {varCount > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-400">
                          {varCount} 个可填变量
                        </span>
                      )}
                      {sk.referenceUrls?.length > 1 && (
                        <span className="px-2 py-0.5 rounded-md lx-pill">{sk.referenceUrls.length} 张参考图</span>
                      )}
                      {sk.tags?.slice(0, 2).map((tag) => (
                        <span key={tag} className="px-2 py-0.5 rounded-md lx-pill">
                          #{tag}
                        </span>
                      ))}
                    </div>

                    <div className="mt-auto pt-2 border-t lx-border flex items-center justify-between gap-1.5 flex-wrap">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDownloadMarkdown(sk)}
                          title="导出 SKILL.md"
                          className="p-1.5 rounded-lg lx-pill cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        {!canManage && (
                          <button
                            type="button"
                            onClick={() => void handleFork(sk)}
                            title="克隆到我的 Skill 二改"
                            className="p-1.5 rounded-lg lx-pill cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canManage && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(sk)}
                              title="编辑 Skill"
                              className="p-1.5 rounded-lg lx-pill cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {!sk.id.startsWith('custom-') && (
                              <button
                                type="button"
                                onClick={() => void handleTogglePublish(sk)}
                                title={sk.visibility === 'public' ? '撤回为私有' : '发布到广场'}
                                className="px-2 py-1 rounded-lg text-[11px] lx-pill cursor-pointer"
                              >
                                {sk.visibility === 'public' ? '撤回' : '发布'}
                              </button>
                            )}
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleMountToHome(sk)}
                          className="px-2.5 py-1 rounded-full text-xs lx-pill cursor-pointer"
                        >
                          挂载
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenRunnerOrRun(sk)}
                          className="px-3 py-1 rounded-full text-xs bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25 font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          <span>生成 →</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Dynamic Skill Modal */}
      {showEditor && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowEditor(false)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-3xl lx-composer overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b lx-border shrink-0">
              <div>
                <h2 className="text-base font-semibold">
                  {editingId ? '编辑 Skill 配方' : '新建自定义 Skill'}
                </h2>
                <p className="text-[11px] lx-muted mt-0.5">
                  支持自由选择工具、真实模型、动态变量、多参考图与 SKILL.md 规则包
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowEditor(false)}
                className="w-8 h-8 rounded-full lx-pill flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Mode Switch inside Editor */}
            <div className="px-6 pt-3 pb-2 flex items-center justify-between gap-2 border-b lx-border shrink-0">
              <div className="inline-flex p-1 rounded-xl lx-pill gap-1">
                <button
                  type="button"
                  onClick={() => setEditorTab('visual')}
                  className={`px-3 py-1 rounded-lg cursor-pointer ${editorTab === 'visual' ? 'lx-bg font-semibold' : ''}`}
                >
                  可视化配置
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!skillMarkdown.trim() && (name.trim() || promptTemplate.trim())) {
                      setSkillMarkdown(
                        exportSkillMarkdown({
                          name: name.trim() || '未命名 Skill',
                          command: command.trim() || '/custom-skill',
                          description: description.trim(),
                          category,
                          modelId: modelId.trim() || undefined,
                          params: { aspectRatio, duration: Number(duration) || undefined, resolution: resolution || undefined },
                          tags: tagsText.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
                          promptTemplate: promptTemplate.trim(),
                          skillMarkdown: '',
                        }),
                      );
                    }
                    setEditorTab('markdown');
                  }}
                  className={`px-3 py-1 rounded-lg cursor-pointer inline-flex items-center gap-1 ${
                    editorTab === 'markdown' ? 'lx-bg font-semibold' : ''
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>SKILL.md 源码 / 导入</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => mdFileInputRef.current?.click()}
                className="px-2.5 py-1 rounded-lg lx-pill text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3 h-3" /> 上传 .md 文件
              </button>
            </div>

            <form onSubmit={handleSaveSkill} className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
              {editorError && (
                <div className="px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 text-xs">
                  {editorError}
                </div>
              )}

              {editorTab === 'visual' ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block lx-muted mb-1">Skill 名称 *</label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="如：珠宝微距旋转"
                        className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                      />
                    </div>
                    <div>
                      <label className="block lx-muted mb-1">快捷指令</label>
                      <input
                        type="text"
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder="/jewelry-spin"
                        className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block lx-muted mb-1">简短说明</label>
                    <input
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="一句话介绍这个 Skill 的适用场景和效果"
                      className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block lx-muted mb-1">适用工具类型</label>
                      <select
                        value={category}
                        onChange={(e) => {
                          setCategory(e.target.value as SkillCategory);
                          setModelId('');
                        }}
                        className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                      >
                        {SKILL_CATEGORIES.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block lx-muted mb-1">绑定真实模型（可选）</label>
                      {currentCategoryMeta.supportsModel && availableModels.length > 0 ? (
                        <select
                          value={modelId}
                          onChange={(e) => setModelId(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                        >
                          <option value="">不限定（沿用工作台默认模型）</option>
                          {availableModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.id})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={modelId}
                          onChange={(e) => setModelId(e.target.value)}
                          placeholder="留空或手动输入模型 ID"
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                        />
                      )}
                    </div>
                  </div>

                  {/* Dynamic Parameters Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {currentCategoryMeta.supportsRatio && (
                      <div>
                        <label className="block lx-muted mb-1">默认比例</label>
                        <input
                          list="skill-ratio-presets"
                          value={aspectRatio}
                          onChange={(e) => setAspectRatio(e.target.value)}
                          placeholder="16:9 / 自定义"
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                        />
                        <datalist id="skill-ratio-presets">
                          {ASPECT_RATIO_PRESETS.map((r) => (
                            <option key={r} value={r} />
                          ))}
                        </datalist>
                      </div>
                    )}
                    {category === 'video' && (
                      <div>
                        <label className="block lx-muted mb-1">默认时长（秒）</label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={duration}
                          onChange={(e) => setDuration(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block lx-muted mb-1">标签（逗号分隔）</label>
                      <input
                        type="text"
                        value={tagsText}
                        onChange={(e) => setTagsText(e.target.value)}
                        placeholder="电商, 珠宝, 电影感"
                        className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                      />
                    </div>
                  </div>

                  {/* Multi-Reference Images */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="lx-muted">封面与多参考图（点击可设为主封面，最多 9 张）</label>
                      <span className="text-[11px] lx-muted">{importing ? '图片处理中…' : `${referenceUrls.length} / 9`}</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {referenceUrls.map((url, idx) => (
                        <div key={`${url.slice(0, 32)}-${idx}`} className="relative w-12 h-12 rounded-xl overflow-hidden border-2 border-transparent group/ref">
                          <button
                            type="button"
                            onClick={() => setCoverUrl(url)}
                            className={`w-full h-full block cursor-pointer rounded-xl overflow-hidden border-2 ${
                              coverUrl === url ? 'border-indigo-500' : 'border-transparent'
                            }`}
                          >
                            <img src={url} alt="" className="w-full h-full object-cover" />
                          </button>
                          {referenceUrls.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                const next = referenceUrls.filter((_, i) => i !== idx);
                                setReferenceUrls(next);
                                if (coverUrl === url && next[0]) setCoverUrl(next[0]);
                              }}
                              className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/75 text-white flex items-center justify-center cursor-pointer"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      ))}
                      {referenceUrls.length < 9 && (
                        <>
                          <input
                            ref={imageInputRef}
                            type="file"
                            accept="image/*"
                            multiple
                            onChange={handleUploadReferenceImages}
                            className="hidden"
                          />
                          <button
                            type="button"
                            disabled={importing}
                            onClick={() => imageInputRef.current?.click()}
                            className="w-12 h-12 rounded-xl border border-dashed lx-border flex flex-col items-center justify-center lx-muted hover:text-current cursor-pointer"
                            title="上传参考图（单张 ≤ 500 MB，自动压缩）"
                          >
                            <Upload className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 mt-2">
                      <span className="text-[10px] lx-muted">快速选封面：</span>
                      {DEFAULT_COVERS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => {
                            setCoverUrl(c);
                            if (!referenceUrls.includes(c)) setReferenceUrls((prev) => [c, ...prev].slice(0, 9));
                          }}
                          className={`w-7 h-7 rounded-lg overflow-hidden border cursor-pointer ${
                            coverUrl === c ? 'border-indigo-500' : 'border-transparent opacity-65'
                          }`}
                        >
                          <img src={c} alt="" className="w-full h-full object-cover" />
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Prompt Template with {{variable}} support */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="lx-muted">
                        提示词配方模板 *（支持 <code className="text-indigo-400">{'{{变量名}}'}</code> 动态插槽）
                      </label>
                      <button
                        type="button"
                        onClick={() => syncVariablesFromText(promptTemplate)}
                        className="text-[11px] text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Wand2 className="w-3 h-3" /> 自动提取变量
                      </button>
                    </div>
                    <textarea
                      required={editorTab === 'visual'}
                      rows={4}
                      value={promptTemplate}
                      onChange={(e) => setPromptTemplate(e.target.value)}
                      placeholder="输入可复用的镜头、光影、质感提示词（支持 {{商品名称}} 变量与 @图1 引用）..."
                      className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs resize-y leading-relaxed"
                    />
                  </div>

                  {/* Dynamic Input Variables Editor */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="lx-muted font-medium">用户使用时可填写的动态参数（{variables.length}）</label>
                      <button
                        type="button"
                        onClick={() =>
                          setVariables((prev) => [
                            ...prev,
                            {
                              key: `参数${prev.length + 1}`,
                              label: `参数${prev.length + 1}`,
                              type: 'text',
                              defaultValue: '',
                            },
                          ])
                        }
                        className="px-2.5 py-1 rounded-lg lx-pill text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> 新增变量
                      </button>
                    </div>

                    {variables.length > 0 && (
                      <div className="space-y-2">
                        {variables.map((v, idx) => (
                          <div key={idx} className="p-2.5 rounded-xl lx-card grid grid-cols-12 gap-2 items-center">
                            <input
                              type="text"
                              value={v.key}
                              onChange={(e) =>
                                setVariables((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, key: e.target.value, label: e.target.value } : item)),
                                )
                              }
                              placeholder="变量键名"
                              className="col-span-3 px-2 py-1.5 rounded-lg lx-pill outline-none text-xs"
                            />
                            <select
                              value={v.type}
                              onChange={(e) =>
                                setVariables((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, type: e.target.value as SkillVariable['type'] } : item,
                                  ),
                                )
                              }
                              className="col-span-2 px-2 py-1.5 rounded-lg lx-pill outline-none text-xs"
                            >
                              <option value="text">单行</option>
                              <option value="textarea">多行</option>
                              <option value="select">下拉</option>
                            </select>
                            <input
                              type="text"
                              value={v.defaultValue || ''}
                              onChange={(e) =>
                                setVariables((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, defaultValue: e.target.value } : item)),
                                )
                              }
                              placeholder="默认值"
                              className="col-span-3 px-2 py-1.5 rounded-lg lx-pill outline-none text-xs"
                            />
                            {v.type === 'select' ? (
                              <input
                                type="text"
                                value={(v.options || []).join(',')}
                                onChange={(e) =>
                                  setVariables((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? { ...item, options: e.target.value.split(/[,，]/).map((o) => o.trim()).filter(Boolean) }
                                        : item,
                                    ),
                                  )
                                }
                                placeholder="选项(逗号隔开)"
                                className="col-span-3 px-2 py-1.5 rounded-lg lx-pill outline-none text-xs"
                              />
                            ) : (
                              <input
                                type="text"
                                value={v.placeholder || ''}
                                onChange={(e) =>
                                  setVariables((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, placeholder: e.target.value } : item)),
                                  )
                                }
                                placeholder="填写提示"
                                className="col-span-3 px-2 py-1.5 rounded-lg lx-pill outline-none text-xs"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => setVariables((prev) => prev.filter((_, i) => i !== idx))}
                              className="col-span-1 flex items-center justify-center text-rose-400 hover:text-rose-300 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                /* SKILL.md Raw / Import Tab */
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] lx-muted">
                      支持标准 YAML frontmatter（name / command / category / model / aspect_ratio / tags）与 Markdown 规则正文
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        applyParsedMarkdownToForm(skillMarkdown);
                        setEditorTab('visual');
                      }}
                      className="px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-400 text-[11px] shrink-0 cursor-pointer"
                    >
                      解析并同步到表单
                    </button>
                  </div>
                  <textarea
                    rows={14}
                    value={skillMarkdown}
                    onChange={(e) => setSkillMarkdown(e.target.value)}
                    placeholder={`---\nname: 珠宝微距旋转大片\ncommand: /jewelry-spin\ncategory: video\naspect_ratio: 9:16\nduration: 5\ntags: [电商, 珠宝]\n---\n\n# 珠宝微距旋转大片\n\n## 执行规则\n- 锁定 @图1 珠宝戒托与宝石切面细节\n- 柔焦暗调背景突出高光折射\n\n## 提示词模板\n\n保持 @图1 {{商品名称}}材质与结构一致，缓慢 360 度微距环绕拍摄，{{灯光风格}}折射出璀璨星芒`}
                    className="w-full px-3.5 py-3 rounded-xl lx-card outline-none font-mono text-xs leading-relaxed resize-y"
                  />
                </div>
              )}

              {/* Visibility Toggle */}
              <div className="pt-2 border-t lx-border flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-2">
                  <span className="lx-muted">可见范围：</span>
                  <button
                    type="button"
                    onClick={() => setVisibility('private')}
                    className={`px-3 py-1 rounded-full text-xs inline-flex items-center gap-1 cursor-pointer ${
                      visibility === 'private' ? 'lx-pill is-active' : 'lx-pill'
                    }`}
                  >
                    <Lock className="w-3 h-3" /> 仅自己可见
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility('public')}
                    className={`px-3 py-1 rounded-full text-xs inline-flex items-center gap-1 cursor-pointer ${
                      visibility === 'public' ? 'lx-pill is-active' : 'lx-pill'
                    }`}
                  >
                    <Globe className="w-3 h-3" /> 发布到 Skill 广场
                  </button>
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => setShowEditor(false)}
                    className="px-4 py-2 rounded-full lx-pill text-xs cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={saving || importing}
                    className="lx-send-btn px-5 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {saving ? '保存中…' : editingId ? '保存修改' : visibility === 'public' ? '保存并发布' : '保存 Skill'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Interactive Skill Runner Modal */}
      {runningSkill && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setRunningSkill(null)}
        >
          <div
            className="w-full max-w-xl max-h-[88vh] flex flex-col rounded-3xl lx-composer overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b lx-border shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <img src={runningSkill.coverUrl} alt="" className="w-10 h-10 rounded-xl object-cover shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold truncate">{runningSkill.name}</h2>
                  <p className="text-[11px] lx-muted truncate">
                    {getSkillCategoryMeta(runningSkill.category).label}
                    {runningSkill.modelId ? ` · 模型: ${runningSkill.modelId}` : ''}
                    {runningSkill.params?.aspectRatio ? ` · ${runningSkill.params.aspectRatio}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRunningSkill(null)}
                className="w-8 h-8 rounded-full lx-pill flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
              {runningSkill.variables?.length > 0 && (
                <div className="space-y-3">
                  <div className="text-[11px] font-medium lx-muted">填写配方变量</div>
                  {runningSkill.variables.map((v) => (
                    <div key={v.key}>
                      <label className="block lx-muted mb-1">{v.label || v.key}</label>
                      {v.type === 'select' && v.options?.length ? (
                        <select
                          value={runnerValues[v.key] ?? ''}
                          onChange={(e) => setRunnerValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                        >
                          {v.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : v.type === 'textarea' ? (
                        <textarea
                          rows={2}
                          value={runnerValues[v.key] ?? ''}
                          onChange={(e) => setRunnerValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
                          placeholder={v.placeholder || `请输入 ${v.label || v.key}`}
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs resize-y"
                        />
                      ) : (
                        <input
                          type="text"
                          value={runnerValues[v.key] ?? ''}
                          onChange={(e) => setRunnerValues((prev) => ({ ...prev, [v.key]: e.target.value }))}
                          placeholder={v.placeholder || `请输入 ${v.label || v.key}`}
                          className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label className="block lx-muted mb-1">额外补充要求（可选）</label>
                <input
                  type="text"
                  value={runnerExtraNote}
                  onChange={(e) => setRunnerExtraNote(e.target.value)}
                  placeholder="如：暖色调、慢镜头、背景虚化更强..."
                  className="w-full px-3 py-2 rounded-xl lx-card outline-none text-xs"
                />
              </div>

              <div>
                <div className="text-[11px] lx-muted mb-1">最终生成的提示词预览</div>
                <div className="p-3 rounded-xl lx-card text-xs leading-relaxed whitespace-pre-wrap">
                  {renderedRunnerPrompt}
                </div>
              </div>

              {runningSkill.skillMarkdown && (
                <details className="rounded-xl lx-card p-3">
                  <summary className="cursor-pointer text-[11px] font-medium lx-muted">
                    查看完整 SKILL.md 规则说明
                  </summary>
                  <pre className="mt-2 text-[11px] lx-muted whitespace-pre-wrap font-mono leading-relaxed max-h-44 overflow-y-auto">
                    {runningSkill.skillMarkdown}
                  </pre>
                </details>
              )}
            </div>

            <div className="px-6 py-3.5 border-t lx-border flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setRunningSkill(null)}
                className="px-4 py-2 rounded-full lx-pill text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = runningSkill;
                  const finalPrompt = renderedRunnerPrompt;
                  setRunningSkill(null);
                  executeSkillHandoff(target, finalPrompt);
                }}
                className="lx-send-btn px-5 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>带入{getSkillCategoryMeta(runningSkill.category).label} →</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
