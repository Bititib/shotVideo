import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { videoBody } from '../api/videoUpload';
import { MOBILE_IMAGE_ACCEPT, normalizeImageFile, referenceImageOptions } from '../utils/imageNormalization';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, useLocation, useMatch, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Clapperboard,
  Download,
  Edit3,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  Users,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import './style.css';
import { Delivery } from './Delivery';
import { AutoDelivery } from './AutoDelivery';
import { CreationDesk, type Launch, type Staging } from './CreationDesk';
import './review.css';

type AnalysisConfiguration = { selected: { mode: string; channelId?: number; model?: string }; notice?: string };
type Asset = { id: string; status: string; confirmed: boolean; file: string | null; error?: string; input: Record<string, any>; created?: string };
type Role = { id: string; name: string; appearance: string; kind?: 'person' | 'product' };
type Shot = {
  id: string;
  start: number;
  end: number;
  targetDuration?: number;
  title: string;
  characters: string[];
  scene?: string;
  shotSize?: string;
  angle?: string;
  lighting?: string;
  emotion?: string;
  transition?: string;
  action?: string;
  speaker?: string;
  audio?: string;
  camera?: string;
  framePrompt: string;
  videoPrompt: string;
  caption: string;
};
type SlotMap = { role: Record<string, Asset>; frame: Record<string, Asset>; video: Record<string, Asset> };
type Project = {
  id: string;
  title: string;
  source: string;
  style: string;
  aspectRatio?: string;
  audioMode?: string;
  hasSource?: boolean;
  plan: { title: string; hook?: string; continuity?: string; scriptText?: string; characters: Role[]; shots: Shot[]; duration: number } | null;
  assets: SlotMap;
  versions: { role: Record<string, Asset[]>; frame: Record<string, Asset[]>; video: Record<string, Asset[]> };
  analysis: Asset | null;
  film: Asset | null;
  cost: number | null;
  taskCount: number;
};
type Style = { id: string; name: string; image: string; description: string };
type GenModel = { id: string; name: string; tag: string; description: string; counts: number[]; defaultCount: number; resolutions?: string[]; allowedSeconds?: number[]; rate?: number; billingType?:string; resolutionPrices?: Record<string, number>; real?: boolean };
type CameraMovement = { id: string; name: string; short: string; promptHint: string };
type AspectRatioOption = { id: string; name: string; width: number; height: number; description: string };
type AudioModeOption = { id: string; name: string; description: string };
type ModelCatalog = {
  text?: GenModel[];
  image: GenModel[];
  video: GenModel[];
  cameraMovements?: CameraMovement[];
  aspectRatios?: AspectRatioOption[];
  audioModes?: AudioModeOption[];
  simulated?: boolean;
  notice?: string;
};
type GenSettings = { model: string; count: number; resolution?: string };

const FAILED = ['failed', 'needs_review', 'result_error'];

type StepSlug = 'script' | 'characters' | 'frames' | 'videos' | 'film' | 'overview';

const root = '/app/video-reconstruction';
const projectUrl = (id: string, step: StepSlug = 'script') => `${root}/project/${id}/${step}`;

const isWorking = (asset?: Asset | null) => asset?.status === 'queued' || asset?.status === 'running';

async function api<T>(endpoint: string, body?: object | FormData, methodOverride?: string): Promise<T> {
  const method = methodOverride || (body === undefined ? 'GET' : 'POST');
  const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : null;
  const headers: Record<string, string> = {};
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch('/demo' + endpoint, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function formatPlainScript(plan: NonNullable<Project['plan']>): string {
  const castLine = plan.characters.map(c => c.name).join('、') || '无固定人物';
  const lines: string[] = [
    `《${plan.title}》`,
    `时长：${plan.duration.toFixed(1)} 秒 ｜ 镜头数：${plan.shots.length} 场 ｜ 人物：${castLine}`,
  ];
  if (plan.hook) lines.push(`故事梗概：${plan.hook}`);
  if (plan.continuity) lines.push(`场景氛围：${plan.continuity}`);
  lines.push('');

  plan.shots.forEach((s, idx) => {
    const scene = s.scene || (plan.continuity ? plan.continuity.split('，')[0] : `场景 ${s.id}`);
    const cast = s.characters.map(cid => plan.characters.find(c => c.id === cid)?.name).filter(Boolean).join('、') || '空镜';
    const action = s.action || `${s.framePrompt}${s.videoPrompt ? ' ' + s.videoPrompt : ''}`;
    const speaker = s.speaker && s.speaker !== '无对白' ? s.speaker : '旁白';
    const audio = s.audio || '环境氛围音与轻缓背景配乐';
    lines.push(`【第 ${idx + 1} 场｜${s.start}s–${s.end}s｜${s.title}｜${scene}】`);
    lines.push(`出镜：${cast}`);
    lines.push(`画面：${action}`);
    lines.push(s.caption ? `${speaker}：“${s.caption}”` : '对白：（无对白）');
    lines.push(`音效：${audio}`);
    if (idx < plan.shots.length - 1) lines.push('');
  });
  return lines.join('\n');
}

function Lightbox({ media, close }: { media: { file: string; video?: boolean; caption?: string }; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === ref.current) close(); }}>
      <button className="lightbox-close" aria-label="关闭预览" onClick={close}><X size={18} /></button>
      {media.video ? (
        <video src={media.file} controls autoPlay playsInline>
          {media.caption && <track src={media.caption} kind="captions" label="字幕" srcLang="zh" default />}
        </video>
      ) : (
        <img src={media.file} alt="素材预览" />
      )}
    </dialog>
  );
}

export function VideoReconstructionApp({ embedded = false }: { embedded?: boolean } = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const matchStep = useMatch(root + '/project/:id/:step');
  const matchBase = useMatch(root + '/project/:id');
  const id = matchStep?.params.id || matchBase?.params.id;
  const rawStep = matchStep?.params.step as StepSlug | undefined;
  const currentStepSlug: StepSlug =
    rawStep === 'script' || rawStep === 'characters' || rawStep === 'frames' || rawStep === 'videos' || rawStep === 'film' || rawStep === 'overview'
      ? rawStep
      : 'script';

  const phone = usePhoneLayout();
  const [analysisConfig, setAnalysisConfig] = useState<AnalysisConfiguration | null>(null);
  const realAnalysis = analysisConfig?.selected.mode === 'real';
  const [project, setProject] = useState<Project | null>(null);
  const [history, setHistory] = useState<{ id: string; name: string }[]>([]);
  const [styles, setStyles] = useState<Style[]>([]);
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(null);
  const [analysisModel, setAnalysisModel] = useState<string>('');
  const [analysisElapsed, setAnalysisElapsed] = useState<number>(0);
  const [imageSettings, setImageSettings] = useState<GenSettings>({ model: 'jimeng-image-3', count: 4 });
  const [videoSettings, setVideoSettings] = useState<GenSettings>({ model: 'kling-2-1', count: 1, resolution: '720p' });
  const [importTab, setImportTab] = useState<'video' | 'script'>(() => new URLSearchParams(window.location.search).get('mode')==='script' ? 'script' : 'video');
  const [directScriptTitle, setDirectScriptTitle] = useState('');
  const [directScriptText, setDirectScriptText] = useState('');
  const [directScriptAspect, setDirectScriptAspect] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const scriptFileInput = useRef<HTMLInputElement>(null);
  const [selectedStyle, setSelectedStyle] = useState('cel-anime');
  const [busy, setBusy] = useState('');
  const [autoStage, setAutoStage] = useState<{ step: number; text: string } | null>(null);
  const [slotBusy, setSlotBusy] = useState<Record<string, boolean>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [expandedCastShotId, setExpandedCastShotId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ file: string; video?: boolean; caption?: string } | null>(null);
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [shotCameras, setShotCameras] = useState<Record<string, string>>({});
  const [scriptDraft, setScriptDraft] = useState<{
    projectId: string;
    title: string;
    hook: string;
    continuity: string;
    scriptText: string;
    shots: Record<string, { title: string; scene: string; action: string; speaker: string; caption: string; audio: string }>;
  } | null>(null);
  const [scriptViewMode, setScriptViewMode] = useState<'screenplay' | 'table' | 'delivery'>(() =>
    new URLSearchParams(window.location.search).get('view') === 'delivery' ? 'delivery' : 'screenplay',
  );
  const [manualDelivery,setManualDelivery]=useState(false);
  const [rewriteTheme, setRewriteTheme] = useState('');
  const [rewriteProductName, setRewriteProductName] = useState('');
  const [rewriteSellingPoints, setRewriteSellingPoints] = useState('');
  const [rewriteStoryline, setRewriteStoryline] = useState('');
  const [rewriteAudienceTone, setRewriteAudienceTone] = useState('');
  const [rewriteLanguage, setRewriteLanguage] = useState('中文');
  const [rewriteRebuildChars, setRewriteRebuildChars] = useState(true);
  const [rewritePanelOpen, setRewritePanelOpen] = useState(false);
  const [shotFilter, setShotFilter] = useState<'all' | 'pending' | 'short'>('all');
  const [auditReport, setAuditReport] = useState<{
    totalShots: number;
    averageScore: number;
    grade: 'A' | 'B' | 'C' | 'D';
    minModelSeconds: number;
    maxModelSeconds: number;
    lowScoreShotIds: string[];
    summary: string;
    shots: Array<{
      shotId: string;
      title: string;
      duration: number;
      score: number;
      issues: Array<{ code: string; severity: 'high' | 'medium'; message: string }>;
    }>;
  } | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [fixingAudit, setFixingAudit] = useState(false);
  const [scriptCopied, setScriptCopied] = useState(false);
  const [scriptDirty, setScriptDirty] = useState(false);
  const [scriptSavedNotice, setScriptSavedNotice] = useState(false);
  const [activeNavStep, setActiveNavStep] = useState<number>(1);
  const [showAddRole, setShowAddRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleAppearance, setNewRoleAppearance] = useState('');
  const [newRoleShots, setNewRoleShots] = useState<string[]>([]);
  const [showUploadProduct, setShowUploadProduct] = useState(false);
  const [productName, setProductName] = useState('');
  const [productAppearance, setProductAppearance] = useState('');
  const [productShots, setProductShots] = useState<string[]>([]);
  const [productFile, setProductFile] = useState<File | null>(null);
  const [productPreviewUrl, setProductPreviewUrl] = useState<string>('');
  const productFileInput = useRef<HTMLInputElement>(null);

  const operation = useRef(false);
  const autoRunning = useRef(false);
  const shotCameraProjectRef = useRef<string | null>(null);
  const workflowRoute = useRef(id);
  workflowRoute.current = id;

  useEffect(() => {
    void api<AnalysisConfiguration>('/analysis-configuration').then(setAnalysisConfig).catch(e => setError(e.message));
    void api<Style[]>('/styles').then(list => {
      setStyles(list);
      if (list[0]) setSelectedStyle(list[0].id);
    }).catch(e => setError(e.message));
    void api<ModelCatalog>('/generation-models').then(cat => {
      setModelCatalog(cat);
      if (cat.text?.length) {
        setAnalysisModel(prev => {
          if (prev && cat.text!.some(m => m.id === prev)) return prev;
          const preferred = cat.text!.find(m => m.real && m.id==='gemini-auto')
            || cat.text!.find(m => m.real && /gemini/i.test(m.id))
            || cat.text!.find(m => m.real)
            || cat.text![0];
          return preferred.id;
        });
      }
      if (cat.image[0]) setImageSettings(prev => (cat.image.some(m => m.id === prev.model) ? prev : { model: cat.image[0].id, count: cat.image[0].defaultCount }));
      if (cat.video[0]) setVideoSettings(prev => (cat.video.some(m => m.id === prev.model) ? prev : { model: cat.video[0].id, count: cat.video[0].defaultCount, resolution: cat.video[0].resolutions?.[0] || '720p' }));
    }).catch(e => setError(e.message));
    void api<{ id: string; name: string }[]>('/projects').then(setHistory).catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    setAuditReport(null);
    if (!id) { setProject(null); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const state = await api<Project>('/projects/' + id);
        if (live) setProject(state);
        if (!state.analysis && !state.plan && state.hasSource) return;
        if (!state.plan && ['needs_review','result_error'].includes(state.analysis?.status || '')) return;
        if ((state.plan as any)?.delivery && currentStepSlug==='script') return;
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      if (live) timer = setTimeout(poll, 600);
    }
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [id,currentStepSlug,location.search]);

  useEffect(() => {
    if (!id || project?.plan || !isWorking(project?.analysis)) {
      setAnalysisElapsed(0);
      return;
    }
    const started = Date.now();
    setAnalysisElapsed(0);
    const timer = setInterval(() => {
      setAnalysisElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [id, Boolean(project?.plan), project?.analysis?.id, project?.analysis?.status]);

  // Restore the original production choices when resuming from project history.
  const production=project?.analysis?.input?.production;
  useEffect(()=>{
    if(!production || project?.id!==id || !modelCatalog)return;
    setImageSettings({model:production.image,count:1});
    setVideoSettings({model:production.video,resolution:production.resolution,count:1});
  },[id,project?.analysis?.id,modelCatalog]);

  useEffect(() => {
    if (!project?.plan) return;
    const changedProject = shotCameraProjectRef.current !== project.id;
    setPrompts(prev => {
      const next: Record<string, string> = changedProject ? {} : { ...prev };
      for (const r of project.plan!.characters) {
        if (next[`role:${r.id}`] === undefined) next[`role:${r.id}`] = r.appearance;
      }
      for (const s of project.plan!.shots) {
        if (next[`frame:${s.id}`] === undefined) next[`frame:${s.id}`] = s.framePrompt;
        if (next[`video:${s.id}`] === undefined) next[`video:${s.id}`] = s.videoPrompt;
      }
      return next;
    });
    if (changedProject) {
      shotCameraProjectRef.current = project.id;
      const initialCameras: Record<string, string> = {};
      for (const s of project.plan!.shots) {
        const existingCam = project.assets?.video?.[s.id]?.input?.camera;
        initialCameras[s.id] = (existingCam && existingCam !== 'auto') ? existingCam : (s.camera || existingCam || 'auto');
      }
      setShotCameras(initialCameras);
    }
    setScriptDraft(prev => {
      if (prev && prev.projectId === project.id) return prev;
      const shotsMap: Record<string, { title: string; scene: string; action: string; speaker: string; caption: string; audio: string }> = {};
      for (const s of project.plan!.shots) {
        shotsMap[s.id] = {
          title: s.title,
          scene: s.scene || (project.plan!.continuity ? project.plan!.continuity.split('，')[0] : `场景 ${s.id}`),
          action: s.action || `${s.framePrompt}${s.videoPrompt ? ' ' + s.videoPrompt : ''}`,
          speaker: s.speaker || (s.caption ? '旁白' : '无对白'),
          caption: s.caption || '',
          audio: s.audio || '环境氛围音与轻缓背景配乐',
        };
      }
      setScriptDirty(false);
      setScriptSavedNotice(false);
      return {
        projectId: project.id,
        title: project.plan!.title || '',
        hook: project.plan!.hook || '',
        continuity: project.plan!.continuity || '',
        scriptText: project.plan!.scriptText || formatPlainScript(project.plan!),
        shots: shotsMap,
      };
    });
  }, [project?.id, Boolean(project?.plan)]);

  async function run(label: string, action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      operation.current = false;
      setBusy('');
    }
  }

  function stageSource(input: Staging) {
    const label = input.kind==='file' ? '正在上传原片' : input.kind==='sample' ? '正在载入示例' : '正在导入链接';
    void run(label,async()=>{
      let state:Project;
      if(input.kind==='file'){
        const form=new FormData();
        form.append('file',input.file);
        form.append('staged','true');
        form.append('operationId',input.operationId);
        const body=embedded ? await videoBody(form,n=>setBusy('正在上传原片 '+n+'%')) : form;
        state=await api<Project>('/projects/upload',body);
      } else if(input.kind==='sample'){
        state=await api<Project>('/projects/sample',{preset:'duo'});
      } else {
        state=await api<Project>('/projects/import',{url:input.url});
      }
      setHistory(old=>[{id:state.id,name:state.title},...old.filter(item=>item.id!==state.id)]);
      setProject(state);
      navigate(projectUrl(state.id),{replace:!!id});
    });
  }

  function launchVideo(input:Launch){
    if(!id||project?.id!==id||project.plan||project.analysis||!project.source)return;
    const full=input.workflow==='replicate';
    void run('正在启动任务',async()=>{
      if(full && selectedStyle!==project.style)await api('/projects/'+id+'/style',{style:selectedStyle});
      const state=await api<Project>('/projects/'+id+'/analysis/main/generate',{
        ...input,automatic:true,requestKey:'analysis-'+id,
        ...(full?{production:{image:imageSettings.model,video:videoSettings.model,resolution:videoSettings.resolution}}:{}),
      });
      setAnalysisModel(input.analysisModel);
      setProject(state);
      setScriptViewMode('delivery');
      navigate(full?projectUrl(id,'overview'):projectUrl(id)+'?view=delivery',{replace:true});
      if(full)void runAutoPilot(id);
    });
  }

  async function generateAndAutoConfirm(
    projectId: string,
    kind: 'role' | 'frame' | 'video' | 'film',
    slot: string,
    promptText: string,
    options: { count?: number; audioMode?: string; force?: boolean; camera?: string; shot?: Shot; requestKey?: string } = {},
  ): Promise<Project> {
    const key = `${kind}:${slot}`;
    setSlotBusy(prev => ({ ...prev, [key]: true }));
    setEditingKey(current => (current === key ? null : current));
    try {
      const endpoint = `/projects/${projectId}/${kind}/${slot}`;
      if (kind === 'film') {
        await api(`${endpoint}/generate`, {
          prompt: promptText,
          audioMode: options.audioMode || project?.audioMode || 'original',
          force: Boolean(options.force),
          requestKey: options.requestKey || crypto.randomUUID(),
        });
        for (let i = 0; i < 240; i++) {
          await sleep(350);
          const current = await api<Project>(`/projects/${projectId}`);
          setProject(current);
          const asset = current.film;
          if (!asset) continue;
          if (FAILED.includes(asset.status)) throw new Error(asset.error || '成片合成失败');
          if (asset.status === 'completed') return current;
        }
        throw new Error('合成等待超时，请刷新页面查看');
      }

      const settings = kind === 'video' ? videoSettings : imageSettings;
      const count = options.count ?? settings.count;
      const fallbackCamera = project?.assets?.video?.[slot]?.input?.camera ?? project?.plan?.shots?.find(s => s.id === slot)?.camera;
      const cameraId = kind === 'video' ? (options.camera ?? shotCameras[slot] ?? fallbackCamera ?? 'auto') : undefined;
      const camObj = kind === 'video' ? modelCatalog?.cameraMovements?.find(c => c.id === cameraId) : undefined;
      const effectivePrompt =
        kind === 'video' && camObj && camObj.id !== 'auto' && camObj.promptHint && !promptText.includes(camObj.name)
          ? `【${camObj.name}】${promptText}`
          : promptText;
      const shotObj = kind === 'video' ? options.shot ?? project?.plan?.shots?.find(s => s.id === slot) : undefined;
      const body = {
        prompt: effectivePrompt,
        model: settings.model,
        count,
        ...(kind === 'video' ? {
          resolution: videoSettings.resolution,
          camera: cameraId,
          ...(shotObj?.targetDuration ? { duration: shotObj.targetDuration } : {}),
        } : {}),
      };
      await api(`${endpoint}/quote`, body);
      const reply = await api<Project & { taskIds: string[] }>(`${endpoint}/generate`, { ...body, requestKey: options.requestKey || crypto.randomUUID() });
      setProject(reply);
      const ids = reply.taskIds;

      for (let i = 0; i < 160 + ids.length * 80; i++) {
        await sleep(350);
        const current = await api<Project>(`/projects/${projectId}`);
        setProject(current);
        const mine = (current.versions[kind][slot] || []).filter(item => ids.includes(item.id));
        if (mine.length < ids.length || mine.some(item => isWorking(item))) continue;
        const done = mine.filter(item => item.status === 'completed');
        const failed = mine.filter(item => FAILED.includes(item.status));
        if (!done.length) throw new Error(failed[0]?.error || '生成失败，请调整提示词后重试');
        if (failed.length) setError(`${failed.length} 个候选生成失败：${failed[0].error || '未返回原因'}`);
        // Market convention: the first draw is selected automatically; later re-draws wait for the user to pick.
        const hasSelection = (current.versions[kind][slot] || []).some(item => item.confirmed && item.status === 'completed');
        if (!hasSelection) {
          const confirmed = await api<Project>(`${endpoint}/confirm`, { taskId: done[0].id });
          setProject(confirmed);
          return confirmed;
        }
        return current;
      }
      throw new Error('生成等待超时，请刷新页面查看');
    } finally {
      setSlotBusy(prev => ({ ...prev, [key]: false }));
    }
  }

  async function ensureBreakdown(projectId: string, styleId?: string): Promise<Project> {
    let current = await api<Project>(`/projects/${projectId}`);
    if (styleId && current.style !== styleId) {
      current = await api<Project>(`/projects/${projectId}/style`, { style: styleId });
    }
    if (!current.plan) {
      if (!current.analysis || current.analysis.status === 'failed') {
        const chosenTextModel = modelCatalog?.text?.find(m => m.id === analysisModel);
        const retrySuffix = current.analysis?.status === 'failed' ? '-' + Date.now() : '';
        await api<Project>(`/projects/${projectId}/analysis/main/generate`, {
          requestKey: `analysis-${projectId}${retrySuffix}`.slice(0, 90),
          expectedAnalysis: analysisConfig?.selected,
          ...(analysisModel ? { analysisModel, analysisModelName: chosenTextModel?.name || analysisModel } : {}),
          ...(chosenTextModel?.real ? { automatic:true } : {}),
        });
      }
      while (!current.plan) {
        await sleep(500);
        current = await api<Project>(`/projects/${projectId}`);
        setProject(current);
        if (current.plan) break;
        if (!isWorking(current.analysis)) {
          throw new Error(current.analysis?.error || '任务已停止，请查看分析记录');
        }
      }
    }
    return current;
  }

  // The launch endpoint already owns analysis. Observe that job even when a partial
  // plan was saved. Reopening an unfinished project must never submit it again.
  async function runAutoPilot(targetId:string) {
    if(autoRunning.current)return;
    autoRunning.current=true;
    setError('');
    const active=()=>workflowRoute.current===targetId;
    const endpoint='/projects/'+targetId;
    try {
      setAutoStage({step:1,text:'1/5 分析原片与角色…'});
      let current=await api<Project>(endpoint);
      async function observe(){
        await sleep(900);
        if(!active())throw Error('自动制作已暂停，回到原项目可继续。');
        current=await api<Project>(endpoint);
        if(active())setProject(current);
      }
      while(isWorking(current.analysis))await observe();
      if(!active())return;
      if(!current.plan || (current.analysis && current.analysis.status!=='completed')){
        throw Error(current.analysis?.error||'分析尚未完成，请先核实原任务。');
      }
      const script=current.plan;
      const ownEdits=project?.id===targetId && !!project.plan;
      const steps=[
        {kind:'role',items:script.characters,step:2,title:'生成角色'},
        {kind:'frame',items:script.shots,step:3,title:'生成首帧'},
        {kind:'video',items:script.shots,step:4,title:'生成分镜视频'},
      ] as const;
      for(const {kind,items,step,title} of steps){
        for(const [n,item] of items.entries()){
          if(!active())return;
          const slot=item.id;
          const asset=()=>current.assets[kind][slot];
          if(asset()?.confirmed)continue;
          setAutoStage({step,text:step+'/5 '+title+' · '+(n+1)+' / '+items.length});
          while(isWorking(asset()))await observe();
          if(!active())return;
          const prior=asset();
          if(prior?.confirmed)continue;
          if(prior && ['needs_review','result_error'].includes(prior.status))throw Error(prior.error||'已有待核实的生成记录，请先核对原任务。');
          const done=current.versions[kind][slot]?.find(v=>v.status==='completed');
          if(done){
            current=await api<Project>(endpoint+'/'+kind+'/'+slot+'/confirm',{taskId:done.id});
            setProject(current);
            continue;
          }
          const shot='framePrompt' in item?item:undefined;
          const prompt=(ownEdits&&prompts[kind+':'+slot]) ||
            ('appearance' in item ? item.appearance || item.name :
              (kind==='frame'?item.framePrompt:item.videoPrompt) || [item.scene,item.action||item.title,item.lighting].filter(Boolean).join('，'));
          const camera=(ownEdits&&shotCameras[slot])||shot?.camera;
          const settings=kind==='video'?videoSettings:imageSettings;
          const selected=(kind==='video'?modelCatalog?.video:modelCatalog?.image)?.find(m=>m.id===settings.model);
          if(!selected || !selected.counts?.includes(1))throw Error('请先选择支持单次生成一份素材的模型。');
          current=await generateAndAutoConfirm(targetId,kind,slot,prompt,{
            count:1,shot,camera:modelCatalog?.cameraMovements?.some(c=>c.id===camera)?camera:'auto',
            requestKey:'autopilot-'+kind+'-'+slot+'-'+(prior?.id||'initial'),
          });
        }
      }
      if(!active())return;
      setAutoStage({step:5,text:'5/5 合成最终成片与字幕…'});
      while(isWorking(current.film))await observe();
      if(!active())return;
      if(current.film&&['result_error','needs_review'].includes(current.film.status))throw Error(current.film.error||'请先核实上次合成任务。');
      if(current.film?.status!=='completed'){
        current=await generateAndAutoConfirm(targetId,'film','main','',{
          audioMode:current.audioMode,requestKey:'autopilot-film-main-'+(current.film?.id||'initial'),
        });
      }
      if(active()){setProject(current);navigate(projectUrl(targetId,'film'));}
    } catch (e) {
      if(active())setError((e as Error).message);
    } finally {
      setAutoStage(null);
      autoRunning.current=false;
    }
  }

  async function handleAuditStoryboard() {
    if (!project?.plan) return;
    setAuditing(true);
    setError('');
    try {
      const report = await api<any>(`/projects/${project.id}/audit`, {
        method: 'POST',
        body: JSON.stringify({ videoModel: videoSettings.model }),
      });
      setAuditReport(report);
    } catch (e: any) {
      setError(e?.message || '分镜质检失败');
    } finally {
      setAuditing(false);
    }
  }

  async function handleFixAuditShots() {
    if (!project?.plan || !auditReport?.lowScoreShotIds?.length) return;
    setFixingAudit(true);
    setError('');
    try {
      const res = await api<{ project: Project; fixedCount: number; audit: any }>(`/projects/${project.id}/audit/fix`, {
        method: 'POST',
        body: JSON.stringify({
          videoModel: videoSettings.model,
          modelId: analysisModel,
          shotIds: auditReport.lowScoreShotIds,
        }),
      });
      setProject(res.project);
      if (res.project.plan) {
        const nextPrompts: Record<string, string> = {};
        const nextCams: Record<string, string> = {};
        for (const s of res.project.plan.shots) {
          nextPrompts[`frame:${s.id}`] = s.framePrompt;
          nextPrompts[`video:${s.id}`] = s.videoPrompt;
          if (s.camera) nextCams[s.id] = s.camera;
        }
        setPrompts(prev => ({ ...prev, ...nextPrompts }));
        setShotCameras(prev => ({ ...prev, ...nextCams }));
      }
      setAuditReport(res.audit);
    } catch (e: any) {
      setError(e?.message || '一键 AI 修复低分镜失败');
    } finally {
      setFixingAudit(false);
    }
  }

  async function runBatchKind(kind: 'role' | 'frame' | 'video') {
    if (!project?.plan) return;
    await run(
      kind === 'role' ? '正在批量生成角色立绘' : kind === 'frame' ? '正在批量生成分镜首帧' : '正在批量生成分镜视频',
      async () => {
        let current = project;
        if (kind === 'role') {
          for (const r of current.plan!.characters) {
            current = await generateAndAutoConfirm(current.id, 'role', r.id, prompts[`role:${r.id}`] ?? r.appearance);
          }
        } else if (kind === 'frame') {
          for (const s of current.plan!.shots) {
            current = await generateAndAutoConfirm(current.id, 'frame', s.id, prompts[`frame:${s.id}`] ?? s.framePrompt);
          }
        } else {
          for (const s of current.plan!.shots) {
            const camera = shotCameras[s.id] ?? current.assets?.video?.[s.id]?.input?.camera ?? s.camera ?? 'auto';
            current = await generateAndAutoConfirm(current.id, 'video', s.id, prompts[`video:${s.id}`] ?? s.videoPrompt, { camera });
          }
        }
      },
    );
  }

  const draft = project?.id===id && project?.source && !project.plan && !project.analysis ? project : null;
  const creating = !id || !!draft;
  const plan = id && project?.id===id ? project.plan : null;
  const hasAuto = Boolean((plan as any)?.delivery);
  useEffect(()=>{
    setManualDelivery(false);
    if (hasAuto) setScriptViewMode('delivery');
  },[project?.id,hasAuto]);
  const rolesReadyCount = plan ? plan.characters.filter(r => project?.assets.role[r.id]?.confirmed).length : 0;
  const framesReadyCount = plan ? plan.shots.filter(s => project?.assets.frame[s.id]?.confirmed).length : 0;
  const videosReadyCount = plan ? plan.shots.filter(s => project?.assets.video[s.id]?.confirmed).length : 0;
  const allVideosReady = Boolean(plan && videosReadyCount === plan.shots.length);
  const filmReady = project?.film?.status === 'completed' && Boolean(project.film.file);
  const anyAssetGenerated = Boolean(
    project && (Object.values(project.assets.role).length || Object.values(project.assets.frame).length),
  );
  const anyFrameOrVideoGenerated = Boolean(
    project && (Object.values(project.assets.frame).length || Object.values(project.assets.video).length),
  );
  const currentRatioObj = (modelCatalog?.aspectRatios || []).find(r => r.id === (project?.aspectRatio || '9:16')) || {
    id: project?.aspectRatio || '9:16',
    name: project?.aspectRatio === '16:9' ? '16:9 横屏' : project?.aspectRatio === '1:1' ? '1:1 方屏' : '9:16 竖屏',
    width: project?.aspectRatio === '16:9' ? 1280 : project?.aspectRatio === '1:1' ? 960 : 720,
    height: project?.aspectRatio === '16:9' ? 720 : project?.aspectRatio === '1:1' ? 960 : 1280,
  };

  const roleNames = (shot: Shot) =>
    shot.characters.map(cid => plan?.characters.find(r => r.id === cid)?.name).filter(Boolean).join('、') || '空镜';

  const isOverview = currentStepSlug === 'overview';
  const showScript = isOverview || currentStepSlug === 'script';
  const showCharacters = isOverview || currentStepSlug === 'characters';
  const showFrames = isOverview || currentStepSlug === 'frames';
  const showVideos = isOverview || currentStepSlug === 'videos';
  const showFilm = isOverview || currentStepSlug === 'film';
  const showStoryboard = showFrames || showVideos;

  const currentVideoModel = modelCatalog?.video?.find(m => m.id === videoSettings.model) || modelCatalog?.video?.[0];
  const currentVideoAllowedSeconds = currentVideoModel?.allowedSeconds?.length ? currentVideoModel.allowedSeconds : [5, 10];
  const currentVideoMinSec = Math.min(...currentVideoAllowedSeconds);
  const currentVideoMaxSec = Math.max(...currentVideoAllowedSeconds);
  const hasAnyActiveVideo = Boolean(
    project?.plan?.shots?.some(s => {
      const v = project.assets.video[s.id];
      return v && !FAILED.includes(v.status);
    }) || (project?.film && !FAILED.includes(project.film.status)),
  );
  const shortShotsCount = (project?.plan?.shots || []).filter(s => (s.targetDuration ?? (s.end - s.start)) < currentVideoMinSec).length;

  const handleSmartMergeShots = async () => {
    if (!project) return;
    setError('');
    setBusy('正在按视频模型时长智能合并短镜…');
    try {
      const updated = await api<Project>(`/projects/${project.id}/merge-shots`, {
        videoModel: videoSettings.model,
        allowedSeconds: currentVideoAllowedSeconds,
      });
      setProject(updated);
      if (updated.plan) {
        const nextPrompts: Record<string, string> = {};
        for (const r of updated.plan.characters) nextPrompts[`role:${r.id}`] = r.appearance;
        for (const s of updated.plan.shots) {
          nextPrompts[`frame:${s.id}`] = s.framePrompt;
          nextPrompts[`video:${s.id}`] = s.videoPrompt;
        }
        setPrompts(nextPrompts);
      }
    } catch (e: any) {
      setError(e?.message || '智能合并短镜失败');
    } finally {
      setBusy('');
    }
  };

  const handleMergeShotNext = async (shotId: string) => {
    if (!project) return;
    setError('');
    setBusy('正在合并相邻分镜…');
    try {
      const updated = await api<Project>(`/projects/${project.id}/shots/${shotId}/merge-next`, {
        videoModel: videoSettings.model,
        allowedSeconds: currentVideoAllowedSeconds,
      });
      setProject(updated);
      if (updated.plan) {
        setPrompts(prev => {
          const next = { ...prev };
          for (const s of updated.plan!.shots) {
            next[`video:${s.id}`] = s.videoPrompt;
          }
          return next;
        });
      }
    } catch (e: any) {
      setError(e?.message || '合并分镜失败');
    } finally {
      setBusy('');
    }
  };

  const handleSetShotDuration = async (shotId: string, duration: number) => {
    if (!project) return;
    setError('');
    try {
      const updated = await api<Project>(`/projects/${project.id}/shots/${shotId}/duration`, { duration });
      setProject(updated);
    } catch (e: any) {
      setError(e?.message || '更新时长失败');
    }
  };

  function jumpToStep(stepNum: number) {
    setActiveNavStep(stepNum);
    if (stepNum === 1) {
      navigate(root);
      return;
    }
    if (!id) return;
    const slugMap: Record<number, StepSlug> = {
      2: 'script',
      3: 'characters',
      4: 'frames',
      5: 'videos',
      6: 'film',
    };
    navigate(projectUrl(id, slugMap[stepNum] || 'script'));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleSaveScript(advanceToCharacters = false) {
    if (!id || !plan || !scriptDraft) return;
    await run('正在保存剧本', async () => {
      const updated = await api<Project>(`/projects/${id}/script`, {
        title: scriptDraft.title,
        hook: scriptDraft.hook,
        continuity: scriptDraft.continuity,
        scriptText: scriptDraft.scriptText,
        shots: plan.shots.map(s => {
          const d = scriptDraft.shots[s.id];
          return {
            id: s.id,
            title: d?.title ?? s.title,
            scene: d?.scene ?? s.scene ?? '',
            action: d?.action ?? s.action ?? '',
            speaker: d?.speaker ?? s.speaker ?? '旁白',
            caption: d?.caption ?? s.caption,
            audio: d?.audio ?? s.audio ?? '',
          };
        }),
      });
      setProject(updated);
      syncPlanToLocalDrafts(updated);
      if (advanceToCharacters) jumpToStep(3);
    });
  }

  function buildFullScriptExportText(curPlan: NonNullable<Project['plan']>, markdown: boolean): string {
    const lines: string[] = [];
    if (markdown) {
      lines.push(`# ${curPlan.title}`);
      lines.push('');
      lines.push(`- **总时长**：${curPlan.duration.toFixed(1)} 秒 · **共 ${curPlan.shots.length} 场**`);
      if (curPlan.hook) lines.push(`- **开场钩子**：${curPlan.hook}`);
      if (curPlan.continuity) lines.push(`- **画风与连续性**：${curPlan.continuity}`);
      lines.push('');
      lines.push('## 出场人物与商品主体');
      for (const c of curPlan.characters) {
        lines.push(`- **${c.name}**（${c.kind === 'product' ? '商品/道具' : '人物'} · \`${c.id}\`）：${c.appearance}`);
      }
      lines.push('');
      lines.push('## 分镜剧本');
      for (const s of curPlan.shots) {
        lines.push(`### SHOT ${s.id}｜${s.title}（${s.start}s – ${s.end}s）`);
        const meta = [s.shotSize && `景别：${s.shotSize}`, s.angle && `机位：${s.angle}`, s.lighting && `光影：${s.lighting}`, s.emotion && `情绪：${s.emotion}`, s.transition && `转场：${s.transition}`].filter(Boolean);
        if (meta.length) lines.push(`- **镜头语言**：${meta.join(' · ')}`);
        if (s.scene) lines.push(`- **场景**：${s.scene}`);
        lines.push(`- **动作剧情**：${s.action || s.framePrompt}`);
        if (s.caption) lines.push(`- **${s.speaker || '旁白'}**：“${s.caption}”`);
        if (s.audio) lines.push(`- **音效氛围**：${s.audio}`);
        lines.push(`- **首帧提示词**：${s.framePrompt}`);
        lines.push(`- **视频提示词**：${s.videoPrompt}`);
        lines.push('');
      }
      return lines.join('\n');
    }
    return scriptDraft?.scriptText || formatPlainScript(curPlan);
  }

  function downloadTextFile(filename: string, content: string) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function syncPlanToLocalDrafts(updated: Project) {
    if (!updated.plan) return;
    const shotsMap: Record<string, { title: string; scene: string; action: string; speaker: string; caption: string; audio: string }> = {};
    const nextPrompts: Record<string, string> = {};
    for (const r of updated.plan.characters) {
      nextPrompts[`role:${r.id}`] = r.appearance;
    }
    for (const s of updated.plan.shots) {
      shotsMap[s.id] = {
        title: s.title,
        scene: s.scene || '',
        action: s.action || s.framePrompt,
        speaker: s.speaker || '旁白',
        caption: s.caption || '',
        audio: s.audio || '',
      };
      nextPrompts[`frame:${s.id}`] = s.framePrompt;
      nextPrompts[`video:${s.id}`] = s.videoPrompt;
    }
    setPrompts(nextPrompts);
    setScriptDraft({
      projectId: updated.id,
      title: updated.plan.title,
      hook: updated.plan.hook || '',
      continuity: updated.plan.continuity || '',
      scriptText: formatPlainScript(updated.plan),
      shots: shotsMap,
    });
    setScriptDirty(false);
    setScriptSavedNotice(true);
  }

  async function handleRewriteScript(preset?: { theme?: string; productName?: string; sellingPoints?: string; storyline?: string; audienceTone?: string }) {
    const effectiveTheme = (preset?.theme ?? rewriteTheme).trim();
    const effectiveProduct = (preset?.productName ?? rewriteProductName).trim();
    const effectiveSelling = (preset?.sellingPoints ?? rewriteSellingPoints).trim();
    const effectiveStory = (preset?.storyline ?? rewriteStoryline).trim();
    const effectiveTone = (preset?.audienceTone ?? rewriteAudienceTone).trim();
    if (!id || (!effectiveTheme && !effectiveProduct && !effectiveSelling && !effectiveStory)) return;
    await run('正在调用文本模型按产品卖点与剧情走线生成二创剧本', async () => {
      const updated = await api<Project>(`/projects/${id}/script/rewrite`, {
        theme: effectiveTheme,
        productName: effectiveProduct,
        sellingPoints: effectiveSelling,
        storyline: effectiveStory,
        audienceTone: effectiveTone,
        language: rewriteLanguage,
        rebuildCharacters: rewriteRebuildChars && !anyAssetGenerated,
        ...(analysisModel ? { modelId: analysisModel } : {}),
      });
      setProject(updated);
      syncPlanToLocalDrafts(updated);
    });
  }

  function jumpToShotCard(stepNum: 4 | 5, shotId: string) {
    jumpToStep(stepNum);
    setShotFilter('all');
    setTimeout(() => {
      document.getElementById(`shot-card-${shotId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  }

  async function handleRestoreOriginalScript() {
    if (!id) return;
    await run('正在还原原片拆解剧本', async () => {
      const updated = await api<Project>(`/projects/${id}/script/restore`, {});
      setProject(updated);
      syncPlanToLocalDrafts(updated);
    });
  }

  async function handleAddCharacter(e: React.FormEvent) {
    e.preventDefault();
    if (!id || !newRoleName.trim() || !newRoleAppearance.trim()) return;
    await run('正在添加识别人物', async () => {
      const updated = await api<Project>(`/projects/${id}/characters`, {
        name: newRoleName.trim(),
        appearance: newRoleAppearance.trim(),
        shots: newRoleShots,
      });
      setProject(updated);
      setNewRoleName('');
      setNewRoleAppearance('');
      setNewRoleShots([]);
      setShowAddRole(false);
    });
  }

  async function handleUploadProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!id || !productName.trim() || !productFile) return;
    await run('正在上传并锁定商品主体图', async () => {
      const form = new FormData();
      form.append('file', productFile);
      form.append('name', productName.trim());
      if (productAppearance.trim()) form.append('appearance', productAppearance.trim());
      form.append('shots', JSON.stringify(productShots));
      const updated = await api<Project>(`/projects/${id}/subjects/upload`, form);
      setProject(updated);
      setProductName('');
      setProductAppearance('');
      setProductShots([]);
      setProductFile(null);
      if (productPreviewUrl) URL.revokeObjectURL(productPreviewUrl);
      setProductPreviewUrl('');
      setShowUploadProduct(false);
    });
  }

  async function handleRemoveCharacter(roleId: string) {
    if (!id) return;
    await run('正在移除人物', async () => {
      const updated = await api<Project>(`/projects/${id}/characters/${roleId}`, undefined, 'DELETE');
      setProject(updated);
    });
  }

  async function handleToggleShotCharacter(shot: Shot, roleId: string) {
    if (!id) return;
    const exists = shot.characters.includes(roleId);
    const next = exists ? shot.characters.filter(cid => cid !== roleId) : [...shot.characters, roleId];
    await run('正在更新出镜人物', async () => {
      const updated = await api<Project>(`/projects/${id}/shots/${shot.id}/characters`, { characters: next });
      setProject(updated);
    });
  }

  async function selectCandidate(kind: 'role' | 'frame' | 'video', slot: string, taskId: string) {
    if (!id) return;
    const key = `${kind}:${slot}`;
    setSlotBusy(prev => ({ ...prev, [key]: true }));
    setError('');
    try {
      const updated = await api<Project>(`/projects/${id}/${kind}/${slot}/confirm`, { taskId });
      setProject(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSlotBusy(prev => ({ ...prev, [key]: false }));
    }
  }

  function renderModelBar(mode: 'image' | 'video', rightSlot?: React.ReactNode, embedded = false) {
    const models = modelCatalog?.[mode] || [];
    if (!models.length && !rightSlot) return null;
    const settings = mode === 'video' ? videoSettings : imageSettings;
    const setSettings = mode === 'video' ? setVideoSettings : setImageSettings;
    const activeModel = models.find(m => m.id === settings.model) || models[0];
    const unit = mode === 'video' ? '段' : '张';

    return (
      <div className={`gen-toolbar ${embedded ? 'is-embedded' : ''}`} aria-label={mode === 'video' ? '视频生成模型设置' : '图像生成模型设置'}>
        <div className="gen-toolbar-group">
          {activeModel && (
            <>
              <span className="gen-toolbar-label">{mode === 'video' ? '视频模型' : '生图模型'}</span>
              <select
                aria-label={mode === 'video' ? '选择视频模型' : '选择生图模型'}
                className="gen-model-select"
                value={activeModel.id}
                disabled={Boolean(autoStage)}
                onChange={e => {
                  const nextModel = models.find(m => m.id === e.target.value) || models[0];
                  setSettings(prev => ({
                    model: nextModel.id,
                    count: nextModel.counts.includes(prev.count) ? prev.count : nextModel.defaultCount,
                    ...(mode === 'video' ? { resolution: nextModel.resolutions?.[0] || '720p' } : {}),
                  }));
                }}
              >
                {models.map(m => {
                  const unitRate = mode === 'video' && settings.resolution && m.resolutionPrices?.[settings.resolution] != null
                    ? m.resolutionPrices[settings.resolution]
                    : m.rate;
                  const priceLabel = typeof unitRate === 'number' && unitRate > 0 ? ` · ¥${unitRate.toFixed(2)}/${unit}` : '';
                  return (
                    <option key={m.id} value={m.id}>
                      {m.name}{m.tag ? ` · ${m.tag}` : ''}{priceLabel}
                    </option>
                  );
                })}
              </select>
            </>
          )}

          {mode === 'video' && activeModel?.resolutions && (
            <div className="gen-seg-group">
              <span className="gen-toolbar-divider" aria-hidden="true" />
              <span className="gen-toolbar-label">清晰度</span>
              <div className="gen-seg-control">
                {activeModel.resolutions.map(res => (
                  <button
                    key={res}
                    type="button"
                    className={`gen-seg-btn ${settings.resolution === res ? 'is-active' : ''}`}
                    disabled={Boolean(autoStage)}
                    onClick={() => setSettings(prev => ({ ...prev, resolution: res }))}
                  >
                    {res}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeModel && (
            <div className="gen-seg-group">
              <span className="gen-toolbar-divider" aria-hidden="true" />
              <span className="gen-toolbar-label">抽卡数</span>
              <div className="gen-seg-control">
                {activeModel.counts.map(n => (
                  <button
                    key={n}
                    type="button"
                    className={`gen-seg-btn ${settings.count === n ? 'is-active' : ''}`}
                    disabled={Boolean(autoStage)}
                    onClick={() => setSettings(prev => ({ ...prev, count: n }))}
                  >
                    {n} {unit}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {rightSlot && <div className="gen-toolbar-right">{rightSlot}</div>}
      </div>
    );
  }

  function renderCandidateStrip(kind: 'role' | 'frame' | 'video', slot: string, locked: boolean) {
    const list = (project?.versions?.[kind]?.[slot] || []).filter(item => item.status !== 'failed');
    if (!list.length) return null;
    const activeIdx = list.findIndex(item => item.confirmed && item.status === 'completed');
    const current = activeIdx >= 0 ? list[activeIdx] : list[list.length - 1];
    const unit = kind === 'video' ? '段' : '张';

    return (
      <div className="candidate-strip" aria-label="候选版本选择">
        <div className="candidate-strip-head">
          <span className="candidate-strip-title">
            {activeIdx >= 0 ? `已采用 V${activeIdx + 1}` : '待选择版本'}
            {current?.input?.model ? ` · ${current.input.model}` : ''}
            {current?.input?.resolution ? ` ${current.input.resolution}` : ''}
            {current?.input?.cameraName && current.input.camera !== 'auto' ? ` · ${current.input.cameraName}` : ''}
          </span>
          <span className="candidate-strip-hint">
            共 {list.length} {unit}候选{locked ? '（已锁定）' : ' · 点击切换采用'}
          </span>
        </div>
        <div className="candidate-thumbs">
          {list.map((ver, idx) => {
            const isAdopted = ver.confirmed && ver.status === 'completed';
            const working = isWorking(ver);
            return (
              <button
                key={ver.id}
                type="button"
                className={`candidate-thumb ${isAdopted ? 'is-adopted' : ''} ${working ? 'is-working' : ''}`}
                disabled={working || Boolean(autoStage) || (locked && !ver.file)}
                onClick={() => {
                  if (locked) {
                    if (ver.file) setPreview({ file: ver.file, video: kind === 'video' });
                    return;
                  }
                  if (!isAdopted && ver.status === 'completed') {
                    void selectCandidate(kind, slot, ver.id);
                  } else if (ver.file) {
                    setPreview({ file: ver.file, video: kind === 'video' });
                  }
                }}
                title={
                  working
                    ? `V${idx + 1} 生成中…`
                    : locked
                      ? `V${idx + 1} · 点击放大预览`
                      : isAdopted
                        ? `当前已采用 V${idx + 1} · 点击放大预览`
                        : `点击选用 V${idx + 1}（${ver.input?.model || ''}）`
                }
              >
                {ver.file ? (
                  kind === 'video' ? (
                    <video src={ver.file} muted playsInline preload="metadata" />
                  ) : (
                    <img src={ver.file} alt={`候选 V${idx + 1}`} />
                  )
                ) : (
                  <span className="candidate-thumb-loading">
                    <Loader2 size={13} className="spin" />
                  </span>
                )}
                <span className="candidate-ver-tag">V{idx + 1}</span>
                {isAdopted && (
                  <span className="candidate-check-dot" aria-label="已采用">
                    <Check size={9} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const navSteps = [
    {
      num: 1,
      title: '导入原片',
      meta: id ? '已导入' : '待上传',
      done: Boolean(id),
      enabled: true,
    },
    {
      num: 2,
      title: (plan as any)?.workflow==='analysis'?'分镜分析':(plan as any)?.workflow==='adapt'?'改编精修':'剧本定稿',
      meta: plan ? `${plan.shots.length} 镜脚本` : '待拆解',
      done: Boolean(plan && !scriptDirty),
      enabled: Boolean(id && plan),
    },
    {
      num: 3,
      title: '画风与主体',
      meta: plan ? `${rolesReadyCount}/${plan.characters.length} 项` : '待拆解',
      done: Boolean(plan && plan.characters.length > 0 && rolesReadyCount === plan.characters.length),
      enabled: Boolean(id && plan),
    },
    {
      num: 4,
      title: '分镜首帧',
      meta: plan ? `${framesReadyCount}/${plan.shots.length} 镜` : '待生成',
      done: Boolean(plan && framesReadyCount === plan.shots.length),
      enabled: Boolean(id && plan),
    },
    {
      num: 5,
      title: '分镜视频',
      meta: plan ? `${videosReadyCount}/${plan.shots.length} 段` : '待生成',
      done: Boolean(plan && videosReadyCount === plan.shots.length),
      enabled: Boolean(id && plan),
    },
    {
      num: 6,
      title: '合成成片',
      meta: filmReady ? '已合成' : '待合成',
      done: Boolean(filmReady),
      enabled: Boolean(id && plan),
    },
  ];

  const reviewing = hasAuto && currentStepSlug==='script' && scriptViewMode==='delivery' && !manualDelivery;
  const productionActions = <>
          {id && plan && !filmReady && (
            <button
              type="button"
              className="ghost-btn is-accent"
              disabled={Boolean(autoStage) || Boolean(busy)}
              onClick={() => {if(!embedded||window.confirm('将使用当前模型继续生成未完成的角色、首帧、视频和成片，按实际调用计费。确认继续？'))void runAutoPilot(id);}}
              title="自动完成当前项目尚未生成的全部步骤"
            >
              <Zap size={13} />
              {rolesReadyCount === 0 && framesReadyCount === 0 ? '一键全自动出片' : '自动完成剩余步骤'}
            </button>
          )}
          {id && plan && allVideosReady && (
            <button
              type="button"
              className="ghost-btn"
              disabled={Boolean(autoStage) || Boolean(slotBusy['film:main'])}
              onClick={() => void generateAndAutoConfirm(id, 'film', 'main', '')}
            >
              {slotBusy['film:main'] || isWorking(project.film) ? <Loader2 size={13} className="spin" /> : <Film size={13} />}
              {filmReady ? '重新合成' : '合成成片'}
            </button>
          )}
  </>;
  return (
    <div className={'studio-shell recon-studio-shell'+(creating?' vc-home':'')+(reviewing?' ad-review':'')}>
      {/* Minimal Modern Top Navigation */}
      <header className="studio-topbar">
        <div className="topbar-left">
          <Link to={embedded ? (phone ? '/' : '/app') : root} className="brand-link">
            <img src="/brand/lingxu-mascot.webp?v=4" alt="" />
            <strong>灵序 AI</strong>
          </Link>
          <span className="brand-divider" style={{ margin: '0 6px' }}>/</span>
          <Link to={root} className="brand-feature"><Clapperboard size={15} /> 视频创作</Link>
        </div>

        <div className="topbar-right">
          {embedded && (
            <Link to={phone?'/':'/app'} className="ghost-btn">
              {phone?'返回首页':'返回工作台'}
            </Link>
          )}
          {reviewing && id ? (
            <details className="review-tools"
              onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}
              onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}>
              <summary className="ghost-btn"><Layers/>创作工具<ChevronDown/></summary>
              <div onClick={e=>{if((e.target as HTMLElement).closest('button'))e.currentTarget.closest('details')!.open=false;}}>
                <strong>剧本与分段</strong>
                <button onClick={()=>setScriptViewMode('screenplay')}>纯文本剧本</button>
                <button onClick={()=>setScriptViewMode('table')}>分镜脚本表</button>
                <button onClick={()=>setManualDelivery(true)}>手动分段与旧进度</button>
                <button onClick={()=>{setScriptViewMode('screenplay');setRewritePanelOpen(true);}}>剧情与卖点二创</button>
                <strong>继续制作</strong>
                {navSteps.slice(2).map(step=><button key={step.num} disabled={!step.enabled}
                  onClick={()=>step.num===3 && scriptDirty?void handleSaveScript(true):jumpToStep(step.num)}>
                  {step.num===3 && scriptDirty?'保存剧本并进入画风与主体':step.title}
                </button>)}
                <button onClick={()=>navigate(projectUrl(id,'overview'))}>单页全览</button>
                {productionActions}
              </div>
            </details>
          ) : productionActions}
          {id && !creating && (
            <Link to={root} className="ghost-btn">
              <ArrowLeft size={13} /> 新建
            </Link>
          )}
          <select
            aria-label="项目记录"
            disabled={!!busy || !!autoStage}
            className="project-switcher"
            value={creating?'':id || ''}
            onChange={e => {setImportTab('video');navigate(e.target.value ? projectUrl(e.target.value) : root);}}
          >
            <option value="">项目记录 ({history.length})</option>
            {history.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
      </header>

      {/* 6-Step Commercial Workflow Navigation */}
      {!creating && !reviewing && project?.id===id && <nav className="workflow-stepper" aria-label="创作步骤导航">
        <div className="workflow-stepper-inner">
          {navSteps.map((step, idx) => {
            const slugByStep: Record<number, StepSlug> = { 2: 'script', 3: 'characters', 4: 'frames', 5: 'videos', 6: 'film' };
            const isCurrent = !id ? step.num === 1 : !isOverview && currentStepSlug === slugByStep[step.num];
            return (
              <React.Fragment key={step.num}>
                <button
                  type="button"
                  className={`stepper-item ${step.done ? 'is-done' : ''} ${isCurrent ? 'is-active' : ''}`}
                  disabled={!step.enabled}
                  onClick={() => jumpToStep(step.num)}
                >
                  <span className="stepper-badge">
                    {step.done ? <Check size={11} /> : `0${step.num}`}
                  </span>
                  <span className="stepper-label">{step.title}</span>
                  <span className="stepper-meta">{step.meta}</span>
                </button>
                {idx < navSteps.length - 1 && (
                  <span className={`stepper-connector ${step.done ? 'is-done' : ''}`} aria-hidden="true" />
                )}
              </React.Fragment>
            );
          })}
          {id && plan && (
            <button
              type="button"
              className={`stepper-overview-btn ${isOverview ? 'is-active' : ''}`}
              onClick={() => navigate(projectUrl(id, isOverview ? 'characters' : 'overview'))}
              title="切换分步独立视图与单页全览工作台"
            >
              <Layers size={12} />
              {isOverview ? '单页全览中' : '单页全览'}
            </button>
          )}
        </div>
      </nav>}

      <main className="studio-main">
        {/* Global notifications */}
        {error && <div className="toast-banner is-error" role="alert"><span>{error}</span><button onClick={() => setError('')}><X size={14} /></button></div>}
        {autoStage && (
          <div className="autopilot-floating" role="status">
            <div className="autopilot-floating-info">
              <Loader2 size={16} className="spin" />
              <strong>{autoStage.text}</strong>
              <span className="autopilot-pct">{Math.round((autoStage.step / 5) * 100)}%</span>
            </div>
            <div className="autopilot-track">
              <span style={{ width: `${(autoStage.step / 5) * 100}%` }} />
            </div>
          </div>
        )}
        {!autoStage && busy && (
          <div className="toast-banner" role="status"><Loader2 size={15} className="spin" /> <span>{busy}…</span></div>
        )}

        {/* ================================================================ */}
        {/* Video and script entry share the same workspace. A project with only a source is a draft. */}
        {creating && (
          <section className="vc-workspace">
            <div className="vc-heading">
              <h1>视频创作工作台</h1>
              <div className="vc-tabs" role="group" aria-label="创作入口">
                <button type="button" aria-pressed={importTab==='video'} disabled={!!busy}
                  onClick={()=>setImportTab('video')}><Film size={17}/>视频创作</button>
                <button type="button" aria-pressed={importTab==='script'} disabled={!!busy}
                  onClick={()=>setImportTab('script')}><FileText size={17}/>剧本直导</button>
              </div>
            </div>
            <div hidden={importTab!=='video'}>
              <CreationDesk source={draft} models={modelCatalog?.text||[]} embedded={embedded}
                busy={busy||autoStage?.text||''} error={error} stage={stageSource} launch={launchVideo}
                initialMode={new URLSearchParams(location.search).get('mode')==='video'?'replicate':'analysis'}
                productionReady={!!modelCatalog?.image.some(m=>m.id===imageSettings.model&&m.counts.includes(1))&&!!modelCatalog.video.some(m=>m.id===videoSettings.model&&m.counts.includes(1))}
                productionNotice={[selectedStyle,imageSettings.model,videoSettings.model,videoSettings.resolution].join('/')}
                production={<div className="vc-generation">
                  <label>画面风格<select value={selectedStyle} onChange={e=>setSelectedStyle(e.target.value)}>
                    {styles.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                  </select></label>
                  <label>图像模型<select value={imageSettings.model} onChange={e=>setImageSettings({model:e.target.value,count:1})}>
                    {modelCatalog?.image.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                  </select></label>
                  <label>视频模型<select value={videoSettings.model} onChange={e=>{
                    const m=modelCatalog?.video.find(m=>m.id===e.target.value);
                    if(m)setVideoSettings({model:m.id,count:1,resolution:m.resolutions?.[0]});
                  }}>
                    {modelCatalog?.video.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
                  </select></label>
                  {!!currentVideoModel?.resolutions?.length&&<label>分辨率<select value={videoSettings.resolution}
                    onChange={e=>setVideoSettings(prev=>({...prev,resolution:e.target.value}))}>
                    {currentVideoModel.resolutions.map(r=><option key={r}>{r}</option>)}
                  </select></label>}
                </div>}/>
            </div>
            {importTab==='script' && <fieldset disabled={!!busy||!!autoStage} className="vc-script">
              <div className="vc-label"><h2><FileText size={20}/>导入剧本</h2><small>从文本创建分镜，无需原片</small></div>
                <div className="direct-script-box">
                  <div className="direct-script-top">
                    <input
                      aria-label="剧本标题"
                      className="direct-script-title"
                      value={directScriptTitle}
                      onChange={e => setDirectScriptTitle(e.target.value)}
                      placeholder="剧本标题（默认取首行）"
                    />
                    <div className="direct-script-actions-mini">
                      <select
                        aria-label="生成视频模型"
                        className="direct-script-aspect"
                        value={videoSettings.model}
                        onChange={e => {
                          const model=modelCatalog?.video.find(m=>m.id===e.target.value);
                          if(model)setVideoSettings({model:model.id,count:1,resolution:model.resolutions?.[0]});
                        }}
                      >
                        {(modelCatalog?.video || []).map(m => {
                          const rangeText = m.allowedSeconds?.length
                            ? `${Math.min(...m.allowedSeconds)}-${Math.max(...m.allowedSeconds)}s`
                            : '5-10s';
                          return (
                            <option key={m.id} value={m.id}>
                              {m.name}（单镜 {rangeText}）
                            </option>
                          );
                        })}
                      </select>
                      <select
                        aria-label="画幅比例"
                        className="direct-script-aspect"
                        value={directScriptAspect}
                        onChange={e => setDirectScriptAspect(e.target.value as '9:16' | '16:9' | '1:1')}
                      >
                        <option value="9:16">9:16 竖屏</option>
                        <option value="16:9">16:9 横屏</option>
                        <option value="1:1">1:1 方图</option>
                      </select>
                      <button type="button" className="btn-secondary" onClick={() => scriptFileInput.current?.click()}>
                        读取 .txt/.md 剧本
                      </button>
                      <button
                        type="button"
                        className="btn-accent-soft"
                        onClick={() => {
                          setDirectScriptTitle('清晨咖啡店偶遇');
                          setDirectScriptText(
                            '【第 1 场｜0s–5s｜推门入店｜日间 · 街角咖啡馆 · 晨光】\n' +
                            '出镜：林夏\n' +
                            '画面：清晨阳光斜照进玻璃窗，林夏推开木门走进咖啡馆，眼神四处张望。\n' +
                            '林夏：“请问刚才是你落下的笔记本吗？”\n' +
                            '音效：风铃清脆响声、轻快木吉他背景音乐\n\n' +
                            '【第 2 场｜5s–10s｜递还笔记｜日间 · 靠窗木桌 · 暖光】\n' +
                            '出镜：林夏、顾沉\n' +
                            '画面：顾沉抬头露出惊讶微笑，起身接过牛皮笔记本，两人隔着木桌相视。\n' +
                            '顾沉：“太感谢了，这本子我找了一早上。”\n' +
                            '音效：咖啡机蒸汽声、纸张轻触声'
                          );
                        }}
                      >
                        填入示例剧本
                      </button>
                    </div>
                  </div>
                  <textarea
                    aria-label="纯文本剧本内容"
                    className="direct-script-textarea"
                    rows={8}
                    value={directScriptText}
                    onChange={e => setDirectScriptText(e.target.value)}
                    placeholder={'直接粘贴剧本或小说片段（按空行自动拆场，也支持「第1场」「出镜：」「画面：」「角色：台词」「音效：」格式）…'}
                  />
                  <input
                    ref={scriptFileInput}
                    hidden
                    type="file"
                    accept=".txt,.md,text/plain,text/markdown"
                    onChange={async e => {
                      const f = e.target.files?.[0];
                      if (f) {
                        const text = await f.text();
                        setDirectScriptText(text);
                        if (!directScriptTitle) setDirectScriptTitle(f.name.replace(/\.(txt|md)$/i, ''));
                      }
                      e.target.value = '';
                    }}
                  />
                  <div className="import-action-bar">
                    <button
                      type="button"
                      className="btn-primary-action is-lg"
                      disabled={!directScriptText.trim()}
                      onClick={() => void run('正在解析剧本并生成分镜', async () => {
                        const created = await api<Project>('/projects/from-script', {
                          title: directScriptTitle,
                          scriptText: directScriptText,
                          aspectRatio: directScriptAspect,
                          videoModel: videoSettings.model,
                        });
                        setHistory(prev => [{ id: created.id, name: created.title }, ...prev.filter(h => h.id !== created.id)]);
                        navigate(projectUrl(created.id, 'script'));
                      })}
                    >
                      <Wand2 size={15} />
                      <span>生成分镜剧本</span>
                      <ArrowRight size={15} />
                    </button>
                  </div>
                </div>
            </fieldset>}
            {history.some(row=>row.id!==draft?.id) && <div className="vc-recent">
              <h2>最近项目</h2>
              <div>{history.filter(row=>row.id!==draft?.id).slice(0,3).map(row=>
                <Link key={row.id} to={projectUrl(row.id)} onClick={e=>{if(busy||autoStage)e.preventDefault();else setImportTab('video');}}>
                  <Clapperboard size={17}/><span>{row.name}</span><ArrowRight size={16}/>
                </Link>)}</div>
            </div>}
          </section>
        )}

        {/* ================================================================ */}
        {/* STEP 2: Gallery-Grade Single-Page Storyboard Workbench           */}
        {/* ================================================================ */}
        {id && !creating && !plan && (
          <section className="bento-card loading-state-card">
            {project?.id!==id ? (
              <div role="status"><Loader2 className="spin"/> 正在读取项目…</div>
            ) : project.analysis && ['needs_review','result_error'].includes(project.analysis.status) ? (
              <div><h2>{project.analysis.status==='result_error'?'分镜结果未通过校验':'原任务待核实'}</h2><p>{project.analysis.error}</p><p>保留原有任务和已完成步骤，未重新提交。</p></div>
            ) : project?.analysis?.status === 'failed' && project.analysis.input.automatic ? (
              <div><h2>自动拉片中断</h2><p>{project.analysis.error}</p>
                <button type="button" className="btn-secondary" disabled={Boolean(busy)}
                  onClick={()=>void run('恢复任务',async()=>{
                    const {modelId,goal,limit,language,workflow}=project.analysis!.input;
                    await api('/projects/'+id+'/analysis/main/generate',{automatic:true,analysisModel:modelId,workflow,goal,limit,language,requestKey:crypto.randomUUID()});
                    if(workflow==='replicate')void runAutoPilot(id);
                  })}>恢复未完成步骤</button></div>
            ) : project?.analysis?.status === 'failed' ? (
              <div style={{ width: '100%' }}>
                <h2>拆解失败：{project.analysis.error || '视频拉片拆解失败'}</h2>
                <p style={{ marginBottom: 12 }}>可切换其他文本模型后直接重试，无需重新导入原片</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <select
                    aria-label="重试拆解文本模型"
                    className="script-rewrite-model-select"
                    value={analysisModel}
                    onChange={e => setAnalysisModel(e.target.value)}
                    disabled={!modelCatalog?.text?.length || Boolean(busy)}
                  >
                    {(modelCatalog?.text || []).map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name}{m.tag ? ` · ${m.tag}` : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-primary-action"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      if (modelCatalog?.text?.some(m=>m.real && m.id===analysisModel) &&
                        !window.confirm('将按批次分析音画并生成分段导演稿。每批分析、必要的画面复核、全片剧情及每段导演稿分别计费。确认继续？')) return;
                      void run('正在重新拆解参考视频', async () => { await ensureBreakdown(id); });
                    }}
                  >
                    <RefreshCw size={14} /> 重新拆解
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => navigate('/video-reconstruction')}
                  >
                    <ArrowLeft size={14} /> 返回导入原片
                  </button>
                </div>
              </div>
            ) : (
              <div className="analysis-progress-wrap">
                {project?.analysis?.input?.automatic && <ol className="ad-progress" aria-label="处理步骤">
                  {['检测原片','分批分析','合并与分段',...(project.analysis.input.workflow==='analysis'?[]:['生成导演稿']),'交付校验'].map((name,n)=>{
                    const percent=Number(project.analysis?.input.progressPercent || 0);
                    const step=(project.analysis?.input.workflow==='analysis'?[20,56,93]:[20,56,60,93]).filter(v=>percent>=v).length;
                    return <li key={name} aria-current={step===n?'step':undefined} className={step>n?'done':''}>
                      <b>{step>n?<Check size={14}/>:n+1}</b>{name}</li>;
                  })}
                </ol>}
                <div className="analysis-progress-head" role="status">
                  <Loader2 size={24} className="spin" />
                  <div className="analysis-progress-titles">
                    <h2>{project?.analysis?.input?.progressMessage || 'AI 正在拆解参考视频分镜与角色…'}</h2>
                    <p>
                      当前模型：{project?.analysis?.input?.model || analysisModel || '自动选择'} · 已用时{' '}
                      {String(Math.floor(analysisElapsed / 60)).padStart(2, '0')}:
                      {String(analysisElapsed % 60).padStart(2, '0')}
                    </p>
                  </div>
                  <span className="analysis-progress-pct">
                    {Number.isFinite(Number(project?.analysis?.input?.progressPercent))
                      ? `${Math.max(5, Math.min(100, Number(project?.analysis?.input?.progressPercent)))}%`
                      : '进行中'}
                  </span>
                </div>
                {project?.analysis?.input?.automatic && <p className="ad-background">{project.analysis.input.workflow==='replicate'?'原片已保存。请保持当前页面打开，以便自动衔接后续制作。':'原片已保存，可以离开页面。返回项目即可查看进度。'}</p>}
                <div className="analysis-progress-track">
                  <div
                    className="analysis-progress-fill"
                    style={{
                      width: `${Math.max(
                        8,
                        Math.min(
                          100,
                          Number(project?.analysis?.input?.progressPercent) || 0,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </section>
        )}

        {id && plan && (
          <div className="storyboard-page">
            {/* Project Context Strip (Only shown in Overview mode to avoid double headers in per-step views) */}
            {isOverview && (
              <section id="section-project-bar" className="project-bar">
                <div className="project-bar-left">
                  <h1>{plan.title}</h1>
                  <span className="project-meta-inline">
                    {plan.characters.length} 位人物 · {plan.shots.length} 镜 · {plan.duration.toFixed(1)} 秒 · {styles.find(s => s.id === project.style)?.name || project.style}
                  </span>
                </div>
              </section>
            )}

            {/* STEP 6: Completed Film Showcase or Pre-Synthesis Panel */}
            {showFilm && (
              filmReady && project.film?.file ? (
                <section id="section-film" className="film-showcase" aria-label="成片预览">
                  <div className="film-showcase-player">
                    <video src={project.film.file} controls playsInline>
                      <track src={project.film.file + '?captions=1'} label="字幕" srcLang="zh" kind="captions" default />
                    </video>
                  </div>
                  <div className="film-showcase-body">
                    <div className="showcase-badge"><Check size={13} /> 复刻成片已就绪</div>
                    <h2>{plan.title} · 完整复刻成片</h2>
                    <p>
                      已将 {plan.shots.length} 段分镜视频与台词字幕合成为 {plan.duration.toFixed(1)} 秒成片（{currentRatioObj.name} · {currentRatioObj.width} × {currentRatioObj.height} MP4 · {project.film.input?.audioMode === 'mute' ? '静音字幕版' : '保留原片音轨'}）。
                      若想调整某一段画面或切换音轨模式，可在下方切换后点「重新合成」。
                    </p>
                    {modelCatalog?.audioModes && (
                      <div className="gen-seg-group" style={{ marginTop: '10px' }}>
                        <span className="gen-toolbar-label">成片音轨</span>
                        <div className="gen-seg-control">
                          {modelCatalog.audioModes.map(am => {
                            const active = (project.audioMode || 'original') === am.id;
                            return (
                              <button
                                key={am.id}
                                type="button"
                                className={`gen-seg-btn ${active ? 'is-active' : ''}`}
                                disabled={Boolean(autoStage) || Boolean(slotBusy['film:main'])}
                                onClick={() => void run('正在切换音轨模式并重新合成', async () => {
                                  await api<Project>(`/projects/${id}/audio-mode`, { audioMode: am.id });
                                  await generateAndAutoConfirm(id, 'film', 'main', '', { audioMode: am.id, force: true });
                                })}
                                title={am.description}
                              >
                                {am.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="showcase-actions">
                      <a className="btn-download-hero" href={project.film.file + '?download=1'}>
                        <Download size={16} /> 下载成片 MP4
                      </a>
                      <button
                        type="button"
                        className="btn-glass"
                        onClick={() => setPreview({ file: project.film!.file!, video: true, caption: project.film!.file! + '?captions=1' })}
                      >
                        <Play size={14} /> 全屏预览
                      </button>
                    </div>
                  </div>
                </section>
              ) : !isOverview ? (
                <section id="section-film" className="film-pending-card">
                  <div className="section-bar">
                    <div className="section-bar-title">
                      <div>
                        <h2>合成最终成片（{currentRatioObj.name} · {currentRatioObj.width} × {currentRatioObj.height}）</h2>
                        <p>当前分镜视频已完成 {videosReadyCount}/{plan.shots.length} 段；全部就绪后即可一键拼接为带字幕 MP4 成片</p>
                      </div>
                    </div>
                    <div className="section-bar-btns">
                      {modelCatalog?.audioModes && (
                        <div className="gen-seg-group">
                          <span className="gen-toolbar-label">音轨</span>
                          <div className="gen-seg-control">
                            {modelCatalog.audioModes.map(am => {
                              const active = (project.audioMode || 'original') === am.id;
                              return (
                                <button
                                  key={am.id}
                                  type="button"
                                  className={`gen-seg-btn ${active ? 'is-active' : ''}`}
                                  disabled={Boolean(autoStage) || Boolean(busy)}
                                  onClick={() => void run('正在切换音轨模式', async () => {
                                    setProject(await api<Project>(`/projects/${id}/audio-mode`, { audioMode: am.id }));
                                  })}
                                  title={am.description}
                                >
                                  {am.name}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                      {!allVideosReady && (
                        <button type="button" className="btn-secondary" onClick={() => jumpToStep(5)}>
                          <ArrowLeft size={14} /> 返回生成分镜视频
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-primary-action"
                        disabled={!allVideosReady || Boolean(autoStage) || Boolean(slotBusy['film:main'])}
                        onClick={() => void generateAndAutoConfirm(id, 'film', 'main', '', { audioMode: project.audioMode || 'original', force: true })}
                      >
                        {slotBusy['film:main'] || isWorking(project.film) ? <Loader2 size={14} className="spin" /> : <Film size={14} />}
                        合成最终成片
                      </button>
                    </div>
                  </div>
                </section>
              ) : null
            )}

            {/* STEP 2: Plain-Text Screenplay & Script Finalization (Apple HIG Single Unified Surface) */}
            {showScript && scriptDraft && (
            <section id="section-script" className="studio-section">
              {isOverview && (
                <div className="section-bar">
                  <div className="section-bar-title">
                    <h2>分场剧本</h2>
                  </div>
                </div>
              )}

              {/* Analysis Mode & Multi-Level Linkage Summary Bar */}
              <div className="analysis-summary-strip">
                <div className="analysis-summary-left">
                  <span className={`analysis-mode-badge ${(plan as any).analysisMode === 'keyframes' ? 'is-fallback' : 'is-direct'}`}>
                    {hasAuto ? ((plan as any).analysisMode === 'precise_local' ? '本机检测 · 需复核' : '自动拉片与分段交付')
                      : (plan as any).analysisMode === 'video_url'
                      ? '完整音视频直传分析'
                      : (plan as any).analysisMode === 'video_url_compressed'
                        ? '轻量音视频直传分析（保留人声音轨）'
                        : (plan as any).analysisMode === 'gemini_file'
                          ? 'Gemini 完整音视频文件分析'
                          : (plan as any).analysisMode === 'keyframes'
                            ? '关键帧拼图兜底分析'
                            : '原片剧本拆解结果'}
                  </span>
                  {(plan as any).analysisFallbackReason && (
                    <span className="analysis-fallback-hint" title={(plan as any).analysisFallbackReason}>
                      直传降级原因：{(plan as any).analysisFallbackReason}
                    </span>
                  )}
                  <span className="analysis-summary-meta">
                    共 {plan.shots.length} 镜 · {plan.characters.length} 个主体 · {plan.duration.toFixed(1)} 秒
                  </span>
                </div>
                <div className="analysis-summary-right">
                  <button
                    type="button"
                    className={`btn-mini ${rewritePanelOpen ? '' : 'is-primary'}`}
                    onClick={() => setRewritePanelOpen(v => !v)}
                  >
                    <Sparkles size={12} /> {rewritePanelOpen ? '收起二创面板' : '按产品卖点 & 剧情走线二创'}
                  </button>
                  <button type="button" className="btn-mini" onClick={() => jumpToStep(3)}>
                    {plan.characters.length?`锁定 ${plan.characters.length} 个主体`:'设置画风与主体'} <ArrowRight size={12} />
                  </button>
                </div>
              </div>

              {/* Structured Product Selling Points & Storyline Rewrite Workbench (Collapsible) */}
              {rewritePanelOpen && !reviewing && (
              <div className="script-rewrite-card">
                <div className="script-rewrite-card-head">
                  <div className="script-rewrite-card-title">
                    <Sparkles size={14} />
                    <strong>产品卖点 & 剧情走线二创工作台</strong>
                    <span className="script-rewrite-card-sub">保留原片高完播切镜节奏与时长，按你的产品卖点与剧情走线重写全片剧本、台词与分镜提示词</span>
                  </div>
                  <div className="script-rewrite-presets">
                    {[
                      {
                        label: '痛点反转带货',
                        storyline: '前3秒抛出现实生活痛点冲突 → 中段情绪爆发/意外反转 → 自然植入产品演示核心功效 → 结局逆袭焕新 + 口播引导下单',
                        audienceTone: '真实生活感、先抑后扬、强反差种草',
                      },
                      {
                        label: '剧情软植入种草',
                        storyline: '日常人物冲突开场 → 关键时刻用产品化解尴尬/痛点 → 周围人惊艳追问产品 → 结尾自然种草留白',
                        audienceTone: '轻喜剧节奏、代入感强、不生硬',
                      },
                      {
                        label: '悬疑爽剧改编',
                        storyline: '开场抛出强悬念钩子 → 误会升级与压迫感拉满 → 关键证据/产品道具逆转局势 → 高燃打脸收尾',
                        audienceTone: '电影级张力、节奏紧凑、高爽感',
                      },
                    ].map(preset => (
                      <button
                        key={preset.label}
                        type="button"
                        className="tbl-camera-chip"
                        disabled={Boolean(busy) || Boolean(autoStage)}
                        onClick={() => {
                          setRewriteStoryline(preset.storyline);
                          setRewriteAudienceTone(preset.audienceTone);
                        }}
                        title="点击一键填入该剧情走线模板"
                      >
                        模板：{preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="script-rewrite-grid-top">
                  <label className="script-rewrite-field">
                    <span>产品 / 品牌名称</span>
                    <input
                      aria-label="产品或品牌名称"
                      value={rewriteProductName}
                      onChange={e => setRewriteProductName(e.target.value)}
                      placeholder="例如：Monbrizz 五宝茶 / 玻色因紧致精华"
                    />
                  </label>
                  <label className="script-rewrite-field">
                    <span>目标受众与情绪基调</span>
                    <input
                      aria-label="目标受众与情绪基调"
                      value={rewriteAudienceTone}
                      onChange={e => setRewriteAudienceTone(e.target.value)}
                      placeholder="例如：25-40岁职场女性、先抑后扬、真实种草感"
                    />
                  </label>
                  <label className="script-rewrite-field">
                    <span>口播 / 台词语言</span>
                    <select
                      aria-label="口播台词语言"
                      value={rewriteLanguage}
                      onChange={e => setRewriteLanguage(e.target.value)}
                    >
                      <option value="中文">中文（默认）</option>
                      <option value="英文（English）">英文（English）</option>
                      <option value="西班牙语（Español）">西班牙语（Español）</option>
                      <option value="日语（日本語）">日语（日本語）</option>
                      <option value="保持原片语言">保持原片语言</option>
                    </select>
                  </label>
                </div>

                <div className="script-rewrite-grid-body">
                  <label className="script-rewrite-field">
                    <span>核心产品卖点 / 痛点 / 种草话术</span>
                    <textarea
                      aria-label="核心产品卖点"
                      rows={3}
                      value={rewriteSellingPoints}
                      onChange={e => setRewriteSellingPoints(e.target.value)}
                      placeholder="粘贴产品核心功效、成分、价格优势、用户痛点、必提口播卖点或品牌名（不限字数）…"
                    />
                  </label>
                  <label className="script-rewrite-field">
                    <span>目标剧情走线 / 反转设计</span>
                    <textarea
                      aria-label="目标剧情走线"
                      rows={3}
                      value={rewriteStoryline}
                      onChange={e => setRewriteStoryline(e.target.value)}
                      placeholder="描述你想要的剧情推进，例如：开场遭遇熬夜垮脸被同事嘲笑 → 闺蜜推荐产品演示质地吸收 → 7天后逆袭惊艳全场 → 引导点击下方链接…"
                    />
                  </label>
                </div>

                <div className="script-rewrite-card-foot">
                  <label className="script-rewrite-checkbox" title={anyAssetGenerated ? '已有生成的人物立绘或分镜图，为避免素材错位已自动锁定原主体' : '勾选后将同步把第 03 步主体/商品卡替换为你的新产品与新角色'}>
                    <input
                      type="checkbox"
                      checked={rewriteRebuildChars && !anyAssetGenerated}
                      disabled={Boolean(anyAssetGenerated) || Boolean(busy) || Boolean(autoStage)}
                      onChange={e => setRewriteRebuildChars(e.target.checked)}
                    />
                    <span>
                      同步重构主体与商品卡
                      {anyAssetGenerated ? '（已生成立绘/首帧，当前仅改写剧情与台词）' : '（自动把原片主体替换为你的产品与新角色）'}
                    </span>
                  </label>
                  <div className="script-rewrite-foot-actions">
                    <select
                      aria-label="二创改写文本模型"
                      className="script-rewrite-model-select"
                      value={analysisModel}
                      onChange={e => setAnalysisModel(e.target.value)}
                      disabled={!modelCatalog?.text?.length || Boolean(busy) || Boolean(autoStage)}
                    >
                      {(modelCatalog?.text || []).map(m => (
                        <option key={m.id} value={m.id}>
                          {m.name}{m.tag ? ` · ${m.tag}` : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn-primary-action"
                      disabled={(!rewriteProductName.trim() && !rewriteSellingPoints.trim() && !rewriteStoryline.trim() && !rewriteTheme.trim()) || Boolean(busy) || Boolean(autoStage)}
                      onClick={() => void handleRewriteScript()}
                    >
                      <Wand2 size={13} /> 按卖点与走线生成二创剧本
                    </button>
                  </div>
                </div>
              </div>
              )}

              {/* Unified Document Card (Toolbar + Plain Text or Table) */}
              <div className="plain-script-doc">
                {!reviewing && <div className="plain-script-toolbar">
                  <div className="plain-script-toolbar-left">
                    <div className="gen-seg-control" aria-label="剧本视图切换">
                      <button
                        type="button"
                        className={`gen-seg-btn ${scriptViewMode === 'screenplay' ? 'is-active' : ''}`}
                        aria-pressed={scriptViewMode === 'screenplay'}
                        onClick={() => setScriptViewMode('screenplay')}
                      >
                        纯文本剧本
                      </button>
                      <button
                        type="button"
                        className={`gen-seg-btn ${scriptViewMode === 'table' ? 'is-active' : ''}`}
                        aria-pressed={scriptViewMode === 'table'}
                        onClick={() => setScriptViewMode('table')}
                      >
                        分镜脚本表
                      </button>
                      <button
                        type="button"
                        className={`gen-seg-btn ${scriptViewMode === 'delivery' ? 'is-active' : ''}`}
                        aria-pressed={scriptViewMode === 'delivery'}
                        onClick={() => setScriptViewMode('delivery')}
                      >
                        {hasAuto?(manualDelivery?'手动分段':'分镜工作台'):'分段交付'}
                      </button>
                    </div>
                    <span className="plain-script-meta">
                      {scriptViewMode === 'delivery'
                        ? `来自分镜脚本表 · ${plan.shots.length} 镜 · ${plan.duration.toFixed(1)} 秒`
                        : `共 ${plan.shots.length} 场 · ${plan.duration.toFixed(1)} 秒 · ${scriptDraft.scriptText.length} 字`}
                    </span>
                    {scriptDirty && <span className="script-status-tag is-dirty">未保存</span>}
                    {!scriptDirty && scriptSavedNotice && <span className="script-status-tag is-saved"><Check size={11} /> 已保存</span>}
                  </div>
                  {scriptViewMode === 'delivery' && hasAuto && <button type="button" className="btn-mini"
                    onClick={()=>setManualDelivery(v=>!v)}>{manualDelivery?'返回分镜工作台':'手动分段与旧进度'}</button>}
                  {scriptViewMode !== 'delivery' && <div className="plain-script-actions">
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => {
                        const text = buildFullScriptExportText(plan, false);
                        void navigator.clipboard?.writeText(text).then(() => {
                          setScriptCopied(true);
                          setTimeout(() => setScriptCopied(false), 1800);
                        });
                      }}
                    >
                      {scriptCopied ? <Check size={12} /> : <FileText size={12} />}
                      {scriptCopied ? '已复制' : '复制剧本'}
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => downloadTextFile(`${plan.title || '提取剧本'}.txt`, buildFullScriptExportText(plan, false))}
                    >
                      <Download size={12} /> 导出 TXT
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => downloadTextFile(`${plan.title || '提取剧本'}.md`, buildFullScriptExportText(plan, true))}
                    >
                      <Download size={12} /> 导出 MD
                    </button>
                    {(plan as any).originalPlan && (
                      <button
                        type="button"
                        className="btn-mini"
                        disabled={Boolean(busy) || Boolean(autoStage)}
                        onClick={() => void handleRestoreOriginalScript()}
                        title="恢复到最初拆解出来的原片剧本版本"
                      >
                        <RefreshCw size={12} /> 还原原片剧本
                      </button>
                    )}
                    <button
                      type="button"
                      className={scriptDirty ? 'btn-mini is-primary' : 'btn-mini'}
                      disabled={!scriptDirty || Boolean(busy) || Boolean(autoStage)}
                      onClick={() => void handleSaveScript(false)}
                    >
                      <Save size={12} /> 保存剧本
                    </button>
                  </div>}
                </div>}

                {scriptViewMode === 'delivery' ? (
                  hasAuto && !manualDelivery ? <React.Fragment key={project.id}>
                    <AutoDelivery id={project.id} api={api} models={modelCatalog?.text || []}/>
                  </React.Fragment> : scriptDraft.projectId === project.id && <React.Fragment key={project.id}>
                    <Delivery
                      projectId={project.id}
                      source={project.hasSource === false ? '' : project.source}
                      duration={plan.duration}
                      input={{
                        aspectRatio: project.aspectRatio,
                        style: styles.find(style => style.id === project.style)?.name,
                        continuity: scriptDraft.continuity,
                        characters: plan.characters,
                        shots: plan.shots.map(shot => ({
                          ...shot, ...scriptDraft.shots[shot.id],
                          camera: shotCameras[shot.id] ?? shot.camera,
                          framePrompt: prompts['frame:' + shot.id] ?? shot.framePrompt,
                          videoPrompt: prompts['video:' + shot.id] ?? shot.videoPrompt,
                        })),
                      }}
                    />
                  </React.Fragment>
                ) : scriptViewMode === 'screenplay' ? (
                  <textarea
                    aria-label="纯文本剧本正文"
                    className="plain-script-editor"
                    rows={18}
                    spellCheck={false}
                    value={scriptDraft.scriptText}
                    onChange={e => {
                      const val = e.target.value;
                      setScriptDraft(prev => prev ? { ...prev, scriptText: val } : prev);
                      setScriptDirty(true);
                      setScriptSavedNotice(false);
                    }}
                  />
                ) : (
                  <div className="sb-table-inner-scroll">
                    <table className="sb-table">
                      <thead>
                        <tr>
                          <th style={{ width: '112px' }}>场次 / 时长</th>
                          <th style={{ width: '124px' }}>原片参考</th>
                          <th style={{ width: '34%' }}>场景与画面剧情动作</th>
                          <th style={{ width: '28%' }}>说话人 / 台词旁白</th>
                          <th>音效 / BGM 氛围</th>
                        </tr>
                      </thead>
                      <tbody>
                        {plan.shots.map((shot, idx) => {
                          const origUrl = `/demo/projects/${project.id}/original/${shot.id}`;
                          const draftShot = scriptDraft.shots[shot.id] || {
                            title: shot.title,
                            scene: shot.scene || '',
                            action: shot.action || shot.framePrompt,
                            speaker: shot.speaker || '旁白',
                            caption: shot.caption || '',
                            audio: shot.audio || '',
                          };
                          const speakerOptions = ['旁白', ...plan.characters.map(c => c.name), '无对白'];
                          const updateShotDraft = (patch: Partial<typeof draftShot>) => {
                            setScriptDraft(prev => prev ? {
                              ...prev,
                              shots: { ...prev.shots, [shot.id]: { ...draftShot, ...patch } },
                            } : prev);
                            setScriptDirty(true);
                            setScriptSavedNotice(false);
                          };
                          return (
                            <tr key={shot.id}>
                              <td>
                                <div className="tbl-shot-meta">
                                  <span className="sb-shot-num">第 {idx + 1} 场</span>
                                  <strong>{draftShot.title}</strong>
                                  <span className="tbl-shot-time">{shot.start}s – {shot.end}s（{Number((shot.end - shot.start).toFixed(1))}秒）</span>
                                  {shot.characters.length > 0 && (
                                    <div className="sb-cast-group" style={{ marginTop: '4px' }}>
                                      {shot.characters.map(cid => {
                                        const c = plan.characters.find(r => r.id === cid);
                                        return c ? (
                                          <button
                                            key={cid}
                                            type="button"
                                            className="shot-link-chip"
                                            onClick={() => jumpToStep(3)}
                                            title="点击前往第 03 步查看或锁定该主体立绘"
                                          >
                                            {c.name}
                                          </button>
                                        ) : null;
                                      })}
                                    </div>
                                  )}
                                </div>
                              </td>
                              <td>
                                {project.hasSource !== false ? (
                                  <button type="button" className="tbl-media-box is-sm" onClick={() => setPreview({ file: origUrl })}>
                                    <img src={origUrl} alt={`镜头 ${shot.id} 原片参考`} />
                                    <span className="viewport-tag">{shot.start}s</span>
                                  </button>
                                ) : (
                                  <div className="tbl-no-source">纯剧本模式</div>
                                )}
                              </td>
                              <td>
                                <div className="tbl-video-motion-cell">
                                  <input
                                    aria-label={`镜头 ${shot.id} 场景`}
                                    className="script-table-input"
                                    value={draftShot.scene}
                                    onChange={e => updateShotDraft({ scene: e.target.value })}
                                  />
                                  {(shot.shotSize || shot.angle || shot.lighting || shot.emotion || shot.transition) && (
                                    <div className="shot-cine-tags">
                                      {shot.shotSize && <span className="shot-cine-tag">景别：{shot.shotSize}</span>}
                                      {shot.angle && <span className="shot-cine-tag">机位：{shot.angle}</span>}
                                      {shot.lighting && <span className="shot-cine-tag">光影：{shot.lighting}</span>}
                                      {shot.emotion && <span className="shot-cine-tag">情绪：{shot.emotion}</span>}
                                      {shot.transition && <span className="shot-cine-tag">转场：{shot.transition}</span>}
                                    </div>
                                  )}
                                  <textarea
                                    aria-label={`镜头 ${shot.id} 画面与剧情动作`}
                                    className="script-table-textarea"
                                    rows={4}
                                    value={draftShot.action}
                                    onChange={e => updateShotDraft({ action: e.target.value })}
                                  />
                                </div>
                              </td>
                              <td>
                                <div className="tbl-video-motion-cell">
                                  <select
                                    aria-label={`镜头 ${shot.id} 说话人`}
                                    className="tbl-camera-select"
                                    value={speakerOptions.includes(draftShot.speaker) ? draftShot.speaker : '旁白'}
                                    onChange={e => updateShotDraft({ speaker: e.target.value })}
                                  >
                                    {speakerOptions.map(sp => <option key={sp} value={sp}>说话人：{sp}</option>)}
                                  </select>
                                  <textarea
                                    aria-label={`镜头 ${shot.id} 台词`}
                                    className="script-table-textarea"
                                    rows={2}
                                    placeholder="无台词则留空…"
                                    value={draftShot.caption}
                                    onChange={e => updateShotDraft({ caption: e.target.value })}
                                  />
                                </div>
                              </td>
                              <td>
                                <textarea
                                  aria-label={`镜头 ${shot.id} 音效氛围`}
                                  className="script-table-textarea"
                                  rows={3}
                                  value={draftShot.audio}
                                  onChange={e => updateShotDraft({ audio: e.target.value })}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {!isOverview && !reviewing && (
                <div className="step-footer-bar">
                  <button type="button" className="btn-secondary" onClick={() => jumpToStep(1)}>
                    <ArrowLeft size={14} /> 返回导入原片
                  </button>
                  <button
                    type="button"
                    className="btn-primary-action"
                    disabled={Boolean(busy) || Boolean(autoStage)}
                    onClick={() => (scriptDirty ? void handleSaveScript(true) : jumpToStep(3))}
                  >
                    <span>{scriptDirty ? '保存剧本并进入下一步：画风与人物' : `下一步：画风与人物 (${rolesReadyCount}/${plan.characters.length})`}</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </section>
            )}

            {/* STEP 3: Unified Style + Model + Multi-Character Recognition (Apple HIG) */}
            {showCharacters && (
            <section id="section-characters" className="studio-section">
              {isOverview && (
                <div className="section-bar">
                  <div className="section-bar-title">
                    <h2>画风与多人物立绘</h2>
                  </div>
                </div>
              )}

              <div className="cast-controls-card">
                <div className="compact-style-bar is-embedded" aria-label="目标画风选择">
                  <span className="compact-style-label">目标画风</span>
                  <div className="compact-style-list">
                    {styles.map(s => {
                      const active = project.style === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          aria-pressed={active}
                          disabled={Boolean(anyAssetGenerated) || Boolean(autoStage) || Boolean(busy)}
                          className={`compact-style-chip ${active ? 'is-selected' : ''}`}
                          onClick={() => void run('正在切换画风', async () => {
                            setProject(await api<Project>(`/projects/${id}/style`, { style: s.id }));
                          })}
                          title={anyAssetGenerated ? '已生成素材，画风已锁定' : s.description}
                        >
                          <img src={`/demo/fixtures/${s.image}.webp`} alt="" />
                          <span>{s.name}</span>
                          {active && <Check size={11} className="compact-style-check" />}
                        </button>
                      );
                    })}
                  </div>
                  {anyAssetGenerated && <span className="compact-style-lock">已锁定</span>}
                  {modelCatalog?.aspectRatios && (
                    <div className="gen-seg-group" style={{ marginLeft: 'auto' }}>
                      <span className="gen-toolbar-label">画幅</span>
                      <div className="gen-seg-control">
                        {modelCatalog.aspectRatios.map(ar => {
                          const active = (project.aspectRatio || '9:16') === ar.id;
                          return (
                            <button
                              key={ar.id}
                              type="button"
                              className={`gen-seg-btn ${active ? 'is-active' : ''}`}
                              disabled={Boolean(anyFrameOrVideoGenerated) || Boolean(autoStage) || Boolean(busy)}
                              onClick={() => void run('正在切换画幅比例', async () => {
                                setProject(await api<Project>(`/projects/${id}/aspect-ratio`, { aspectRatio: ar.id }));
                              })}
                              title={anyFrameOrVideoGenerated ? '已生成分镜，画幅已锁定' : ar.description}
                            >
                              {ar.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {renderModelBar(
                  'image',
                  <>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={Boolean(autoStage) || Boolean(busy)}
                      onClick={() => { setShowUploadProduct(v => !v); setShowAddRole(false); }}
                    >
                      <UploadCloud size={13} /> 上传商品图
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={Boolean(autoStage) || Boolean(busy)}
                      onClick={() => { setShowAddRole(v => !v); setShowUploadProduct(false); }}
                    >
                      <Plus size={13} /> 补充人物
                    </button>
                    <button
                      type="button"
                      className={rolesReadyCount === plan.characters.length ? 'btn-secondary' : 'btn-primary-action'}
                      disabled={Boolean(autoStage) || Boolean(busy) || plan.characters.length === 0}
                      onClick={() => void runBatchKind('role')}
                    >
                      <Sparkles size={13} />
                      {rolesReadyCount === plan.characters.length ? '重新生成全部主体' : '一键生成全部主体'}
                    </button>
                  </>,
                  true,
                )}
              </div>

              {showUploadProduct && (
                <form className="add-role-panel" onSubmit={e => void handleUploadProduct(e)}>
                  <div className="upload-product-row">
                    <button
                      type="button"
                      className="upload-product-thumb"
                      onClick={() => productFileInput.current?.click()}
                    >
                      {productPreviewUrl ? (
                        <img src={productPreviewUrl} alt="商品预览" />
                      ) : (
                        <>
                          <UploadCloud size={18} />
                          <span>选择商品图</span>
                        </>
                      )}
                    </button>
                    <input
                      ref={productFileInput}
                      hidden
                      type="file"
                      accept={'image/*,' + MOBILE_IMAGE_ACCEPT}
                      onChange={e => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        e.target.value = '';
                        void run('正在处理商品图', async () => {
                          const { file } = await normalizeImageFile(f, referenceImageOptions());
                          if (productPreviewUrl) URL.revokeObjectURL(productPreviewUrl);
                          setProductFile(file);
                          setProductPreviewUrl(URL.createObjectURL(file));
                          if (!productName) setProductName(f.name.replace(/\.[^.]+$/, '').slice(0, 30));
                        });
                      }}
                    />
                    <div className="upload-product-fields">
                      <div className="add-role-fields">
                        <label className="add-role-field">
                          <span>商品 / 主体名称</span>
                          <input
                            required
                            placeholder="如：冰滴手冲咖啡礼盒 / 哑光口红 #08"
                            value={productName}
                            onChange={e => setProductName(e.target.value)}
                          />
                        </label>
                        <label className="add-role-field is-wide">
                          <span>外观卖点描述（选填，用于提示词一致性）</span>
                          <input
                            placeholder="如：磨砂黑瓶身配烫金字体，保留原包装细节与材质反光"
                            value={productAppearance}
                            onChange={e => setProductAppearance(e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="add-role-footer">
                        <div className="add-role-shots">
                          <span>关联出镜镜头：</span>
                          {plan.shots.map((shot, shotIdx) => {
                            const locked = Boolean(project.assets.frame[shot.id] && project.assets.frame[shot.id].status !== 'failed');
                            const checked = productShots.includes(shot.id);
                            return (
                              <button
                                key={shot.id}
                                type="button"
                                disabled={locked}
                                className={`shot-bind-chip ${checked ? 'is-selected' : ''}`}
                                onClick={() => setProductShots(prev => (checked ? prev.filter(x => x !== shot.id) : [...prev, shot.id]))}
                              >
                                镜头 {shot.id}
                              </button>
                            );
                          })}
                        </div>
                        <div className="add-role-actions">
                          <button type="button" className="btn-mini" onClick={() => setShowUploadProduct(false)}>取消</button>
                          <button type="submit" className="btn-mini is-primary" disabled={!productFile || !productName.trim()}>
                            上传并锁定商品图
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </form>
              )}

              {showAddRole && (
                <form className="add-role-panel" onSubmit={e => void handleAddCharacter(e)}>
                  <div className="add-role-fields">
                    <label className="add-role-field">
                      <span>人物名称</span>
                      <input
                        required
                        placeholder="如：陈默 / 咖啡师 / 路人甲"
                        value={newRoleName}
                        onChange={e => setNewRoleName(e.target.value)}
                      />
                    </label>
                    <label className="add-role-field is-wide">
                      <span>外貌与服装特征</span>
                      <input
                        required
                        placeholder="描述发型、五官特征、上衣/外套颜色与道具，用于锁定跨镜头一致性"
                        value={newRoleAppearance}
                        onChange={e => setNewRoleAppearance(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="add-role-footer">
                    <div className="add-role-shots">
                      <span>关联出镜镜头：</span>
                      {plan.shots.map((shot, shotIdx) => {
                        const locked = Boolean(project.assets.frame[shot.id] && project.assets.frame[shot.id].status !== 'failed');
                        const checked = newRoleShots.includes(shot.id);
                        return (
                          <button
                            key={shot.id}
                            type="button"
                            disabled={locked}
                            className={`shot-bind-chip ${checked ? 'is-selected' : ''}`}
                            onClick={() => setNewRoleShots(prev => (checked ? prev.filter(x => x !== shot.id) : [...prev, shot.id]))}
                            title={locked ? '该镜头已生成首帧' : `绑定到镜头 ${shot.id}`}
                          >
                            镜头 {shot.id}
                          </button>
                        );
                      })}
                    </div>
                    <div className="add-role-actions">
                      <button type="button" className="btn-mini" onClick={() => setShowAddRole(false)}>取消</button>
                      <button type="submit" className="btn-mini is-primary">确认添加人物</button>
                    </div>
                  </div>
                </form>
              )}

              <div className="cast-grid">
                {plan.characters.map((role, roleIdx) => {
                  const asset = project.assets.role[role.id];
                  const key = `role:${role.id}`;
                  const busyHere = Boolean(slotBusy[key]) || isWorking(asset);
                  const lockedByFrame = (Object.values(project.assets.frame) as Asset[]).some(
                    f => f.status !== 'failed' && f.input.roles?.some((r: { slot: string }) => r.slot === role.id),
                  );
                  const usedInShots = plan.shots.filter(s => s.characters.includes(role.id)).map(s => `镜头 ${s.id}`).join(' · ') || '暂未绑定镜头';
                  const promptText = prompts[key] ?? role.appearance;
                  const isEditing = editingKey === key;

                  return (
                    <article key={role.id} className="cast-card">
                      <div className="cast-portrait">
                        {asset?.file ? (
                          <button type="button" className="portrait-frame" onClick={() => setPreview({ file: asset.file! })}>
                            <img src={asset.file} alt={role.name} />
                            <span className="media-badge is-ready"><Check size={11} /> 已锁定</span>
                          </button>
                        ) : (
                          <div className="portrait-empty">
                            {busyHere ? <Loader2 size={22} className="spin" /> : <ImageIcon size={22} />}
                            <span>{busyHere ? '生成中…' : '待生成'}</span>
                          </div>
                        )}
                      </div>

                      <div className="cast-info">
                        <div className="cast-header">
                          <div>
                            <div className="cast-name-row">
                              <span className={`cast-index ${role.kind === 'product' ? 'is-product' : ''}`}>
                                {role.kind === 'product' ? '商品主体' : `人物 #${roleIdx + 1}`}
                              </span>
                              <h3>{role.name}</h3>
                            </div>
                            <div className="cast-shots-links">
                              <span className="cast-shots">出镜：</span>
                              {plan.shots.filter(s => s.characters.includes(role.id)).length > 0 ? (
                                plan.shots
                                  .filter(s => s.characters.includes(role.id))
                                  .map(s => (
                                    <button
                                      key={s.id}
                                      type="button"
                                      className="shot-link-chip"
                                      onClick={() => jumpToShotCard(4, s.id)}
                                      title={`点击跳转到第 04 步分镜 SHOT ${s.id}`}
                                    >
                                      镜 {s.id}
                                    </button>
                                  ))
                              ) : (
                                <span className="cast-shots">暂未绑定镜头</span>
                              )}
                            </div>
                          </div>
                          {!lockedByFrame && (
                            <div className="cast-card-actions">
                              <button
                                type="button"
                                className={asset?.confirmed ? 'btn-mini' : 'btn-mini is-primary'}
                                disabled={busyHere || Boolean(autoStage)}
                                onClick={() => void generateAndAutoConfirm(id, 'role', role.id, promptText)}
                              >
                                {busyHere ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                                {asset?.file ? '重抽' : '生成立绘'}
                              </button>
                              <button
                                type="button"
                                className="btn-mini is-icon-only"
                                title="移除未锁定的角色"
                                disabled={busyHere || Boolean(autoStage) || Boolean(busy)}
                                onClick={() => void handleRemoveCharacter(role.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          )}
                        </div>

                        {isEditing && !lockedByFrame ? (
                          <div className="prompt-edit-box">
                            <textarea
                              aria-label={`${role.name} 人物设定`}
                              rows={2}
                              autoFocus
                              value={promptText}
                              onChange={e => setPrompts(prev => ({ ...prev, [key]: e.target.value }))}
                            />
                            <div className="prompt-edit-actions">
                              <button type="button" className="btn-mini" onClick={() => setEditingKey(null)}>完成</button>
                            </div>
                          </div>
                        ) : (
                          <div
                            className={`prompt-display ${!lockedByFrame ? 'is-editable' : ''}`}
                            onClick={() => { if (!lockedByFrame) setEditingKey(key); }}
                            title={lockedByFrame ? '角色已用于下游分镜首帧' : '点击微调人物设定提示词'}
                          >
                            <p>{promptText}</p>
                            {!lockedByFrame && <span className="edit-trigger"><Edit3 size={12} /> 微调设定</span>}
                          </div>
                        )}
                        {renderCandidateStrip('role', role.id, lockedByFrame)}
                      </div>
                    </article>
                  );
                })}
              </div>

              {!isOverview && (
                <div className="step-footer-bar">
                  <button type="button" className="btn-secondary" onClick={() => jumpToStep(2)}>
                    <ArrowLeft size={14} /> 上一步：剧本定稿
                  </button>
                  <button
                    type="button"
                    className={rolesReadyCount === plan.characters.length ? 'btn-primary-action' : 'btn-secondary'}
                    onClick={() => jumpToStep(4)}
                  >
                    <span>下一步：生成分镜首帧 ({framesReadyCount}/{plan.shots.length})</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </section>
            )}

            {/* STEP 4 & 5: Focused Frame / Video Step or Overview Table (Single Unified Surface — Apple HIG) */}
            {showStoryboard && (
            <section id="section-storyboard" className="studio-section">
              {isOverview && (
                <div className="section-bar">
                  <div className="section-bar-title">
                    <h2>分镜生产总表</h2>
                  </div>
                </div>
              )}

              <div className="sb-table-wrap">
                {showFrames && renderModelBar(
                  'image',
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={auditing || fixingAudit || Boolean(autoStage) || Boolean(busy)}
                      onClick={() => void handleAuditStoryboard()}
                      title="按 Seedance 2.5 / WAN 3.0 导演规范检查每个分镜的时长、首帧完整度、动态运镜、台词同步与敏感词"
                    >
                      {auditing ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />}
                      {auditing ? '质检中…' : '分镜质检'}
                    </button>
                    {!hasAnyActiveVideo && plan.shots.length > 1 && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={Boolean(autoStage) || Boolean(busy)}
                        onClick={() => void handleSmartMergeShots()}
                        title={`先按目标视频模型合法时长（${currentVideoMinSec}–${currentVideoMaxSec}s）合并过短分镜，省去多余首帧抽卡费用`}
                      >
                        <Sparkles size={13} />
                        {shortShotsCount > 0
                          ? `按 ${currentVideoMinSec}–${currentVideoMaxSec}s 合并短镜（${shortShotsCount} 镜过短）`
                          : `按 ${currentVideoMinSec}–${currentVideoMaxSec}s 合并连贯段`}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-primary-action"
                      disabled={Boolean(autoStage) || Boolean(busy) || rolesReadyCount < plan.characters.length}
                      onClick={() => void runBatchKind('frame')}
                      title={rolesReadyCount < plan.characters.length ? '请先在第 03 步生成并锁定全部角色立绘' : '批量生成全部镜头首帧'}
                    >
                      <Sparkles size={13} /> 一键生成全部首帧
                    </button>
                  </div>,
                  true,
                )}
                {showVideos && renderModelBar(
                  'video',
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={auditing || fixingAudit || Boolean(autoStage) || Boolean(busy)}
                      onClick={() => void handleAuditStoryboard()}
                      title="按 Seedance 2.5 / WAN 3.0 导演规范检查每个分镜的时长、首帧完整度、动态运镜、台词同步与敏感词"
                    >
                      {auditing ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />}
                      {auditing ? '质检中…' : '分镜质检'}
                    </button>
                    {!hasAnyActiveVideo && plan.shots.length > 1 && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={Boolean(autoStage) || Boolean(busy)}
                        onClick={() => void handleSmartMergeShots()}
                        title={`当前模型支持 ${currentVideoMinSec}–${currentVideoMaxSec} 秒，将相邻短镜合并为连贯多镜段落并自动生成导演级分镜提示词（保留已生成的开场首帧）`}
                      >
                        <Sparkles size={13} />
                        {shortShotsCount > 0
                          ? `按 ${currentVideoMinSec}–${currentVideoMaxSec}s 智能合并（${shortShotsCount} 镜过短）`
                          : `按 ${currentVideoMinSec}–${currentVideoMaxSec}s 合并连贯段`}
                      </button>
                    )}
                    <button
                      type="button"
                      className={isOverview ? 'btn-secondary' : 'btn-primary-action'}
                      disabled={Boolean(autoStage) || Boolean(busy) || framesReadyCount < plan.shots.length}
                      onClick={() => void runBatchKind('video')}
                      title={framesReadyCount < plan.shots.length ? '请先在第 04 步完成全部镜头首帧' : '批量生成全部分镜视频'}
                    >
                      <Film size={13} /> 一键生成全部视频
                    </button>
                  </div>,
                  true,
                )}
                {!isOverview ? (
                  <>
                  <div className="sb-filter-bar">
                    <div className="gen-seg-control" aria-label="分镜筛选">
                      <button
                        type="button"
                        className={`gen-seg-btn ${shotFilter === 'all' ? 'is-active' : ''}`}
                        onClick={() => setShotFilter('all')}
                      >
                        全部 ({plan.shots.length})
                      </button>
                      <button
                        type="button"
                        className={`gen-seg-btn ${shotFilter === 'pending' ? 'is-active' : ''}`}
                        onClick={() => setShotFilter('pending')}
                      >
                        待生成 ({plan.shots.filter(s => !(showVideos ? project.assets.video[s.id]?.confirmed : project.assets.frame[s.id]?.confirmed)).length})
                      </button>
                      {shortShotsCount > 0 && (
                        <button
                          type="button"
                          className={`gen-seg-btn ${shotFilter === 'short' ? 'is-active' : ''}`}
                          onClick={() => setShotFilter('short')}
                        >
                          过短镜头 &lt;{currentVideoMinSec}s ({shortShotsCount})
                        </button>
                      )}
                    </div>
                    <button type="button" className="btn-mini" onClick={() => jumpToStep(3)}>
                      <ArrowLeft size={11} /> 返回调整主体 ({rolesReadyCount}/{plan.characters.length})
                    </button>
                  </div>
                  {auditReport && (
                    <section className="audit-report-card" aria-label="分镜质检报告">
                      <div className="audit-report-head">
                        <div className="audit-report-title">
                          <span className={`audit-grade-badge is-${auditReport.grade.toLowerCase()}`}>
                            {auditReport.grade} 级 · {auditReport.averageScore} 分
                          </span>
                          <strong>{auditReport.summary}</strong>
                        </div>
                        <div className="audit-report-actions">
                          {auditReport.lowScoreShotIds.length > 0 && (
                            <button
                              type="button"
                              className="btn-accent-soft"
                              disabled={fixingAudit || Boolean(autoStage) || Boolean(busy)}
                              onClick={() => void handleFixAuditShots()}
                            >
                              {fixingAudit ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
                              {fixingAudit ? 'AI 修复中…' : `一键 AI 修复低分镜 (${auditReport.lowScoreShotIds.length})`}
                            </button>
                          )}
                          <button type="button" className="btn-mini" onClick={() => setAuditReport(null)} aria-label="收起质检报告">
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                      {auditReport.shots.some(s => s.issues.length > 0) && (
                        <div className="audit-issue-list">
                          {auditReport.shots
                            .filter(s => s.issues.length > 0)
                            .map(s => (
                              <div key={s.shotId} className="audit-shot-row">
                                <button
                                  type="button"
                                  className="audit-shot-jump"
                                  onClick={() => {
                                    setShotFilter('all');
                                    document.getElementById(`shot-card-${s.shotId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                  }}
                                >
                                  SHOT {s.shotId}（{s.score}分）
                                </button>
                                <div className="audit-shot-issues">
                                  {s.issues.map((iss, idx) => (
                                    <span key={idx} className={`audit-issue-pill is-${iss.severity}`}>
                                      {iss.message}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                        </div>
                      )}
                    </section>
                  )}
                  <div className="sb-card-list">
                    {plan.shots
                      .map((shot, shotIdx) => ({ shot, shotIdx }))
                      .filter(({ shot }) => {
                        if (shotFilter === 'pending') {
                          return !(showVideos ? project.assets.video[shot.id]?.confirmed : project.assets.frame[shot.id]?.confirmed);
                        }
                        if (shotFilter === 'short') {
                          return (shot.targetDuration ?? (shot.end - shot.start)) < currentVideoMinSec;
                        }
                        return true;
                      })
                      .map(({ shot, shotIdx }) => {
                      const frameKey = `frame:${shot.id}`;
                      const videoKey = `video:${shot.id}`;
                      const frameAsset = project.assets.frame[shot.id];
                      const videoAsset = project.assets.video[shot.id];
                      const frameBusy = Boolean(slotBusy[frameKey]) || isWorking(frameAsset);
                      const videoBusy = Boolean(slotBusy[videoKey]) || isWorking(videoAsset);
                      const rolesReadyForShot = shot.characters.every(cid => project.assets.role[cid]?.confirmed);
                      const frameLocked = Boolean(videoAsset && videoAsset.status !== 'failed');
                      const videoLocked = Boolean(project.film && project.film.status !== 'failed');
                      const origUrl = `/demo/projects/${project.id}/original/${shot.id}`;
                      const framePromptText = prompts[frameKey] ?? shot.framePrompt;
                      const videoPromptText = prompts[videoKey] ?? shot.videoPrompt;
                      const rawDur = Number((shot.end - shot.start).toFixed(1));
                      const isTooShort = showVideos && (shot.targetDuration ?? rawDur) < currentVideoMinSec;
                      const castExpanded = expandedCastShotId === shot.id;
                      const activeRoles = plan.characters.filter(r => shot.characters.includes(r.id));
                      const snappedDuration =
                        shot.targetDuration && currentVideoAllowedSeconds.includes(shot.targetDuration)
                          ? shot.targetDuration
                          : currentVideoAllowedSeconds.reduce(
                              (best, cand) => (Math.abs(cand - rawDur) < Math.abs(best - rawDur) ? cand : best),
                              currentVideoAllowedSeconds[0],
                            );

                      return (
                        <article key={shot.id} id={`shot-card-${shot.id}`} className="sb-card">
                          <header className="sb-card-head">
                            <div className="sb-card-head-left">
                              <span className="sb-shot-num">SHOT {shot.id}</span>
                              <strong className="sb-card-title">{shot.title}</strong>
                              <span className={`sb-card-time ${isTooShort ? 'is-warn' : ''}`}>
                                {shot.start}s – {shot.end}s（原片 {rawDur}秒{isTooShort ? ' · 短于模型最小秒数' : ''}）
                              </span>
                              {shot.shotSize && <span className="shot-cine-tag">{shot.shotSize}</span>}
                              {shot.angle && <span className="shot-cine-tag">{shot.angle}</span>}
                              {shot.emotion && <span className="shot-cine-tag">{shot.emotion}</span>}
                            </div>
                            <div className="sb-card-head-right">
                              {showVideos && (
                                <>
                                  <select
                                    aria-label={`镜头 ${shot.id} 生成时长`}
                                    className="tbl-camera-select"
                                    value={snappedDuration}
                                    disabled={videoLocked || Boolean(autoStage)}
                                    onChange={e => void handleSetShotDuration(shot.id, Number(e.target.value))}
                                  >
                                    {currentVideoAllowedSeconds.map(sec => (
                                      <option key={sec} value={sec}>生成 {sec} 秒</option>
                                    ))}
                                  </select>
                                  {modelCatalog?.cameraMovements && (
                                    <select
                                      aria-label={`镜头 ${shot.id} 运镜方式`}
                                      className="tbl-camera-select"
                                      value={shotCameras[shot.id] ?? videoAsset?.input?.camera ?? shot.camera ?? 'auto'}
                                      disabled={videoLocked || Boolean(autoStage)}
                                      onChange={e => setShotCameras(prev => ({ ...prev, [shot.id]: e.target.value }))}
                                    >
                                      {modelCatalog.cameraMovements.map(c => (
                                        <option key={c.id} value={c.id}>运镜：{c.name}</option>
                                      ))}
                                    </select>
                                  )}
                                </>
                              )}
                              {!hasAnyActiveVideo && shotIdx < plan.shots.length - 1 && (
                                <button
                                  type="button"
                                  className="btn-mini"
                                  disabled={Boolean(autoStage) || Boolean(busy)}
                                  onClick={() => void handleMergeShotNext(shot.id)}
                                  title="将本镜与下一镜合并为一个连贯多镜片段（保留本镜已生成首帧）"
                                >
                                  合并下一镜
                                </button>
                              )}
                              {showFrames && (
                                !frameLocked ? (
                                  <button
                                    type="button"
                                    className={`btn-mini ${frameAsset?.confirmed ? '' : 'is-primary'}`}
                                    disabled={frameBusy || Boolean(autoStage) || !rolesReadyForShot}
                                    onClick={() => void generateAndAutoConfirm(id, 'frame', shot.id, framePromptText)}
                                  >
                                    {frameBusy ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                                    {frameAsset?.file ? '重抽首帧' : '生成首帧'}
                                  </button>
                                ) : (
                                  <span className="tbl-locked-tag">首帧已锁</span>
                                )
                              )}
                              {showVideos && (
                                !videoLocked ? (
                                  <button
                                    type="button"
                                    className={`btn-mini ${videoAsset?.confirmed ? '' : 'is-primary'}`}
                                    disabled={videoBusy || Boolean(autoStage) || !frameAsset?.confirmed}
                                    onClick={() => void generateAndAutoConfirm(id, 'video', shot.id, videoPromptText)}
                                  >
                                    {videoBusy ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                                    {videoAsset?.file ? '重抽视频' : '生成视频'}
                                  </button>
                                ) : (
                                  <span className="tbl-locked-tag">视频已锁</span>
                                )
                              )}
                            </div>
                          </header>

                          <div className="sb-card-body">
                            <div className="sb-card-media-col">
                              {showFrames ? (
                                <>
                                  <span className="sb-card-col-label">原片参考（{shot.start}s）</span>
                                  {project.hasSource ? (
                                    <button
                                      type="button"
                                      className="sb-card-media-box"
                                      onClick={() => setPreview({ kind: 'image', url: origUrl, title: `SHOT ${shot.id} 原片首帧` })}
                                      title="点击放大查看原片帧"
                                    >
                                      <img src={origUrl} alt={`原片第 ${shot.id} 镜`} />
                                      <span className="sb-media-badge is-ref">{shot.start}s</span>
                                    </button>
                                  ) : (
                                    <div className="sb-card-media-box is-empty"><span>纯剧本模式</span></div>
                                  )}
                                </>
                              ) : (
                                <>
                                  <span className="sb-card-col-label">已锁定首帧</span>
                                  {frameAsset?.file ? (
                                    <button
                                      type="button"
                                      className="sb-card-media-box"
                                      onClick={() => setPreview({ kind: 'image', url: frameAsset.file!, title: `SHOT ${shot.id} 锁定首帧` })}
                                      title="点击放大查看锁定首帧"
                                    >
                                      <img src={frameAsset.file} alt={`锁定首帧 ${shot.id}`} />
                                      {frameAsset.confirmed && <span className="sb-media-badge is-ok"><Check size={10} /> 首帧</span>}
                                    </button>
                                  ) : (
                                    <div className="sb-card-media-box is-empty">
                                      <ImageIcon size={18} />
                                      <span>待生成首帧</span>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>

                            <div className="sb-card-director-col">
                              <div className="sb-card-cast-row">
                                <span className="sb-card-col-label">出镜主体</span>
                                <div className="sb-cast-group" aria-label="出镜人物">
                                  {activeRoles.length > 0 ? (
                                    activeRoles.map(r => (
                                      <button
                                        key={r.id}
                                        type="button"
                                        className="sb-role-tag is-active"
                                        onClick={() => jumpToStep(3)}
                                        title="点击前往第 03 步查看或调整该主体立绘"
                                      >
                                        <Check size={10} /> {r.name}
                                      </button>
                                    ))
                                  ) : (
                                    <span className="sb-pill">空镜（无人）</span>
                                  )}
                                  {!frameLocked && plan.characters.length > 0 && (
                                    <button
                                      type="button"
                                      className="sb-cast-toggle"
                                      onClick={() => setExpandedCastShotId(castExpanded ? null : shot.id)}
                                    >
                                      {castExpanded ? '收起人物' : `调整人物 (${plan.characters.length})`}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {castExpanded && !frameLocked && (
                                <div className="sb-cast-picker-drawer">
                                  {plan.characters.map(r => {
                                    const present = shot.characters.includes(r.id);
                                    return (
                                      <button
                                        key={r.id}
                                        type="button"
                                        className={`sb-role-tag ${present ? 'is-active' : 'is-inactive'}`}
                                        disabled={Boolean(autoStage) || frameBusy}
                                        onClick={() => void handleToggleShotCharacter(shot, r.id)}
                                      >
                                        {present && <Check size={10} />}
                                        {r.name}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}

                              {shot.caption && (
                                <div className="sb-card-caption">
                                  <strong>台词：</strong>“{shot.caption}”
                                </div>
                              )}

                              {showFrames ? (
                                editingKey === frameKey && !frameLocked ? (
                                  <div className="prompt-edit-box">
                                    <textarea
                                      aria-label={`镜头 ${shot.id} 首帧提示词`}
                                      rows={4}
                                      autoFocus
                                      value={framePromptText}
                                      onChange={e => setPrompts(prev => ({ ...prev, [frameKey]: e.target.value }))}
                                    />
                                    <div className="prompt-edit-actions">
                                      <button type="button" className="btn-mini" onClick={() => setEditingKey(null)}>完成</button>
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    className={`sb-prompt-box ${!frameLocked ? 'is-editable' : ''}`}
                                    onClick={() => { if (!frameLocked) setEditingKey(frameKey); }}
                                  >
                                    <p>{framePromptText}</p>
                                    {!frameLocked && <span className="edit-trigger"><Edit3 size={11} /> 点击微调首帧提示词</span>}
                                  </div>
                                )
                              ) : (
                                editingKey === videoKey && !videoLocked ? (
                                  <div className="prompt-edit-box">
                                    <textarea
                                      aria-label={`镜头 ${shot.id} 视频提示词`}
                                      rows={6}
                                      autoFocus
                                      value={videoPromptText}
                                      onChange={e => setPrompts(prev => ({ ...prev, [videoKey]: e.target.value }))}
                                    />
                                    <div className="prompt-edit-actions">
                                      <button type="button" className="btn-mini" onClick={() => setEditingKey(null)}>完成</button>
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    className={`sb-prompt-box ${!videoLocked ? 'is-editable' : ''}`}
                                    onClick={() => { if (!videoLocked) setEditingKey(videoKey); }}
                                  >
                                    <p>{videoPromptText}</p>
                                    {!videoLocked && <span className="edit-trigger"><Edit3 size={11} /> 点击微调导演级视频提示词</span>}
                                  </div>
                                )
                              )}
                            </div>

                            <div className="sb-card-output-col">
                              {showFrames ? (
                                <>
                                  <span className="sb-card-col-label">复刻首帧 / 候选选版</span>
                                  {frameAsset?.file ? (
                                    <button
                                      type="button"
                                      className="sb-card-media-box"
                                      onClick={() => setPreview({ kind: 'image', url: frameAsset.file!, title: `SHOT ${shot.id} 复刻首帧` })}
                                    >
                                      <img src={frameAsset.file} alt={`复刻首帧 ${shot.id}`} />
                                      {frameAsset.confirmed && <span className="sb-media-badge is-ok"><Check size={10} /> 已采纳</span>}
                                    </button>
                                  ) : (
                                    <div className="sb-card-media-box is-empty">
                                      {frameBusy ? <Loader2 size={18} className="spin" /> : <ImageIcon size={18} />}
                                      <span>{frameBusy ? '生成中…' : rolesReadyForShot ? '待生成首帧' : '需先锁定出场人物'}</span>
                                    </div>
                                  )}
                                  {renderCandidateStrip('frame', shot.id, frameLocked)}
                                </>
                              ) : (
                                <>
                                  <span className="sb-card-col-label">复刻动态视频 / 候选选版</span>
                                  {videoAsset?.file ? (
                                    <div className="sb-card-media-box">
                                      <video src={videoAsset.file} poster={frameAsset?.file || undefined} controls playsInline preload="metadata" />
                                    </div>
                                  ) : (
                                    <div className="sb-card-media-box is-empty">
                                      {videoBusy ? <Loader2 size={18} className="spin" /> : <Film size={18} />}
                                      <span>{videoBusy ? '生成中…' : frameAsset?.confirmed ? '待生成视频' : '需先完成首帧'}</span>
                                    </div>
                                  )}
                                  {renderCandidateStrip('video', shot.id, videoLocked)}
                                </>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                  </>
                ) : (
                <table className="sb-table">
                  <thead>
                    <tr>
                      <th style={{ width: '126px' }}>镜号 / 时长</th>
                      <th style={{ width: isOverview ? '156px' : '172px' }}>出镜人物与台词</th>
                      {(isOverview || showFrames) && <th style={{ width: isOverview ? '138px' : '152px' }}>原片参考</th>}
                      {showFrames && !isOverview && <th>首帧画面描述（点击微调）</th>}
                      <th style={{ width: showFrames && !isOverview ? '268px' : isOverview ? '220px' : '152px' }}>
                        {isOverview || showFrames ? '复刻首帧 / 候选选版' : '已锁定首帧'}
                      </th>
                      {showVideos && !isOverview && <th>运镜与动作描述（点击微调）</th>}
                      {showVideos && (
                        <th style={{ width: isOverview ? '230px' : '276px' }}>复刻动态视频 / 候选选版</th>
                      )}
                      <th style={{ width: '104px', textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.shots.map((shot, shotIdx) => {
                      const frameKey = `frame:${shot.id}`;
                      const videoKey = `video:${shot.id}`;
                      const frameAsset = project.assets.frame[shot.id];
                      const videoAsset = project.assets.video[shot.id];
                      const frameBusy = Boolean(slotBusy[frameKey]) || isWorking(frameAsset);
                      const videoBusy = Boolean(slotBusy[videoKey]) || isWorking(videoAsset);
                      const rolesReadyForShot = shot.characters.every(cid => project.assets.role[cid]?.confirmed);
                      const frameLocked = Boolean(videoAsset && videoAsset.status !== 'failed');
                      const videoLocked = Boolean(project.film && project.film.status !== 'failed');
                      const origUrl = `/demo/projects/${project.id}/original/${shot.id}`;
                      const framePromptText = prompts[frameKey] ?? shot.framePrompt;
                      const videoPromptText = prompts[videoKey] ?? shot.videoPrompt;

                      return (
                        <tr key={shot.id}>
                          {/* Col 1: Shot Index + Title + Time */}
                          <td>
                            <div className="tbl-shot-meta">
                              <span className="sb-shot-num">SHOT {shot.id}</span>
                              <strong>{shot.title}</strong>
                              <span className="tbl-shot-time">{shot.start}s – {shot.end}s（原片 {Number((shot.end - shot.start).toFixed(1))}秒）</span>
                              {showVideos && (
                                <select
                                  aria-label={`镜头 ${shot.id} 生成时长`}
                                  className="tbl-camera-select"
                                  style={{ marginTop: '4px', fontSize: '11px' }}
                                  value={
                                    shot.targetDuration && currentVideoAllowedSeconds.includes(shot.targetDuration)
                                      ? shot.targetDuration
                                      : currentVideoAllowedSeconds.reduce((best, cand) =>
                                          Math.abs(cand - (shot.end - shot.start)) < Math.abs(best - (shot.end - shot.start)) ? cand : best,
                                        currentVideoAllowedSeconds[0])
                                  }
                                  disabled={videoLocked || Boolean(autoStage)}
                                  onChange={e => void handleSetShotDuration(shot.id, Number(e.target.value))}
                                >
                                  {currentVideoAllowedSeconds.map(sec => (
                                    <option key={sec} value={sec}>生成 {sec} 秒</option>
                                  ))}
                                </select>
                              )}
                              {!hasAnyActiveVideo && shotIdx < plan.shots.length - 1 && (
                                <button
                                  type="button"
                                  className="btn-mini"
                                  style={{ marginTop: '4px', fontSize: '11px', padding: '2px 6px' }}
                                  disabled={Boolean(autoStage) || Boolean(busy)}
                                  onClick={() => void handleMergeShotNext(shot.id)}
                                  title="将本镜与下一镜合并为一个连贯多镜片段（保留本镜已生成首帧）"
                                >
                                  合并下一镜
                                </button>
                              )}
                            </div>
                          </td>

                          {/* Col 2: Cast Chips + Dialogue */}
                          <td>
                            <div className="tbl-cast-col">
                              <div className="sb-cast-group" aria-label="出镜人物">
                                {frameLocked ? (
                                  shot.characters.length > 0 ? (
                                    shot.characters.map(cid => {
                                      const r = plan.characters.find(item => item.id === cid);
                                      return r ? <span key={cid} className="sb-role-tag is-active">{r.name}</span> : null;
                                    })
                                  ) : (
                                    <span className="sb-pill">空镜（无人）</span>
                                  )
                                ) : (
                                  plan.characters.map(r => {
                                    const present = shot.characters.includes(r.id);
                                    return (
                                      <button
                                        key={r.id}
                                        type="button"
                                        className={`sb-role-tag is-toggle ${present ? 'is-active' : ''}`}
                                        disabled={Boolean(autoStage) || Boolean(busy)}
                                        onClick={() => void handleToggleShotCharacter(shot, r.id)}
                                        title={present ? `点击从镜头 ${shot.id} 移除 ${r.name}` : `点击将 ${r.name} 加入镜头 ${shot.id}`}
                                      >
                                        {present && <Check size={10} />}
                                        {r.name}
                                      </button>
                                    );
                                  })
                                )}
                              </div>
                              {shot.caption && <div className="tbl-dialogue">“{shot.caption}”</div>}
                            </div>
                          </td>

                          {/* Col 3 (Step 3 & Overview): Original Reference Frame */}
                          {(isOverview || showFrames) && (
                            <td>
                              {project.hasSource !== false ? (
                                <button type="button" className="tbl-media-box" onClick={() => setPreview({ file: origUrl })}>
                                  <img src={origUrl} alt={`镜头 ${shot.id} 原片参考`} />
                                  <span className="viewport-tag">{shot.start}s</span>
                                </button>
                              ) : (
                                <div className="tbl-no-source">纯剧本模式</div>
                              )}
                            </td>
                          )}

                          {/* Col 4 (Step 3 only): Frame Prompt Cell */}
                          {showFrames && !isOverview && (
                            <td>
                              {editingKey === frameKey && !frameLocked ? (
                                <div className="prompt-edit-box">
                                  <textarea
                                    aria-label={`镜头 ${shot.id} 首帧提示词`}
                                    rows={3}
                                    autoFocus
                                    value={framePromptText}
                                    onChange={e => setPrompts(prev => ({ ...prev, [frameKey]: e.target.value }))}
                                  />
                                  <div className="prompt-edit-actions">
                                    <button type="button" className="btn-mini" onClick={() => setEditingKey(null)}>完成</button>
                                  </div>
                                </div>
                              ) : (
                                <div
                                  className={`tbl-prompt-cell ${!frameLocked ? 'is-editable' : ''}`}
                                  onClick={() => { if (!frameLocked) setEditingKey(frameKey); }}
                                >
                                  <p>{framePromptText}</p>
                                  {!frameLocked && <span className="edit-trigger"><Edit3 size={11} /> 微调提示词</span>}
                                </div>
                              )}
                            </td>
                          )}

                          {/* Col 5: Generated First Frame (+ Candidate Strip in Step 3 & Overview) */}
                          <td>
                            <div className="tbl-asset-cell">
                              {frameAsset?.file ? (
                                <button type="button" className="tbl-media-box" onClick={() => setPreview({ file: frameAsset.file! })}>
                                  <img src={frameAsset.file} alt={`镜头 ${shot.id} 复刻首帧`} />
                                  <span className="viewport-tag is-ready"><Check size={10} /> 首帧</span>
                                </button>
                              ) : (
                                <div className="tbl-media-box is-empty">
                                  {frameBusy ? <Loader2 size={18} className="spin" /> : <ImageIcon size={18} />}
                                  <span>{frameBusy ? '生成中…' : rolesReadyForShot ? '待生成首帧' : '需先完成人物立绘'}</span>
                                </div>
                              )}
                              {isOverview && <p className="tbl-mini-prompt" title={framePromptText}>{framePromptText}</p>}
                              {(showFrames || isOverview) && renderCandidateStrip('frame', shot.id, frameLocked || !showFrames)}
                            </div>
                          </td>

                          {/* Col 6 (Step 5 only): Camera Movement + Video Prompt Cell */}
                          {showVideos && !isOverview && (
                            <td>
                              <div className="tbl-video-motion-cell">
                                {modelCatalog?.cameraMovements && (
                                  <select
                                    aria-label={`镜头 ${shot.id} 运镜方式`}
                                    className="tbl-camera-select"
                                    value={shotCameras[shot.id] ?? videoAsset?.input?.camera ?? shot.camera ?? 'auto'}
                                    disabled={videoLocked || Boolean(autoStage)}
                                    onChange={e => setShotCameras(prev => ({ ...prev, [shot.id]: e.target.value }))}
                                  >
                                    {modelCatalog.cameraMovements.map(c => (
                                      <option key={c.id} value={c.id}>运镜：{c.name}</option>
                                    ))}
                                  </select>
                                )}
                                {editingKey === videoKey && !videoLocked ? (
                                  <div className="prompt-edit-box">
                                    <textarea
                                      aria-label={`镜头 ${shot.id} 分镜提示词`}
                                      rows={3}
                                      autoFocus
                                      value={videoPromptText}
                                      onChange={e => setPrompts(prev => ({ ...prev, [videoKey]: e.target.value }))}
                                    />
                                    <div className="prompt-edit-actions">
                                      <button type="button" className="btn-mini" onClick={() => setEditingKey(null)}>完成</button>
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    className={`tbl-prompt-cell is-compact ${!videoLocked ? 'is-editable' : ''}`}
                                    onClick={() => { if (!videoLocked) setEditingKey(videoKey); }}
                                  >
                                    <p>{videoPromptText}</p>
                                    {!videoLocked && <span className="edit-trigger"><Edit3 size={11} /> 微调</span>}
                                  </div>
                                )}
                              </div>
                            </td>
                          )}

                          {/* Col 7 (Step 4 & Overview): Generated Shot Video + Candidate Strip */}
                          {showVideos && (
                            <td>
                              <div className="tbl-asset-cell">
                                {videoAsset?.file ? (
                                  <div className="tbl-media-box">
                                    <video src={videoAsset.file} poster={frameAsset?.file || undefined} controls playsInline preload="metadata" />
                                  </div>
                                ) : (
                                  <div className="tbl-media-box is-empty">
                                    {videoBusy ? <Loader2 size={18} className="spin" /> : <Film size={18} />}
                                    <span>{videoBusy ? '生成中…' : frameAsset?.confirmed ? '待生成视频' : '需先完成首帧'}</span>
                                  </div>
                                )}
                                {isOverview && <p className="tbl-mini-prompt" title={videoPromptText}>{videoPromptText}</p>}
                                {renderCandidateStrip('video', shot.id, videoLocked)}
                              </div>
                            </td>
                          )}

                          {/* Col 8: Row Action Buttons */}
                          <td>
                            <div className="tbl-row-actions">
                              {showFrames && (
                                !frameLocked ? (
                                  <button
                                    type="button"
                                    className={`btn-mini ${frameAsset?.confirmed ? '' : 'is-primary'}`}
                                    disabled={frameBusy || Boolean(autoStage) || !rolesReadyForShot}
                                    onClick={() => void generateAndAutoConfirm(id, 'frame', shot.id, framePromptText)}
                                  >
                                    {frameBusy ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                                    {frameAsset?.file ? '重抽首帧' : '生成首帧'}
                                  </button>
                                ) : (
                                  <span className="tbl-locked-tag">首帧已锁</span>
                                )
                              )}
                              {showVideos && (
                                !videoLocked ? (
                                  <button
                                    type="button"
                                    className={`btn-mini ${videoAsset?.confirmed ? '' : 'is-primary'}`}
                                    disabled={videoBusy || Boolean(autoStage) || !frameAsset?.confirmed}
                                    onClick={() => void generateAndAutoConfirm(id, 'video', shot.id, videoPromptText)}
                                  >
                                    {videoBusy ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                                    {videoAsset?.file ? '重抽视频' : '生成视频'}
                                  </button>
                                ) : (
                                  <span className="tbl-locked-tag">视频已锁</span>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                )}
              </div>

              {!isOverview && (
                <div className="step-footer-bar">
                  <button type="button" className="btn-secondary" onClick={() => jumpToStep(showFrames ? 3 : 4)}>
                    <ArrowLeft size={14} /> {showFrames ? '上一步：画风与人物' : '上一步：分镜首帧'}
                  </button>
                  <button type="button" className="btn-primary-action" onClick={() => jumpToStep(showFrames ? 5 : 6)}>
                    <span>{showFrames ? `下一步：生成分镜视频 (${videosReadyCount}/${plan.shots.length})` : '下一步：合成最终成片'}</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </section>
            )}
          </div>
        )}
      </main>
      {preview && <Lightbox media={preview} close={() => setPreview(null)} />}
    </div>
  );
}

export default VideoReconstructionApp;

const standaloneRoot = typeof document !== 'undefined' ? document.getElementById('reconstruction-demo-root') : null;
if (standaloneRoot) {
  createRoot(standaloneRoot).render(<BrowserRouter><VideoReconstructionApp /></BrowserRouter>);
}
