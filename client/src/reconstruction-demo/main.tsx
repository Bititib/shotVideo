import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { videoBody } from '../api/videoUpload';
import { FrameChoice, resolveFrame, type FramePolicy, type SourceRequest } from './FrameReuse';
import { SegmentStudio, canBatchSegment, type Segment } from './SegmentStudio';
import { DurationFit } from './DurationFit';
import { durationLabel, modelSeconds as supportedSeconds, segmentProblem, segmentSeconds } from '../../../shared/segmentGeneration.mjs';
import { banList, scan } from '../../../shared/storyTerms.mjs';
import { AssetStudio } from './AssetStudio';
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
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import './style.css';
import { Delivery } from './Delivery';
import { AutoDelivery } from './AutoDelivery';
import { AfterAnalysis, AssetSummary } from './AfterAnalysis';
import { CreationDesk, type Launch, type Staging } from './CreationDesk';
import './review.css';
import { FilmChapters } from './FilmChapters';
import { StoryStudio } from './StoryStudio';
import { SourceStudy } from './SourceStudy';
import { formatPlainScript, rewriteBatchSize } from '../../../shared/screenplay.mjs';
import './workflow.css';

type AnalysisConfiguration = { selected: { mode: string; channelId?: number; model?: string }; notice?: string };
type Asset = { outdated?: boolean; id: string; status: string; confirmed: boolean; file: string | null; error?: string; input: Record<string, any>; created?: string };
type Role = { textOnly?:boolean; id: string; name: string; appearance: string; kind?: 'person' | 'product' | 'scene' | 'prop'; replacementPending?:boolean; replacementReason?:string };
type Shot = {
  productionSourceIds?:string[];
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
  plan: { delivery?:boolean; storyWorkflow?:boolean; storyDraft?:{version:number}; screenplay?:{version:number;confirmed:boolean;sourceDefault?:boolean;settings?:{banned?:string}}; workflow?:string;production?:{video:string;resolution?:string;segment?:boolean};deliveryVersion?: number; segmentFit?:{model:string;resolution?:string;rule:{max:number}}; title: string; hook?: string; continuity?: string; scriptText?: string; characters: Role[]; shots: Shot[]; duration: number } | null;
  segments?: Segment[];
  assets: SlotMap;
  versions: { role: Record<string, Asset[]>; frame: Record<string, Asset[]>; video: Record<string, Asset[]> };
  analysis: Asset | null;
  film: Asset | null;
  cost: number | null;
  created?: string;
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
  segments?: GenModel[];
  cameraMovements?: CameraMovement[];
  aspectRatios?: AspectRatioOption[];
  audioModes?: AudioModeOption[];
  simulated?: boolean;
  notice?: string;
};
type GenSettings = { model: string; count: number; resolution?: string };

function formatHistoryLabel(item: { id: string; name: string; created?: string }, counts: Map<string, number>) {
  if ((counts.get(item.name) || 0) <= 1) return item.name;
  if (item.created) {
    const parsed = new Date(item.created.includes('T') ? item.created : item.created.replace(' ', 'T') + 'Z');
    if (!Number.isNaN(parsed.getTime())) {
      const mm = String(parsed.getMonth() + 1).padStart(2, '0');
      const dd = String(parsed.getDate()).padStart(2, '0');
      const hh = String(parsed.getHours()).padStart(2, '0');
      const mi = String(parsed.getMinutes()).padStart(2, '0');
      return `${item.name} · ${mm}-${dd} ${hh}:${mi}`;
    }
  }
  return `${item.name} · ${item.id.slice(0, 4)}`;
}

function defaultResolution(model:GenModel,ratio?:string){
  return model.resolutions?.find(res=>supportedSeconds(model,ratio,res).length) ?? model.resolutions?.[0];
}

const FAILED = ['failed', 'needs_review', 'result_error'];

type StepSlug = 'analysis' | 'script' | 'characters' | 'frames' | 'videos' | 'film' | 'overview';

const root = '/app/video-reconstruction';
const projectUrl = (id: string, step: StepSlug = 'script') => `${root}/project/${id}/${step}`;

const segmentQuery = (part:Segment) => '?part='+((part.parentIndex??part.index)+1)+(part.piece?'&piece='+part.piece:'');
// Saving an optional revision does not replace a historical production plan.
// Only an explicit confirmation or initialization changes the render route.
function usesLegacyProduction(plan:Project['plan'],step:StepSlug){
  return !!plan && !plan.storyWorkflow && !plan.screenplay &&
    ['adapt','replicate'].includes(plan.workflow||'') && ['characters','videos','film'].includes(step);
}
const inFlight = (v?:Asset|null)=>!!v && ['queued','running','needs_review','result_error'].includes(v.status);
const occupied = (v:Asset)=>inFlight(v) || (v.status==='completed' && !v.outdated);
const isWorking = (asset?: Asset | null) => asset?.status === 'queued' || asset?.status === 'running';

function rewriteMediaPrefix<T>(value: T, prefix: '/api/video-reconstruction' | '/demo'): T {
  if (prefix === '/demo' || !value || typeof value !== 'object') return value;
  const fixUrl = (url: unknown) =>
    typeof url === 'string' && url.startsWith('/demo/') ? prefix + url.slice('/demo'.length) : url;
  if (Array.isArray(value)) return value.map(item => rewriteMediaPrefix(item, prefix)) as unknown as T;
  const copy: Record<string, any> = { ...(value as Record<string, any>) };
  if ('source' in copy) copy.source = fixUrl(copy.source);
  if ('file' in copy) copy.file = fixUrl(copy.file);
  for (const key of ['analysis', 'film', 'segments', 'asset']) {
    if (copy[key] && typeof copy[key] === 'object') copy[key] = rewriteMediaPrefix(copy[key], prefix);
  }
  for (const mapKey of ['assets', 'versions']) {
    if (copy[mapKey] && typeof copy[mapKey] === 'object') {
      const nextMap: Record<string, any> = { ...copy[mapKey] };
      for (const kind of ['role', 'frame', 'video']) {
        if (nextMap[kind] && typeof nextMap[kind] === 'object') {
          const nextSlots: Record<string, any> = {};
          for (const [slot, entry] of Object.entries(nextMap[kind])) {
            nextSlots[slot] = rewriteMediaPrefix(entry, prefix);
          }
          nextMap[kind] = nextSlots;
        }
      }
      copy[mapKey] = nextMap;
    }
  }
  return copy as T;
}

function projectApi(prefix: '/api/video-reconstruction' | '/demo') {
  return async function request<T>(endpoint: string, body?: object | FormData, methodOverride?: string): Promise<T> {
    const method = methodOverride || (body === undefined ? 'GET' : 'POST');
    const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : null;
    const headers: Record<string, string> = {};
    if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(prefix + endpoint, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '请求失败');
    return rewriteMediaPrefix(data, prefix);
  };
}

const websiteApi = projectApi('/api/video-reconstruction');
const standaloneApi = projectApi('/demo');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));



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
  const api = embedded ? websiteApi : standaloneApi;
  const navigate = useNavigate();
  const location = useLocation();
  const matchStep = useMatch(root + '/project/:id/:step');
  const matchBase = useMatch(root + '/project/:id');
  const id = matchStep?.params.id || matchBase?.params.id;
  const rawStep = matchStep?.params.step as StepSlug | undefined;
  const currentStepSlug: StepSlug =
    rawStep === 'analysis' || rawStep === 'script' || rawStep === 'characters' || rawStep === 'frames' || rawStep === 'videos' || rawStep === 'film' || rawStep === 'overview'
      ? rawStep
      : 'script';

  const phone = usePhoneLayout();
  const [analysisConfig, setAnalysisConfig] = useState<AnalysisConfiguration | null>(null);
  const realAnalysis = analysisConfig?.selected.mode === 'real';
  const [project, setProject] = useState<Project | null>(null);
  const [history, setHistory] = useState<{ id: string; name: string; created?: string }[]>([]);
  const [styles, setStyles] = useState<Style[]>([]);
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(null);
  const [segmentSettings, setSegmentSettings] = useState<GenSettings>({model:'local-segment-preview',count:1,resolution:'原片'});
  const segmentModels = modelCatalog?.segments || [];
  const segmentModel = segmentModels.find(m => m.id === segmentSettings.model);
  const [analysisModel, setAnalysisModel] = useState<string>('');
  const [analysisElapsed, setAnalysisElapsed] = useState<number>(0);
  const [imageSettings, setImageSettings] = useState<GenSettings>({ model: 'jimeng-image-3', count: 1 });
  const [videoSettings, setVideoSettings] = useState<GenSettings>({ model: 'kling-2-1', count: 1, resolution: '720p' });
  const [importTab, setImportTab] = useState<'video' | 'script'>(() => new URLSearchParams(window.location.search).get('mode')==='script' ? 'script' : 'video');
  const [directScriptTitle, setDirectScriptTitle] = useState('');
  const [directScriptText, setDirectScriptText] = useState('');
  const [directScriptAspect, setDirectScriptAspect] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const scriptFileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [autoStage, setAutoStage] = useState<{ step: number; text: string } | null>(null);
  const [slotBusy, setSlotBusy] = useState<Record<string, boolean>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [framePolicy, setFramePolicy] = useState<FramePolicy>('reuse');
  const [frameChoices,setFrameChoices] = useState<Record<string,string>>({});
  const [redraw,setRedraw] = useState<string[]>([]);
  useEffect(()=>{
    setFrameChoices({});
    setFramePolicy('reuse');
    setRedraw([]);
  },[id]);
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
  const [shotFilter, setShotFilter] = useState<'all' | 'pending' | 'short' | 'assets' | 'part'>('all');
  useEffect(()=>{
    const query=new URLSearchParams(location.search);
    setShotFilter(currentStepSlug==='frames' && Number(query.get('part'))>0 ? 'part'
      : currentStepSlug==='videos' && query.get('ref')==='assets' ? 'assets':'all');
  },[id,currentStepSlug,location.search]);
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
  const [deliveryDirty, setDeliveryDirty] = useState(false);
  const saveOpenStory = useRef<(() => Promise<void>) | null>(null);
  const [prepareFailure,setPrepareFailure] = useState('');
  const [prepareRetry,setPrepareRetry] = useState(0);
  const [assetDirty, setAssetDirty] = useState(false);
  const previousShots = useRef<Shot[]>([]);
  const unsaved = deliveryDirty || assetDirty;
  const filmPlayer=useRef<HTMLVideoElement>(null);
  const pinnedHeader = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const header = pinnedHeader.current;
    if (!header || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      header.parentElement?.style.setProperty('--studio-header-height', header.offsetHeight + 'px');
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  const operation = useRef(false);
  const autoRunning = useRef(false);
  const shotCameraProjectRef = useRef<string | null>(null);
  const workflowRoute = useRef(id);
  workflowRoute.current = id;

  useEffect(() => {
    void api<AnalysisConfiguration>('/analysis-configuration').then(setAnalysisConfig).catch(e => setError(e.message));
    void api<Style[]>('/styles').then(list => {
      setStyles(list);
    }).catch(e => setError(e.message));
    void api<ModelCatalog>('/generation-models').then(cat => {
      setModelCatalog(cat);
      const first = cat.segments?.find(m=>m.real && supportedSeconds(m).length)
        ?? cat.segments?.find(m=>!m.real)
        ?? cat.segments?.[0];
      if (first) setSegmentSettings({model:first.id, count:1, resolution:defaultResolution(first)});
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
    void api<{ id: string; name: string; created?: string }[]>('/projects').then(setHistory).catch(e => setError(e.message));
  }, []);

  useEffect(() => {
    setAuditReport(null);
    setPrepareFailure('');
    if (!id) { setProject(null); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        let state = await api<Project>('/projects/' + id);
        if (!live) return;
        if (state.plan?.delivery && state.hasSource !== false && !state.plan.screenplay?.confirmed &&
            (currentStepSlug==='characters'||currentStepSlug==='videos') &&
            !usesLegacyProduction(state.plan,currentStepSlug)) {
          // Initializing a source screenplay is a local, idempotent operation.
          // It never submits a model request or approves the current draft.
          setProject(state);
          try {
            await api('/projects/'+id+'/story',{action:'initialize'});
            if(!live)return;
            state=await api<Project>('/projects/'+id);
            if(!state.plan?.screenplay?.confirmed)throw Error('未能读取原片底稿，请重新载入。');
          } catch(e) {
            if(live)setPrepareFailure((e as Error).message);
            return;
          }
        }
        if (live) setProject(state);
        if (!state.analysis && !state.plan && state.hasSource) return;
        if (!state.plan && ['needs_review','result_error'].includes(state.analysis?.status || '')) return;
        if ((state.plan as any)?.delivery && currentStepSlug==='script') return;
        if (state.plan && !isWorking(state.film) && !isWorking(state.analysis) &&
          !Object.values(state.versions).some(slots => Object.values(slots).some(list => list.some(isWorking)))) return;
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      if (live) timer = setTimeout(poll, 600);
    }
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [id,currentStepSlug,location.search,prepareRetry]);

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
  const production=project?.plan?.production ?? project?.analysis?.input?.production;
  useEffect(()=>{
    if(project?.id!==id || !modelCatalog)return;
    const fit=project?.plan?.segmentFit;
    if(fit && modelCatalog.segments?.some(m=>m.id===fit.model)){
      setSegmentSettings({model:fit.model,resolution:fit.resolution,count:1});
      return;
    }
    if(!production){
      // The upload can reveal a different aspect ratio after the catalog loads.
      if(project?.source && (!project.plan||project.plan.workflow==='analysis')) setSegmentSettings(prev=>{
        const model=modelCatalog.segments?.find(m=>m.id===prev.model);
        if(!model?.real || supportedSeconds(model,project.aspectRatio,prev.resolution).length)return prev;
        const resolution=defaultResolution(model,project.aspectRatio);
        if(supportedSeconds(model,project.aspectRatio,resolution).length) return resolution===prev.resolution?prev:{...prev,resolution};
        const replacement=modelCatalog.segments?.find(m=>m.real && supportedSeconds(m,project.aspectRatio,defaultResolution(m,project.aspectRatio)).length)
          ?? modelCatalog.segments?.find(m=>!m.real);
        if(!replacement || replacement.id===prev.model) return resolution===prev.resolution?prev:{...prev,resolution};
        return {model:replacement.id,count:1,resolution:defaultResolution(replacement,project.aspectRatio)};
      });
      return;
    }
    if(production.segment){
      setSegmentSettings({model:production.video,resolution:production.resolution,count:1});
      return;
    }
    if(production.image)setImageSettings({model:production.image,count:1});
    setVideoSettings({model:production.video,resolution:production.resolution,count:1});
  },[id,project?.id,project?.aspectRatio,project?.analysis?.id,modelCatalog,project?.plan?.segmentFit?.model]);

  useEffect(() => {
    if (!project?.plan) return;
    const changedProject = shotCameraProjectRef.current !== project.id;
    const previous = new Map<string, Shot>(previousShots.current.map(shot => [shot.id, shot]));
    previousShots.current = project.plan.shots;
    setPrompts(prev => {
      const next: Record<string, string> = changedProject ? {} : { ...prev };
      for (const r of project.plan!.characters) {
        if (next[`role:${r.id}`] === undefined) next[`role:${r.id}`] = r.appearance;
      }
      for (const s of project.plan!.shots) {
        if (previous.get(s.id)?.framePrompt !== s.framePrompt || changedProject) next[`frame:${s.id}`] = s.framePrompt;
        if (previous.get(s.id)?.videoPrompt !== s.videoPrompt || changedProject) next[`video:${s.id}`] = s.videoPrompt;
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
      if (prev && prev.projectId === project.id && scriptDirty) return prev;
      const shotsMap: Record<string, { title: string; scene: string; action: string; speaker: string; caption: string; audio: string }> = {};
      for (const s of project.plan!.shots) {
        shotsMap[s.id] = {
          title: s.title,
          scene: s.scene || '',
          action: s.action || s.framePrompt || '',
          speaker: s.speaker || (s.caption ? '旁白' : '无对白'),
          caption: s.caption || '',
          audio: s.audio || '',
        };
      }
      setScriptDirty(false);
      setScriptSavedNotice(false);
      return {
        projectId: project.id,
        title: project.plan!.title || '',
        hook: project.plan!.hook || '',
        continuity: project.plan!.continuity || '',
        scriptText: formatPlainScript(project.plan!),
        shots: shotsMap,
      };
    });
  }, [project?.id, Boolean(project?.plan), project?.plan?.deliveryVersion]);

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
      setHistory(old=>[{id:state.id,name:state.title,created:state.created},...old.filter(item=>item.id!==state.id)]);
      setProject(state);
      navigate(projectUrl(state.id),{replace:!!id});
    });
  }

  function launchVideo(input:Launch){
    if(!id||project?.id!==id||project.plan||project.analysis||!project.source)return;
    void run('正在启动拉片',async()=>{
      const state=await api<Project>('/projects/'+id+'/analysis/main/generate',{
        ...input,workflow:'analysis',storyWorkflow:true,automatic:true,requestKey:'analysis-'+id,
      });
      setAnalysisModel(input.analysisModel);
      setProject(state);
      setScriptViewMode('delivery');
      navigate(projectUrl(id,'analysis'),{replace:true});
    });
  }

  async function generateAndAutoConfirm(
    projectId: string,
    kind: 'role' | 'frame' | 'video' | 'film',
    slot: string,
    promptText: string,
    options: { expectedCost?: number; segment?: Segment; segmentFilm?:boolean; source?: SourceRequest; count?: number; audioMode?: string; force?: boolean; camera?: string; shot?: Shot; requestKey?: string } = {},
  ): Promise<Project> {
    const key = `${kind}:${slot}`;
    setSlotBusy(prev => ({ ...prev, [key]: true }));
    setEditingKey(current => (current === key ? null : current));
    try {
      const endpoint = `/projects/${projectId}/${kind}/${slot}`;
      if (kind === 'film') {
        const bySegment = options.segmentFilm ?? Boolean(project?.segments?.length);
        await api(`${endpoint}/generate`, {
          prompt: promptText,
          segment: bySegment,
          audioMode: options.audioMode || project?.audioMode || 'original',
          force: Boolean(options.force),
          requestKey: options.requestKey || crypto.randomUUID(),
        });
        for (let i = 0; i < (bySegment ? 900 : 240); i++) {
          await sleep(bySegment ? Math.min(2500, 350 + 200 * i) : 350);
          const current = await api<Project>(`/projects/${projectId}`);
          setProject(current);
          const asset = current.film;
          if (!asset) continue;
          if (FAILED.includes(asset.status)) throw new Error(asset.error || '成片合成失败');
          if (asset.outdated) throw Error('合成期间素材已更新，请检查分段视频后重新合成。');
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
      const body = options.segment ? {...segmentBody(options.segment), expectedCost:options.expectedCost} : {
        prompt: effectivePrompt,
        ...(kind === 'frame' ? { allowPartialAssets:true } : {}),
        ...(kind === 'video' ? options.source || {frameSource:'generated'} : {}),
        model: settings.model,
        count,
        ...(kind === 'video' ? {
          resolution: videoSettings.resolution,
          camera: cameraId,
          ...(shotObj?.targetDuration ? { duration: shotObj.targetDuration } : {}),
        } : {}),
      };
      if (!options.segment) await api(`${endpoint}/quote`, body);
      const reply = await api<Project & { taskIds: string[] }>(`${endpoint}/generate`, { ...body, requestKey: options.requestKey || crypto.randomUUID() });
      setProject(reply);
      const ids = reply.taskIds;

      for (let i = 0; i < (options.segment ? 900 : 160 + ids.length * 80); i++) {
        await sleep(options.segment ? Math.min(2500, 350 + 200 * i) : 350);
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
  function segmentViews(state:Project):Segment[] {
    return (state.segments || []).map(part => ({
      ...part, asset:state.assets.video[part.id], versions:state.versions.video[part.id] || [],
      problem:segmentProblem(part,segmentModel,state.aspectRatio,segmentSettings.resolution),
    }));
  }

  function segmentBody(part:Segment) {
    return {segment:true, signature:part.signature, model:segmentSettings.model, resolution:segmentSettings.resolution, count:1};
  }

  async function produceSegments(initial:Project, slot?:string, full=false) {
    let state=initial;
    const parts=segmentViews(state);
    const tasks=parts.filter(p=>slot ? p.id===slot : canBatchSegment(p));
    const active=()=>workflowRoute.current===initial.id;
    if(!parts.length || !segmentModel)throw Error('请先完成剧情分段并选择视频模型。');
    if(full){
      const preview = parts.find(p => p.asset?.confirmed && state.assets.video[p.id]?.input?.modelId === 'local-segment-preview');
      if (segmentModel.real && preview) {
        navigate(projectUrl(state.id,'videos')+segmentQuery(preview));
        throw Error('已采用的片段中包含本地节奏预演。请先选择真实视频版本，或使用本地分段预演合成预览。');
      }
      const blocked=parts.find(p=>!p.asset?.confirmed && !canBatchSegment(p));
      if(blocked){
        navigate(projectUrl(state.id,'videos')+segmentQuery(blocked));
        throw Error(blocked.title+' · '+(blocked.problem||'请先核对已有任务或选择生成版本。'));
      }
    }
    if(!tasks.length){
      if(full && parts.every(p=>p.asset?.confirmed))return state;
      throw Error('请检查本段的生成状态和模型限制。');
    }
    const endpoint='/projects/'+state.id;
    let cost=0;
    const quotes=new Map<string,number>();
    let seconds=0;
    for(const part of tasks){
      if(!active())return;
      if(part.problem)throw Error(part.problem);
      const quote=await api<{cost:number;input:{duration:number;real:boolean}}>(endpoint+'/video/'+part.id+'/quote',segmentBody(part));
      if(!!quote.input.real!==!!segmentModel.real || quote.input.duration!==segmentSeconds(part,segmentModel,state.aspectRatio,segmentSettings.resolution) || !Number.isFinite(quote.cost))throw Error('视频模型规格已更新，请刷新后重新选择。');
      if(segmentModel.real)quotes.set(part.id,quote.cost);
      cost+=quote.cost;
      seconds+=quote.input.duration;
    }
    const extra=seconds-tasks.reduce((sum,p)=>sum+p.target,0);
    if(!active())return;
    if(segmentModel.real && !window.confirm(segmentModel.name+' 将生成 '+tasks.length+' 段，共 '+seconds+' 秒，预计 ¥'+Number(cost.toFixed(6))+'。'+
       (extra>0.001?'模型时长档位多出 '+Number(extra.toFixed(3))+' 秒，合成时裁至导演稿时长。':'')+'按实际调用计费，确认继续？'))return;
    for(const [i,part] of tasks.entries()){
      if(!active())return;
      const latest=segmentViews(state).find(item=>item.id===part.id);
      if(!latest || latest.signature!==part.signature)throw Error('导演稿或资产已更新，请核对后继续。');
      if(!slot && !canBatchSegment(latest))continue;
      setAutoStage({step:5*i/tasks.length,text:'分段视频 '+(i+1)+' / '+tasks.length+' · '+part.title});
      state=await generateAndAutoConfirm(initial.id,'video',part.id,'',{
        segment:part, count:1, expectedCost:quotes.get(part.id),
        requestKey:'segment-'+part.id+'-'+part.signature.slice(0,16)+'-'+(part.versions?.at(-1)?.id || 'initial'),
      });
    }
    if(full && !state.segments?.every(p=>state.assets.video[p.id]?.confirmed))throw Error('请核对剩余的分段视频后合成。');
    return state;
  }

  async function startSegments(slot?:string) {
    if(!id || !project || autoRunning.current || busy || unsaved)return;
    autoRunning.current=true;
    setError('');
    setAutoStage({step:0,text:'正在核对导演稿、图片和时长…'});
    try {
      const current=await api<Project>('/projects/'+id);
      if(workflowRoute.current!==id)return;
      setProject(current);
      const selected=segments.filter(p=>slot ? p.id===slot : canBatchSegment(p));
      const fresh=segmentViews(current).filter(p=>slot ? p.id===slot : canBatchSegment(p));
      if(!selected.length || fresh.length!==selected.length || fresh.some((p,i)=>p.signature!==selected[i]?.signature ||
        p.versions?.at(-1)?.id!==selected[i].versions?.at(-1)?.id))throw Error('内容已更新，请核对最新分段后再生成。');
      await produceSegments(current,slot);
    } catch (e) {
      if(workflowRoute.current===id)setError((e as Error).message);
    } finally {
      setAutoStage(null);
      autoRunning.current=false;
    }
  }

  async function runAutoPilot(targetId:string, direct:boolean) {
    if(autoRunning.current)return;
    autoRunning.current=true;
    setError('');
    const active=()=>workflowRoute.current===targetId;
    const endpoint='/projects/'+targetId;
    try {
      setAutoStage({step:1,text:'1/5 核对拉片结果与资产…'});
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
      const pending=script.characters.find(c=>c.replacementPending);
      if(pending){
        navigate(projectUrl(targetId,'characters'));
        throw Error(pending.replacementReason||'请在资产制作中确认替换对象对应的分镜。');
      }
      if(current.segments?.length){
        const next = await produceSegments(current, undefined, true);
        if(!next || !active())return;
        current=next;
      } else {
        if (current.plan.production?.segment || current.analysis?.input?.production?.segment) throw Error('请先完成剧情分段，再继续制作视频。');
        const ownEdits=project?.id===targetId && project.plan?.deliveryVersion===script.deliveryVersion;
        if(direct){
          for(const s of script.shots){
            if(current.assets.video[s.id]?.confirmed)continue;
            const source=resolveFrame(current,s,framePolicy,frameChoices[s.id]);
            if(source.reason)throw Error('S'+s.id+' · '+source.reason);
          }
        }
        const steps=[
          {kind:'role',items:script.characters,step:2,title:'制作资产'},
          {kind:'frame',items:script.shots,step:3,title:'生成首帧'},
          {kind:'video',items:script.shots,step:4,title:'生成分镜视频'},
        ] as const;
        for(const {kind,items,step,title} of steps){
          if(direct && kind!=='video')continue;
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
            const done=current.versions[kind][slot]?.find(v=>v.status==='completed'&&!v.outdated);
            if(done){
              current=await api<Project>(endpoint+'/'+kind+'/'+slot+'/confirm',{taskId:done.id});
              setProject(current);
              continue;
            }
            const shot='framePrompt' in item?item:undefined;
            const prompt=(kind!=='role'&&ownEdits&&prompts[kind+':'+slot]) ||
              ('appearance' in item ? item.appearance || item.name :
                (kind==='frame'?item.framePrompt:item.videoPrompt) || [item.scene,item.action||item.title,item.lighting].filter(Boolean).join('，'));
            const camera=(ownEdits&&shotCameras[slot])||shot?.camera;
            const settings=kind==='video'?videoSettings:imageSettings;
            const selected=(kind==='video'?modelCatalog?.video:modelCatalog?.image)?.find(m=>m.id===settings.model);
            if(!selected || !selected.counts?.includes(1))throw Error('请先选择支持单次生成一份素材的模型。');
            current=await generateAndAutoConfirm(targetId,kind,slot,prompt,{
              source:direct && kind==='video' && shot ? resolveFrame(current,shot,framePolicy,frameChoices[slot]).selected?.request : undefined,
              count:1,shot,camera:modelCatalog?.cameraMovements?.some(c=>c.id===camera)?camera:'auto',
              requestKey:'autopilot-'+kind+'-'+slot+'-'+(prior?.id||'initial'),
            });
          }
        }
      }
      if(!active())return;
      setAutoStage({step:5,text:'5/5 合成最终成片与字幕…'});
      while(isWorking(current.film))await observe();
      if(!active())return;
      if(current.film&&['result_error','needs_review'].includes(current.film.status))throw Error(current.film.error||'请先核实上次合成任务。');
      if(current.film?.status!=='completed' || current.film.outdated || !!current.film.input.segment!==!!current.segments?.length){
        current=await generateAndAutoConfirm(targetId,'film','main','',{
          segmentFilm:!!current.segments?.length, audioMode:current.audioMode,requestKey:'autopilot-film-main-'+(current.film?.id||'initial'),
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

  function confirmAssetRun(items: number) {
    if (!modelCatalog?.image.some(m => m.id === imageSettings.model)) {
      setError('请先选择图像生成模型。');
      return false;
    }
    const activeImageModel = modelCatalog?.image.find(m => m.id === imageSettings.model);
    const feeText = activeImageModel?.real === false ? '本地模拟预演（免费，不扣费）' : '按实际模型调用计费';
    return !embedded || window.confirm('将生成最多 ' + (items * imageSettings.count) + ' 张资产图，' + feeText + '。确认继续？');
  }

  async function runBatchKind(kind: 'role' | 'frame' | 'video',selected?:string[]) {
    if (!project?.plan) return;
    await run(
      kind === 'role' ? '正在批量制作资产图' : kind === 'frame' ? '正在批量生成分镜首帧' : '正在批量生成分镜视频',
      async () => {
        let current = await api<Project>('/projects/' + project.id);
        if (kind === 'role') {
          for (const r of current.plan!.characters) {
            if(current.plan?.screenplay && r.textOnly) continue;
            if(selected&&!selected.includes(r.id))continue;
            const candidates = current.versions.role[r.id] || [];
            if (current.assets.role[r.id]?.confirmed || candidates.some(isWorking)) continue;
            if (candidates.some(v => ['result_error','needs_review'].includes(v.status))) throw Error('请先核对「' + r.name + '」的生成记录。');
            const existing = candidates.find(v => !v.outdated && v.status === 'completed');
            if (existing) {
              current = await api<Project>('/projects/' + project.id + '/role/' + r.id + '/confirm', { taskId: existing.id });
              setProject(current);
            } else {
              current = await generateAndAutoConfirm(current.id, 'role', r.id, r.appearance);
            }
          }
        } else if (kind === 'frame') {
          for (const s of current.plan!.shots) {
            if (!redraw.includes(s.id) || current.assets.frame[s.id]?.confirmed || lockedFrames.has(s.id)) continue;
            current = await generateAndAutoConfirm(current.id, 'frame', s.id, prompts[`frame:${s.id}`] ?? s.framePrompt);
            setRedraw(old=>old.filter(id=>id!==s.id));
          }
        } else {
          for (const s of current.plan!.shots) {
            if (!inFilter(s) || current.assets.video[s.id]?.confirmed || current.versions.video[s.id]?.some(occupied)) continue;
            const source=resolveFrame(current,s,framePolicy,frameChoices[s.id]);
            if(source.reason || !source.selected) continue;
            const camera = shotCameras[s.id] ?? current.assets?.video?.[s.id]?.input?.camera ?? s.camera ?? 'auto';
            current = await generateAndAutoConfirm(current.id, 'video', s.id, prompts[`video:${s.id}`] ?? s.videoPrompt,
              { camera, source:source.selected.request });
          }
        }
      },
    );
  }

  const draft = project?.id===id && project?.source && !project.plan && !project.analysis ? project : null;
  const creating = !id || !!draft;
  const plan = id && project?.id===id ? project.plan : null;
  const hasAuto = Boolean(plan?.delivery);
  const uploaded = hasAuto && project?.hasSource !== false;
  const legacyProduction = usesLegacyProduction(plan,currentStepSlug);
  const storyFlow = uploaded && !legacyProduction;
  const storySteps = uploaded || (!plan && project?.analysis?.input?.workflow==='analysis');
  const productionReady = !!plan?.screenplay?.confirmed;
  const usingSource = !!plan?.screenplay?.sourceDefault;
  const preparingProduction = storyFlow && !productionReady && (currentStepSlug==='characters'||currentStepSlug==='videos');
  const boundRoles = new Set(plan?.shots.flatMap(s=>s.characters));
  const assetTerms = banList(plan?.screenplay?.settings?.banned);
  const flaggedAssets = assetTerms.length > 0 && plan?.characters.some(r =>
    boundRoles.has(r.id) && scan(assetTerms, r.name + '｜' + r.appearance).length > 0);
  const assetsOpen = productionReady && !!plan && !flaggedAssets && plan.characters.every(r=>!boundRoles.has(r.id) || r.textOnly ||
    project?.assets.role[r.id]?.confirmed && !project.assets.role[r.id]?.outdated);
  useEffect(()=>{
    if (!storyFlow || !id || id!==project?.id) return;
    const part = new URLSearchParams(location.search).get('part');
    const step = currentStepSlug;
    const destination = step==='overview' ? 'script' : step==='frames' ? 'videos'
      : !productionReady && step==='film' ? 'characters' : null;
    if(destination && destination!==step)navigate(projectUrl(id,destination)+(part?'?part='+Number(part):''),{replace:true});
  },[storyFlow,id,project?.id,currentStepSlug,productionReady]);
  useEffect(()=>{
    setManualDelivery(false);
    if (hasAuto) setScriptViewMode('delivery');
  },[project?.id,hasAuto]);
  const rolesReadyCount = plan ? plan.characters.filter(r => project?.assets.role[r.id]?.confirmed).length : 0;
  const framesReadyCount = plan ? plan.shots.filter(s => project?.assets.frame[s.id]?.confirmed).length : 0;
  const segments = plan && project ? segmentViews(project) : [];
  const segmented = segments.length > 0;
  const requestedPart = Number(new URLSearchParams(location.search).get('part')) - 1;
  const hasDraft=segments.some(s=>s.draftLabel && s.draftLabel!=='仅拉片记录');
  const requestedPiece=Number(new URLSearchParams(location.search).get('piece')) || 1;
  const activePart=segments.find(p=>(p.parentIndex??p.index)===requestedPart && (p.piece||1)===requestedPiece)
    || segments.find(p=>(p.parentIndex??p.index)===requestedPart) || segments[0];
  const videoTotal = segments.length || plan?.shots.length || 0;
  const videoDuration = segmented ? segments.reduce((sum, item) => sum + item.target, 0) : plan?.duration || 0;
  const previewCount = segments.filter(p => p.asset?.confirmed && project?.assets.video[p.id]?.input?.modelId === 'local-segment-preview').length;
  const videosReadyCount = (segmented ? segments : plan?.shots || []).filter(s => project?.assets.video[s.id]?.confirmed).length;
  const sources = new Map<string, ReturnType<typeof resolveFrame>>();
  const lockedFrames = new Set<string>();
  const lockedBindings = new Set<string>();
  if (plan && project) for (const shot of plan.shots) {
    sources.set(shot.id,resolveFrame(project,shot,framePolicy,frameChoices[shot.id]));
    for(const v of project.versions.video[shot.id] || []) {
      if (!inFlight(v)) continue;
      lockedBindings.add(shot.id);
      if (!v.input?.frameSource || v.input.frameSource==='generated') lockedFrames.add(v.input?.frameShotId || shot.id);
    }
    if(project.versions.frame[shot.id]?.some(inFlight))lockedBindings.add(shot.id);
  }
  const available = [...sources.values()].filter(s=>!s.reason);
  const canReuse = !!project?.hasSource || !!available.length;
  const withAsset = new Set([...sources].filter(([,s])=>s.options.some(o=>o.request.frameSource==='asset')).map(([id])=>id));
  const batchFrames = plan?.shots.filter(s=>redraw.includes(s.id) && !project?.assets.frame[s.id]?.confirmed && !lockedFrames.has(s.id)).length || 0;
  function pickReference(shot:Shot,disabled:boolean){
    return <FrameChoice shotId={shot.id} source={sources.get(shot.id)!} disabled={disabled || !!autoStage || !!busy}
      onSelect={key=>setFrameChoices(prev=>({...prev,[shot.id]:key}))}/>;
  }
  function confirmBatch(kind:'video'|'frame'){
    const count=kind==='video'?batchVideos:batchFrames;
    if(!count)return;
    const notice=kind==='video' ? '复用已有画面，为 '+count+' 个镜头生成最多 '+(count*videoSettings.count)+' 段视频，不调用生图模型。'
      : '仅为选中的 '+count+' 个镜头生成最多 '+(count*imageSettings.count)+' 张图片。';
    const activeBatchModel = kind === 'video'
      ? modelCatalog?.video.find(m => m.id === videoSettings.model)
      : modelCatalog?.image.find(m => m.id === imageSettings.model);
    const batchFee = activeBatchModel?.real === false ? '本地模拟预演（免费，不扣费），确认继续？' : '按实际模型调用计费，确认继续？';
    if(!embedded || window.confirm(notice+batchFee))void runBatchKind(kind);
  }
  async function singleShot(kind:'video'|'frame', shot:Shot, prompt:string){
    if(!id || !project)return;
    const source=sources.get(shot.id);
    if(kind==='video' && (!source?.selected || source.reason))return;
    try {
      await generateAndAutoConfirm(id,kind,shot.id,prompt,{shot,source:kind==='video'?source?.selected?.request:undefined});
      if(kind==='frame')setRedraw(old=>old.filter(key=>key!==shot.id));
    }catch(e){setError((e as Error).message);}
  }
  const allVideosReady = videoTotal > 0 && videosReadyCount === videoTotal;
  const filmReady = project?.film?.status === 'completed' && !project.film.outdated && Boolean(project.film.file) && !!project.film.input?.segment === segmented;
  const anyAssetGenerated = Boolean(
    project && (Object.values(project.assets.role).length || Object.values(project.assets.frame).length),
  );
  const styleLocked = Boolean(project && (inFlight(project.film) ||
    Object.values(project.versions).some(slots=>Object.values(slots).some(list=>list.some(inFlight)))));
  const anyFrameOrVideoGenerated = styleLocked;
  const currentRatioObj = (modelCatalog?.aspectRatios || []).find(r => r.id === (project?.aspectRatio || '9:16')) || {
    id: project?.aspectRatio || '9:16',
    name: project?.aspectRatio === '16:9' ? '16:9 横屏' : project?.aspectRatio === '1:1' ? '1:1 方屏' : '9:16 竖屏',
    width: project?.aspectRatio === '16:9' ? 1280 : project?.aspectRatio === '1:1' ? 960 : 720,
    height: project?.aspectRatio === '16:9' ? 720 : project?.aspectRatio === '1:1' ? 960 : 1280,
  };

  const isOverview = !storyFlow && currentStepSlug === 'overview';
  const showScript = isOverview || currentStepSlug === 'script';
  const showCharacters = isOverview || currentStepSlug === 'characters' && (!storyFlow || productionReady);
  const showFrames = isOverview || currentStepSlug === 'frames';
  const showVideos = isOverview || currentStepSlug === 'videos' && (!storyFlow || productionReady);
  const showFilm = isOverview || currentStepSlug === 'film' && (!storyFlow || productionReady);
  const showStoryboard = !storyFlow && (segmented ? currentStepSlug === 'frames' : showFrames || showVideos);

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
  const partShots=new Set(segments.filter(s=>(s.parentIndex??s.index)===requestedPart).flatMap(s=>s.shotIds));
  const belongs=(s:Shot)=>(s.productionSourceIds||[s.id.replace(/_\d+$/,'')]).some((id:string)=>partShots.has(id));
  function inFilter(s:Shot) {
    if(shotFilter==='part'&&showFrames&&partShots.size&&!isOverview)return belongs(s);
    if (isOverview) return true;
    if (shotFilter==='assets') return showVideos && withAsset.has(s.id);
    if (shotFilter==='pending') return !(showVideos ? project?.assets.video[s.id]?.confirmed : project?.assets.frame[s.id]?.confirmed);
    if (shotFilter==='short') return (s.targetDuration ?? (s.end - s.start)) < currentVideoMinSec;
    return true;
  }
  const batchVideos = plan?.shots.filter(s=>inFilter(s) && !sources.get(s.id)?.reason && !project?.assets.video[s.id]?.confirmed &&
    !project?.versions.video[s.id]?.some(occupied)).length || 0;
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
    if (id && showScript && storyFlow && deliveryDirty && (stepNum===3 || stepNum===5)) {
      const save=saveOpenStory.current;
      if (!save) {setError('正在处理剧本，请稍候。');return;}
      const part=Number(new URLSearchParams(window.location.search).get('part'));
      void run('正在保留改编草稿',async()=>{
        await save();
        if(workflowRoute.current===id)navigate(projectUrl(id,stepNum===3?'characters':'videos')+(part>0?'?part='+part:''));
      });
      return;
    }
    if (unsaved) {
      window.alert('请先保存或撤销当前修改，再切换步骤。');
      return;
    }
    if (stepNum === 1) {
      const part = new URLSearchParams(window.location.search).get('part');
      navigate(id && project?.hasSource ? projectUrl(id,'analysis')+(part?'?part='+Number(part):'') : root);
      return;
    }
    if (stepNum===2 && hasAuto) { setScriptViewMode('delivery'); setManualDelivery(false); }
    if (!id) return;
    const slugMap: Record<number, StepSlug> = {
      2: 'script',
      3: 'characters',
      4: 'frames',
      5: 'videos',
      6: 'film',
    };
    const part = new URLSearchParams(window.location.search).get('part');
    const selected=segments.find(p=>(p.parentIndex??p.index)+1===Number(part)&&(p.piece||1)===requestedPiece)
      || segments.find(p=>(p.parentIndex??p.index)+1===Number(part));
    let query=selected?segmentQuery(selected):'';
    if(uploaded && (stepNum===2 || (!selected && (stepNum===3 || stepNum===5)))){
      query=Number(part)>0?'?part='+Number(part):'';
    } else if(stepNum===2 && hasAuto){
      const stage=plan?.workflow==='analysis'&&!hasDraft?'stage=assets':'tab=text';
      query='?view=delivery&'+stage+(Number(part)>0?'&part='+Number(part):'');
    }
    navigate(projectUrl(id, slugMap[stepNum] || 'script')+query);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleSaveScript(advanceToCharacters = false) {
    if (!id || !plan || !scriptDraft) return;
    await run('正在保存剧本', async () => {
      const updated = await api<Project>(`/projects/${id}/script`, {
        version: plan.deliveryVersion,
        title: scriptDraft.title,
        hook: scriptDraft.hook,
        continuity: scriptDraft.continuity,
        ...(scriptViewMode==='screenplay' ? {scriptText:scriptDraft.scriptText} : {
          shots:plan.shots.flatMap(s=>{
            const draft=scriptDraft.shots[s.id];
            if(!draft)return [];
            const original={title:s.title,scene:s.scene||'',action:s.action||s.framePrompt||'',
              speaker:s.speaker||(s.caption?'旁白':'无对白'),caption:s.caption||'',audio:s.audio||''};
            const changed=Object.entries(draft).filter(([k,v])=>v!==original[k as keyof typeof original]);
            return changed.length ? [{id:s.id,...Object.fromEntries(changed)}] : [];
          }),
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
      lines.push('## 分镜资产');
      for (const c of curPlan.characters) {
        lines.push(`- **${c.name}**（${({person:'人物',scene:'场景',product:'商品',prop:'道具'})[c.kind || 'person']} · \`${c.id}\`）：${c.appearance}`);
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
        action: s.action || s.framePrompt || '',
        speaker: s.speaker || (s.caption ? '旁白' : '无对白'),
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
    if (scriptDirty) { setError('请先保存剧本，避免覆盖当前修改。'); return; }
    const confirmBatches=Math.ceil((plan?.shots.length||0)/rewriteBatchSize);
    if (!embedded) { setError('本地预览支持编辑和分段预演，AI 改写需要网站文本模型。');return; }
    if (!window.confirm('将按当前剧本分 '+confirmBatches+' 批改写，每批分别计费。相同内容会沿用已完成的批次。继续吗？')) return;
    await run('按剧情改写中 · 共 '+confirmBatches+' 批，完成后同步生成提示词', async () => {
      const updated = await api<Project>(`/projects/${id}/script/rewrite`, {
        version:plan?.deliveryVersion, confirmBatches,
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

  async function handleToggleShotCharacter(shot: Shot, roleId: string) {
    if (!id) return;
    const exists = shot.characters.includes(roleId);
    const next = exists ? shot.characters.filter(cid => cid !== roleId) : [...shot.characters, roleId];
    await run('正在更新关联资产', async () => {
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
                disabled={working || Boolean(autoStage) || ((locked || !!ver.outdated) && !ver.file)}
                onClick={() => {
                  if (locked || ver.outdated) {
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
                  ver.outdated ? '已过期，仅可预览' : working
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

  const sourceProject = project?.hasSource !== false;
  const navSteps = [
    {num:1,title:sourceProject?'原片拉片':'导入剧本',meta:plan ? plan.shots.length+' 镜' : '分析中',
      done:!!plan,enabled:!!id && !!plan && sourceProject},
    {
      num: 2,
      title: sourceProject ? '剧情改编' : '剧本定稿',
      meta: scriptDirty || deliveryDirty ? '未保存' : plan?.workflow==='analysis' && !hasDraft ? '待确认' : plan?.deliveryVersion ? 'V'+plan.deliveryVersion : '',
      done: Boolean(plan && !scriptDirty && !deliveryDirty && (hasDraft || plan.workflow!=='analysis')),
      enabled: Boolean(id && plan),
    },
    {
      num: 3,
      title: '资产制作',
      meta: plan ? (canReuse ? rolesReadyCount+' 张图' : `${rolesReadyCount}/${plan.characters.length} 项`) : '待拆解',
      done: Boolean(plan && rolesReadyCount === plan.characters.length),
      enabled: Boolean(id && plan),
    },
    {
      num: 4,
      title: '分镜首帧',
      meta: plan ? (canReuse ? '可选' : `${framesReadyCount}/${plan.shots.length} 镜`) : '待生成',
      done: Boolean(plan && framesReadyCount === plan.shots.length),
      enabled: Boolean(id && plan),
    },
    {
      num: 5,
      title: segmented ? '分段视频' : '分镜视频',
      meta: plan ? `${videosReadyCount}/${videoTotal} 段` : '待生成',
      done: allVideosReady,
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

  const reviewing = !uploaded && hasAuto && currentStepSlug==='script' && scriptViewMode==='delivery' && !manualDelivery;
  const availableSegmentModels = segmentModels.filter(m => !m.real || supportedSeconds(m, project?.aspectRatio, m.id===segmentSettings.model?segmentSettings.resolution:defaultResolution(m, project?.aspectRatio)).length > 0);
  const unavailableSegmentModels = segmentModels.filter(m => m.real && !availableSegmentModels.includes(m));
  const renderSegmentOption = (m: GenModel) => (
    <option key={m.id} value={m.id}>
      {m.name}{m.real?' · '+durationLabel(m,project?.aspectRatio,m.id===segmentSettings.model?segmentSettings.resolution:defaultResolution(m,project?.aspectRatio))+(m.billingType==='preview-only'?'':' · 计费'):''}
    </option>
  );
  const segmentPicker =
    <label>视频模型 <select aria-label="分段视频模型" className="reuse-select" value={segmentSettings.model}
      disabled={Boolean(autoStage||busy)} onChange={e=>{
        const model=segmentModels.find(m=>m.id===e.target.value);
        if(model)setSegmentSettings({model:model.id, count:1, resolution:defaultResolution(model,project?.aspectRatio)});
      }}>
      {availableSegmentModels.map(renderSegmentOption)}
      {unavailableSegmentModels.length > 0 && (
        <optgroup label="暂未配置可用线路">
          {unavailableSegmentModels.map(renderSegmentOption)}
        </optgroup>
      )}
    </select></label>;
  const segmentResolution = segmentModel?.real && <label>分辨率 <select aria-label="分段视频分辨率" className="reuse-select" value={segmentSettings.resolution}
      disabled={Boolean(autoStage||busy)} onChange={e=>setSegmentSettings(prev=>({...prev,resolution:e.target.value}))}>
      {segmentModel.resolutions?.map(r=><option key={r} value={r}>{r}</option>)}
    </select></label>;
  const segmentControls=<>{segmentPicker}{segmentResolution}</>;
  const modelSeconds = activePart && segmentSeconds(activePart,segmentModel,project?.aspectRatio,segmentSettings.resolution);
  const timingLabel = durationLabel(segmentModel,project?.aspectRatio,segmentSettings.resolution);
  const allowedTimes = supportedSeconds(segmentModel,project?.aspectRatio,segmentSettings.resolution);
  const previewLimit=plan?.segmentFit?.rule.max;
  const productionActions = <>
          {id && plan && !filmReady && !allVideosReady && (
            <button
              type="button"
              className="ghost-btn is-accent"
              disabled={Boolean(autoStage) || Boolean(busy) || unsaved || scriptDirty}
              onClick={() => {
                const direct=canReuse;
                const notice = direct ? '复用已有画面，生成全片剩余的 '+(plan.shots.length-videosReadyCount)+' 镜视频并合成。此操作覆盖所有分镜，不受当前筛选影响。' : '自动制作剩余资产、首帧、视频和成片。';
                if(segmented || !embedded || window.confirm(notice+'按实际调用计费。确认继续？'))void runAutoPilot(id,direct);
              }}
              title={segmented ? '按整段导演稿与资产图生成剩余视频并合成' : canReuse ? '跳过生图，生成全片剩余视频并合成' : '自动完成尚未生成的步骤'}
            >
              <Zap size={13} />
              {segmented ? '按段自动出片' : canReuse ? '复用画面自动出片' : '一键全自动出片'}
            </button>
          )}
          {id && plan && allVideosReady && showFilm && (
            <button
              type="button"
              className="ghost-btn"
              disabled={Boolean(autoStage) || Boolean(slotBusy['film:main'])}
              onClick={() => void generateAndAutoConfirm(id, 'film', 'main', '', {force:filmReady}).catch(e=>setError(e.message))}
            >
              {slotBusy['film:main'] || isWorking(project.film) ? <Loader2 size={13} className="spin" /> : <Film size={13} />}
              {filmReady ? '重新合成' : '合成成片'}
            </button>
          )}
  </>;
  const historyNameCounts = new Map<string, number>();
  for (const item of history) historyNameCounts.set(item.name, (historyNameCounts.get(item.name) || 0) + 1);
  const historyLabel = (item: { id: string; name: string; created?: string }) => formatHistoryLabel(item, historyNameCounts);
  return (
    <div className={'studio-shell recon-studio-shell'+(creating?' vc-home':'')+(reviewing?' ad-review':'')+(segmented && currentStepSlug==='videos'?' segment-page':'')}>
      <div ref={pinnedHeader} className="studio-pinned">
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
              <div onClickCapture={e=>{if(deliveryDirty){e.stopPropagation();window.alert('请先保存或撤销提示词修改。');}}}
                onClick={e=>{if((e.target as HTMLElement).closest('button'))e.currentTarget.closest('details')!.open=false;}}>
                <strong>剧本与分段</strong>
                <button onClick={()=>setScriptViewMode('screenplay')}>纯文本剧本</button>
                <button onClick={()=>setScriptViewMode('table')}>分镜脚本表</button>
                <button onClick={()=>setManualDelivery(true)}>手动分段与旧进度</button>
                <button onClick={()=>{setScriptViewMode('screenplay');setRewritePanelOpen(true);}}>剧情与卖点二创</button>
                <strong>继续制作</strong>
                <button onClick={()=>navigate(projectUrl(id,'overview'))}>单页全览</button>
                {productionActions}
              </div>
            </details>
          ) : <>
            {id && plan && !uploaded && !creating && <button className="ghost-btn overview-link" disabled={unsaved}
              onClick={() => navigate(projectUrl(id, isOverview ? 'characters' : 'overview'))}>
              <Layers size={13}/>{isOverview ? '分步制作' : '单页全览'}
            </button>}
            {(!storyFlow || (showVideos && segments.length>0 && segments.every(p=>p.directionReady))) && currentStepSlug!=='analysis' && (currentStepSlug!=='film'||filmReady) && productionActions}
          </>}
          {id && !creating && (
            <Link to={root} className="ghost-btn" onClick={e=>{if((unsaved||scriptDirty)&&!window.confirm('放弃当前修改并新建项目？'))e.preventDefault();}}>
              <ArrowLeft size={13} /> 新建
            </Link>
          )}
          <select
            aria-label="项目记录"
            disabled={!!busy || !!autoStage || unsaved || scriptDirty}
            className="project-switcher"
            value={creating?'':id || ''}
            onChange={e => {setImportTab('video');navigate(e.target.value ? projectUrl(e.target.value) : root);}}
          >
            <option value="">项目记录 ({history.length})</option>
            {history.map(item => <option key={item.id} value={item.id}>{historyLabel(item)}</option>)}
          </select>
        </div>
      </header>

      {!creating && id && project?.id === id && (
        <nav className="workflow-stepper" aria-label="创作步骤导航">
          <div className={'workflow-stepper-inner'+(storySteps?' story-steps':'')}>
            {navSteps.filter(s=>!storySteps||s.num!==4).map(({num, title, enabled, done, meta}, index) => {
              if (storySteps && num===5) title='分段导演稿与视频';
              if (storySteps && num===2) {
                title='剧情改编（可选）';
                done=productionReady && !usingSource && !plan?.storyDraft && !(showScript && deliveryDirty);
                meta=showScript && deliveryDirty?'未保存':plan?.storyDraft?'草稿':usingSource?'沿用原片':done?'已定稿':'';
              }
              if (storyFlow && num===3) {
                done=assetsOpen;
                meta=!productionReady?'':assetsOpen?'已就绪':flaggedAssets?'待替换':rolesReadyCount+' 张图';
              }
              if (storyFlow && num===5 && !segments.some(s=>s.directionReady)) {
                enabled=productionReady; done=false;
                meta=!productionReady?'':assetsOpen?'待编排':flaggedAssets?'待替换':'可编辑';
              }
              if (storyFlow && num===6 && !allVideosReady) enabled=false;
              const active = plan ? currentStepSlug === ['analysis','script','characters','frames','videos','film'][num-1] : index===0;
              return <button type="button" className="production-step" key={num}
                aria-current={active ? 'step' : undefined} data-complete={done} title={meta}
                disabled={!enabled || !!busy || !!autoStage}
                onClick={() => {
                  if (active) return;
                  if (scriptDirty && showScript) {
                    if (num === 3) void handleSaveScript(true);
                    else setError('请先保存剧本修改。');
                    return;
                  }
                  jumpToStep(num);
                }}>
                <span className="production-index">{done && !active ? <Check size={14}/> : index+1}</span>
                <span>{title}</span>
                <small>{meta}</small>
              </button>;
            })}
          </div>
        </nav>
      )}
      </div>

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
                busy={busy||autoStage?.text||''} error={error} stage={stageSource} launch={launchVideo}/>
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
                              {m.name || m.id}{m.tag ? ` · ${m.tag}` : ''}（单镜 {rangeText}）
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
                        setHistory(prev => [{ id: created.id, name: created.title, created: (created as any).created }, ...prev.filter(h => h.id !== created.id)]);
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
                  <Clapperboard size={17}/><span>{historyLabel(row)}</span><ArrowRight size={16}/>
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
                    const {modelId,goal,limit,language,workflow,storyWorkflow,depth}=project.analysis!.input;
                    await api('/projects/'+id+'/analysis/main/generate',{automatic:true,analysisModel:modelId,workflow,goal,limit,language,storyWorkflow,depth,requestKey:crypto.randomUUID()});
                    if(workflow==='replicate')void runAutoPilot(id,project.analysis?.input?.production?.reuseFrames===true);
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
                    onClick={() => navigate(root)}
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
                    <h2>{project?.analysis?.input?.progressMessage || 'AI 正在拆解参考视频分镜与资产…'}</h2>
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
            {currentStepSlug==='analysis' && project.analysis && FAILED.includes(project.analysis.status) && <div role="alert" className="toast-banner is-error">
              {project.analysis.error||'还有待核实的原片分析，当前仅展示已保存的结果。'}</div>}
            {currentStepSlug==='analysis' && <React.Fragment key={id}><SourceStudy id={id} source={embedded ? project.source.replace(/^\/demo\//,'/api/video-reconstruction/') : project.source}
              api={api} initial={Math.max(0,requestedPart||0)} fallback={hasAuto?undefined:((plan as any).originalPlan||plan)}
              assets={storyFlow?part=>navigate(projectUrl(id,'characters')+'?part='+part):undefined}
              next={part=>{
                setManualDelivery(false);
                setScriptViewMode(hasAuto?'delivery':'table');
                navigate(projectUrl(id,'script')+'?part='+part);
              }}/></React.Fragment>}
            {preparingProduction && (prepareFailure ?
              <div role="alert" className="toast-banner is-error"><span>{prepareFailure}</span>
                <button onClick={()=>setPrepareRetry(n=>n+1)}>重新载入</button>
              </div> : <div role="status" className="ss-loading"><Loader2 className="spin"/>正在根据原片整理分场剧本与资产…</div>)}
            {/* Project Context Strip (Only shown in Overview mode to avoid double headers in per-step views) */}
            {isOverview && (
              <section id="section-project-bar" className="project-bar">
                <div className="project-bar-left">
                  <h1>{plan.title}</h1>
                  <span className="project-meta-inline">
                    {plan.characters.length} 项资产 · {plan.shots.length} 镜 · {plan.duration.toFixed(1)} 秒 · {styles.find(s => s.id === project.style)?.name || project.style}
                  </span>
                </div>
              </section>
            )}

            {/* STEP 6: Completed Film Showcase or Pre-Synthesis Panel */}
            {showFilm && (
              filmReady && project.film?.file ? (
                <section id="section-film" className={segmented && !isOverview?"film-showcase film-review":"film-showcase"} aria-label="成片预览">
                  <div className="film-showcase-player">
                    <video key={project.film.id} ref={filmPlayer} src={project.film.file} controls playsInline>
                      <track src={project.film.file + '?captions=1'} label="字幕" srcLang="zh" kind="captions" default />
                    </video>
                  </div>
                  <div className="film-showcase-body">
                    <div className="showcase-badge"><Check size={13} /> {previewCount ? '含 '+previewCount+' 段本地节奏预演' : project.hasSource === false ? '剧本成片已就绪' : '复刻成片已就绪'}</div>
                    <h2>{plan.title} · {previewCount ? '本地合成预览' : project.hasSource === false ? '剧本生成成片' : '完整复刻成片'}</h2>
                    <p>
                      已将 {videoTotal} 段{segmented ? '剧情' : '分镜'}视频与台词字幕合成为 {videoDuration.toFixed(1)} 秒成片（{currentRatioObj.name} · {currentRatioObj.width} × {currentRatioObj.height} MP4 · {project.hasSource === false ? '纯剧本合成' : project.film.input?.audioMode === 'mute' ? '静音字幕版' : '保留原片音轨'}）。
                      {segmented?'选择片段可跳转播放，点击调整可单独返工。':project.hasSource === false ? '可直接预览或下载成片。' : '切换音轨后会重新合成。'}
                    </p>
                    {project.hasSource !== false && modelCatalog?.audioModes && (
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
                    {segmented && !isOverview && <FilmChapters parts={segments} player={filmPlayer} project={id}
                      onEdit={part=>navigate(projectUrl(id,'videos')+segmentQuery(part))}/>}
                  </div>
                </section>
              ) : !isOverview ? (
                <section id="section-film" className="film-pending-card">
                  <div className="section-bar">
                    <div className="section-bar-title">
                      <div>
                        {project.film?.outdated && <p role="status">内容有更新，旧成片仅供对照。{project.film.file && <button className="btn-mini" onClick={()=>setPreview({file:project.film!.file!,video:true})}>查看旧版</button>}</p>}
                        <h2>合成最终成片（{currentRatioObj.name} · {currentRatioObj.width} × {currentRatioObj.height}）</h2>
                        <p>{segmented ? '分段视频' : '分镜视频'}已完成 {videosReadyCount}/{videoTotal} 段，全部确认后即可合成带字幕的 MP4 成片</p>
                        {previewCount>0 && <p>其中 {previewCount} 段为原片调速的本地预演。</p>}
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
                          <ArrowLeft size={14} /> {segmented ? '返回分段视频' : '返回生成分镜视频'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-primary-action"
                        disabled={!allVideosReady || Boolean(autoStage) || Boolean(slotBusy['film:main'])}
                        onClick={() => void generateAndAutoConfirm(id, 'film', 'main', '', { audioMode: project.audioMode || 'original', force: true }).catch(e=>setError(e.message))}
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
            {showScript && storyFlow && <React.Fragment key={id}>
              <StoryStudio id={project.id} source={project.source} api={api} initial={requestedPart}
                registerSave={save=>{saveOpenStory.current=save;}} models={modelCatalog?.text||[]}
                onDirtyChange={setDeliveryDirty}
                selectPart={number=>navigate(projectUrl(project.id,'script')+'?part='+number,{replace:true})}
                refresh={async (advance,part)=>{
                  const fresh=await api<Project>('/projects/'+project.id);
                  if(workflowRoute.current!==project.id)return;
                  setProject(fresh);
                  if(advance)navigate(projectUrl(project.id,'characters')+'?part='+part);
                }}/>
            </React.Fragment>}
            {showScript && !storyFlow && scriptDraft && (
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
                    共 {plan.shots.length} 镜 · {plan.characters.length} 项资产 · {plan.duration.toFixed(1)} 秒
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
                  <button type="button" className="btn-mini" disabled={scriptDirty} onClick={() => jumpToStep(3)}>
                    {plan.characters.length?`查看 ${plan.characters.length} 项资产`:'进入资产制作'} <ArrowRight size={12} />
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
                  <label className="script-rewrite-checkbox" title={anyAssetGenerated ? '已有生成的资产图或分镜图，为避免素材错位已自动锁定原主体' : '勾选后将同步把第 02 步主体/商品卡替换为你的新产品与新角色'}>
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
                        onClick={() => setScriptViewMode('screenplay')} disabled={scriptDirty && scriptViewMode!=='screenplay'}
                      >
                        纯文本剧本
                      </button>
                      <button
                        type="button"
                        className={`gen-seg-btn ${scriptViewMode === 'table' ? 'is-active' : ''}`}
                        aria-pressed={scriptViewMode === 'table'}
                        onClick={() => setScriptViewMode('table')} disabled={scriptDirty && scriptViewMode!=='table'}
                      >
                        分镜脚本表
                      </button>
                      <button
                        type="button"
                        className={`gen-seg-btn ${scriptViewMode === 'delivery' ? 'is-active' : ''}`}
                        aria-pressed={scriptViewMode === 'delivery'}
                        disabled={scriptDirty} onClick={() => setScriptViewMode('delivery')}
                      >
                        {hasAuto?(manualDelivery?'手动分段':'分镜工作台'):'分段交付'}
                      </button>
                    </div>
                    <span className="plain-script-meta">
                      {scriptViewMode === 'delivery'
                        ? `来自分镜脚本表 · ${plan.shots.length} 镜 · ${plan.duration.toFixed(1)} 秒`
                        : `共 ${plan.shots.length} 场 · ${plan.duration.toFixed(1)} 秒 · ${scriptDraft.scriptText.length} 字`}
                    </span>
                    {scriptViewMode==='screenplay'&&<span className="plain-script-meta">保留场号和时码，编辑画面、对白或音效</span>}
                    {scriptDirty && <span className="script-status-tag is-dirty">未保存</span>}
                    {!scriptDirty && scriptSavedNotice && <span className="script-status-tag is-saved"><Check size={11} /> 已同步至生成提示词</span>}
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
                    <AutoDelivery id={project.id} api={api} models={modelCatalog?.text || []}
                      onAssets={()=>jumpToStep(3)} onSource={()=>navigate(projectUrl(project.id,'analysis')+'?part='+(Number(new URLSearchParams(window.location.search).get('part'))||1))}
                      assetSummary={<AssetSummary entries={plan.characters}/>}
                      renderSetup={info=><AfterAnalysis {...info} project={{...project,plan}} models={modelCatalog?.text||[]}
                        analysisModel={project.analysis?.input?.modelId}
                        disabled={info.disabled||!!busy||!!autoStage}
                        preview={!embedded&&!!modelCatalog?.text?.some(m=>m.billingType==='preview-only')}
                        videoTiming={segmentModel?{model:segmentModel.id,name:segmentModel.name,real:!!segmentModel.real,
                          resolution:segmentSettings.resolution,seconds:allowedTimes,label:timingLabel,
                          controls:segmentPicker,resolutionPicker:segmentResolution}:undefined}/>}
                      onReplicate={()=>void runAutoPilot(project.id,true)}
                      onDirtyChange={setDeliveryDirty}
                      onVersionChange={version => {
                        if (version === plan.deliveryVersion) return;
                        void api<Project>('/projects/' + project.id).then(fresh => {
                          if (workflowRoute.current === fresh.id) setProject(fresh);
                        }).catch(e => setError(e.message));
                      }}/>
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
                          const speakerOptions = ['旁白', ...plan.characters.filter(c => !c.kind || c.kind === 'person').map(c => c.name), '无对白'];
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
                                  <span className="tbl-shot-time">{Number(shot.start.toFixed(3))}s – {Number(shot.end.toFixed(3))}s（{Number((shot.end - shot.start).toFixed(1))}秒）</span>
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
                                            title="点击前往第 02 步查看或锁定该资产图"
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
                                    <span className="viewport-tag">{Number(shot.start.toFixed(3))}s</span>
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
                  <button type="button" className="btn-secondary" onClick={() => jumpToStep(1)} disabled={scriptDirty}>
                    <ArrowLeft size={14} /> 返回导入原片
                  </button>
                  <button
                    type="button"
                    className="btn-primary-action"
                    disabled={Boolean(busy) || Boolean(autoStage)}
                    onClick={() => (scriptDirty ? void handleSaveScript(true) : jumpToStep(3))}
                  >
                    <span>{scriptDirty ? '保存剧本并进入下一步：资产制作' : `下一步：资产制作 (${rolesReadyCount}/${plan.characters.length})`}</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </section>
            )}

            {showCharacters && (
              <section id="section-characters" className="studio-section">
                {!embedded && <p className="local-production-note">本地预演 · 使用上传图或示例图测试流程，不调用付费生图模型。</p>}
                <AssetStudio project={{...project, plan}} api={api} embedded={embedded}
                  busy={Boolean(busy || autoStage)} onDirtyChange={setAssetDirty}
                  onChange={setProject} onNext={() => jumpToStep(storyFlow?5:4)}
                  onVideos={() => jumpToStep(5)} reusable={available.length} segmentCount={segments.length}
                  onGenerate={async (slot, prompt) => {
                    if (!confirmAssetRun(1)) return;
                    await run('正在生成资产图', async () => {
                      await generateAndAutoConfirm(project.id, 'role', slot, prompt);
                    });
                  }}
                  focusPart={requestedPart>=0 && activePart && (!storyFlow||new URLSearchParams(location.search).get('ref')==='part') ? {index:requestedPart,assetIds:segments.filter(s=>(s.parentIndex??s.index)===requestedPart).flatMap(s=>s.references.map(r=>r.id))}:undefined}
                  onGenerateAll={async selected => {
                    if (confirmAssetRun(selected.length)) await runBatchKind('role',selected);
                  }}
                  settings={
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
                          disabled={styleLocked || Boolean(autoStage) || Boolean(busy)}
                          className={`compact-style-chip ${active ? 'is-selected' : ''}`}
                          onClick={() => void run('正在切换画风', async () => {
                            setProject(await api<Project>(`/projects/${id}/style`, { style: s.id }));
                          })}
                          title={styleLocked ? '任务处理中或待核实，暂不能改画风' : s.description}
                        >
                          <img src={`/demo/fixtures/${s.image}.webp`} alt="" />
                          <span>{s.name}</span>
                          {active && <Check size={11} className="compact-style-check" />}
                        </button>
                      );
                    })}
                  </div>
                  {styleLocked && <span className="compact-style-lock">已锁定</span>}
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
                              title={anyFrameOrVideoGenerated ? '任务处理中或待核实，暂不能改画幅' : ar.description}
                            >
                              {ar.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {renderModelBar('image', undefined, true)}
              </div>
                  }
                />
              </section>
            )}

            {showVideos && segmented && <SegmentStudio projectId={project.id} source={project.source}
              parts={segments} active={activePart.index} settings={<>
                {segmentControls}
                {segmentModel && <React.Fragment key={project.id+segmentModel.id+segmentSettings.resolution+(previewLimit||'')}>
                  <DurationFit<Project>
                  project={project.id} model={segmentModel} ratio={project.aspectRatio} resolution={segmentSettings.resolution}
                  active={activePart.parentIndex??activePart.index} currentLimit={previewLimit}
                  locked={!!autoStage||!!busy||unsaved||isWorking(project.film)} api={api}
                  onChange={next=>{
                    if(workflowRoute.current!==project.id)return;
                    setProject(next);
                    navigate(projectUrl(project.id,'videos')+'?part='+((activePart.parentIndex??activePart.index)+1),{replace:true});
                  }}/></React.Fragment>}
              </>}
              busy={!!autoStage || !!busy || unsaved || isWorking(project.film) || Object.values(slotBusy).some(Boolean)}
              progress={autoStage?.text} simulated={!segmentModel?.real}
              modelNotice={!segmentModel?.real ? '原片调速预演 · 可试算不同秒数' :
                timingLabel+' · '+(modelSeconds && modelSeconds>activePart.target ? '本段按 '+modelSeconds+' 秒计费，合成时裁至 '+activePart.target+' 秒' : '提交前核对费用')}
              onDirection={storyFlow ? async (action,part,text)=>{
                setError('');
                const next=await api<Project>('/projects/'+project.id+'/story/direction',{
                  action, version:plan.screenplay?.version, index:part?.parentIndex??part?.index,signature:part?.signature,text,
                });
                if(workflowRoute.current===project.id)setProject(next);
              } : undefined}
              onDirtyChange={setDeliveryDirty}
              onSelect={index=>navigate(projectUrl(project.id,'videos')+segmentQuery(segments[index]),{replace:true})}
              onGenerate={slot=>void startSegments(slot)} onBatch={()=>void startSegments()}
              onConfirm={(slot,taskId)=>void selectCandidate('video',slot,taskId)}
              onEdit={index=>navigate(projectUrl(project.id,'script')+'?view=delivery&part='+((segments[index]?.parentIndex??index)+1)+'&tab=text')}
              onAssets={()=>storyFlow&&!unsaved ? navigate(projectUrl(project.id,'characters')+'?part='+((activePart.parentIndex??activePart.index)+1)+'&ref=part') : jumpToStep(3)} onNext={()=>jumpToStep(6)}/>}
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

              {showFrames && !isOverview ? (
                <div className="reuse-callout">
                  <div><strong>按需补首帧</strong>
                    <p>{segmented ? '首帧可留作构图参考。分段生成会直接使用资产图和原片参考帧，可跳过此步。' : '只勾选要改变人物、场景或构图的镜头。其余镜头直接沿用已有画面。'}</p>
                  </div>
                  <button type="button" className="btn-primary-action" onClick={()=>jumpToStep(5)}>
                    {segmented ? '前往分段视频' : '使用现有画面做视频'}<ArrowRight size={15}/>
                  </button>
                </div>
              ) : (
                <div className="reuse-callout">
                  <div><strong>{available.length} 镜已有可用画面</strong>
                    <p>原片 {available.filter(s=>s.selected?.request.frameSource==='original').length} 镜 · 资产图 {available.filter(s=>s.selected?.request.frameSource==='asset').length} 镜 · 首帧 {available.filter(s=>s.selected?.request.frameSource==='generated').length} 镜
                      {available.length<plan.shots.length?' · 待选画面 '+(plan.shots.length-available.length)+' 镜':''}。每镜使用一张参考图，其余资产沿用文字设定。</p>
                  </div>
                  <label>画面来源
                    <select aria-label="默认画面来源" className="reuse-select" value={framePolicy} disabled={Boolean(autoStage||busy)}
                      onChange={e=>setFramePolicy(e.target.value as FramePolicy)}>
                      <option value="reuse">自动复用</option>
                      {project.hasSource && <option value="original">优先原片</option>}
                      <option value="assets">优先关联资产</option>
                    </select>
                  </label>
                  {Object.keys(frameChoices).length>0 && <button type="button" className="btn-mini" disabled={!!autoStage||!!busy}
                    onClick={()=>setFrameChoices({})}>清除单镜选择</button>}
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
                      disabled={!!autoStage || !!busy || !batchFrames}
                      onClick={() => confirmBatch('frame')}
                      title="仅补充已勾选的镜头，保留已确认首帧"
                    >
                      <Sparkles size={13} /> 生成所选首帧{batchFrames?' · '+batchFrames:''}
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
                      disabled={!!autoStage || !!busy || !batchVideos || inFlight(project.film)}
                      onClick={() => confirmBatch('video')}
                      title="仅生成当前筛选结果中有参考画面的待生成镜头"
                    >
                      <Film size={13} /> 批量生成视频 · {batchVideos}
                    </button>
                  </div>,
                  true,
                )}
                {!isOverview ? (
                  <>
                  <div className="sb-filter-bar">
                    <div className="gen-seg-control" aria-label="分镜筛选">
                      {showFrames && partShots.size>0 && <button className={'gen-seg-btn '+(shotFilter==='part'?'is-active':'')}
                        onClick={()=>setShotFilter('part')}>第 {requestedPart+1} 段 ({plan.shots.filter(belongs).length})</button>}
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
                        {showFrames?'未补图':'待生成'} ({plan.shots.filter(s => !(showVideos ? project.assets.video[s.id]?.confirmed : project.assets.frame[s.id]?.confirmed)).length})
                      </button>
                      {showVideos && (withAsset.size>0 || shotFilter==='assets') && (
                        <button type="button" className={'gen-seg-btn '+(shotFilter==='assets'?'is-active':'')}
                          onClick={()=>setShotFilter('assets')}>关联资产图 ({withAsset.size})</button>
                      )}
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
                    <button type="button" className="btn-mini" disabled={scriptDirty} onClick={() => jumpToStep(3)}>
                      <ArrowLeft size={11} /> 返回资产制作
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
                      .filter(({shot})=>inFilter(shot))
                      .map(({ shot, shotIdx }) => {
                      const frameKey = `frame:${shot.id}`;
                      const videoKey = `video:${shot.id}`;
                      const frameAsset = project.assets.frame[shot.id];
                      const videoAsset = project.assets.video[shot.id];
                      const frameBusy = Boolean(slotBusy[frameKey]) || isWorking(frameAsset);
                      const videoBusy = Boolean(slotBusy[videoKey]) || isWorking(videoAsset);
                      const source = sources.get(shot.id)!;
                      const frameLocked = lockedFrames.has(shot.id);
                      const videoLocked = inFlight(project.film);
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
                              {showFrames && !frameAsset?.confirmed && !frameLocked &&
                                <input className="reuse-check" type="checkbox" aria-label={'补画 S'+shot.id}
                                  checked={redraw.includes(shot.id)} disabled={frameBusy||!!busy||!!autoStage}
                                  onChange={e=>setRedraw(e.target.checked ? [...redraw,shot.id] : redraw.filter(key=>key!==shot.id))}/>}
                              <span className="sb-shot-num">SHOT {shot.id}</span>
                              <strong className="sb-card-title">{shot.title}</strong>
                              <span className={`sb-card-time ${isTooShort ? 'is-warn' : ''}`}>
                                {Number(shot.start.toFixed(3))}s – {Number(shot.end.toFixed(3))}s（{project.hasSource === false ? '计划' : '原片'} {rawDur}秒{isTooShort ? ' · 短于模型最小秒数' : ''}）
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
                                    disabled={frameBusy || !!autoStage || !!busy}
                                    onClick={() => void singleShot('frame', shot, framePromptText)}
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
                                    disabled={videoBusy || !!autoStage || !!busy || !!source.reason}
                                    onClick={() => void singleShot('video', shot, videoPromptText)}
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

                          <div className={`sb-card-body ${showFrames && !project.hasSource ? 'is-no-ref' : ''}`}>
                            {(!showFrames || project.hasSource) && (
                            <div className="sb-card-media-col">
                              {showFrames ? (
                                <>
                                  <span className="sb-card-col-label">原片参考（{Number(shot.start.toFixed(3))}s）</span>
                                  <button
                                    type="button"
                                    className="sb-card-media-box"
                                    onClick={() => setPreview({ file: origUrl, caption: `SHOT ${shot.id} 原片首帧` })}
                                    title="点击放大查看原片帧"
                                  >
                                    <img src={origUrl} alt={`原片第 ${shot.id} 镜`} />
                                    <span className="sb-media-badge is-ref">{Number(shot.start.toFixed(3))}s</span>
                                  </button>
                                </>
                              ) : (
                                <>
                                  <span className="sb-card-col-label">视频参考画面</span>
                                  {source.selected ? (
                                    <button type="button" className="sb-card-media-box reuse-image"
                                      onClick={()=>setPreview({file:source.selected!.src,caption:source.selected!.label})}>
                                      <img src={source.selected.src} alt={'S'+shot.id+' '+source.selected.label} loading="lazy"/>
                                      <span className="sb-media-badge is-ref">{source.selected.label}</span>
                                    </button>
                                  ) : <div className="sb-card-media-box is-empty"><ImageIcon size={18}/>待选画面</div>}
                                  {pickReference(shot,videoLocked||videoBusy)}
                                </>
                              )}
                            </div>
                            )}

                            <div className="sb-card-director-col">
                              <div className="sb-card-cast-row">
                                <span className="sb-card-col-label">关联资产</span>
                                <div className="sb-cast-group" aria-label="关联资产">
                                  {activeRoles.length > 0 ? (
                                    activeRoles.map(r => (
                                      <button
                                        key={r.id}
                                        type="button"
                                        className="sb-role-tag is-active"
                                        onClick={() => jumpToStep(3)}
                                        title="点击前往第 02 步查看或调整该资产图"
                                      >
                                        <Check size={10} /> {r.name}
                                      </button>
                                    ))
                                  ) : (
                                    <span className="sb-pill">空镜（无人）</span>
                                  )}
                                  {!lockedBindings.has(shot.id) && plan.characters.length > 0 && (
                                    <button
                                      type="button"
                                      className="sb-cast-toggle"
                                      onClick={() => setExpandedCastShotId(castExpanded ? null : shot.id)}
                                    >
                                      {castExpanded ? '收起资产' : `调整资产 (${plan.characters.length})`}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {castExpanded && !lockedBindings.has(shot.id) && (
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
                                  <strong>台词：</strong>
                                  {shot.speaker && !shot.caption.startsWith(shot.speaker + '：') ? `${shot.speaker}：` : ''}
                                  {/^[“"「『]/.test(shot.caption.trim()) ? shot.caption : `“${shot.caption}”`}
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
                                      onClick={() => setPreview({ file: frameAsset.file!, caption: `SHOT ${shot.id} 复刻首帧` })}
                                    >
                                      <img src={frameAsset.file} alt={`复刻首帧 ${shot.id}`} />
                                      {frameAsset.confirmed && <span className="sb-media-badge is-ok"><Check size={10} /> 已采纳</span>}
                                    </button>
                                  ) : (
                                    <div className="sb-card-media-box is-empty">
                                      {frameBusy ? <Loader2 size={18} className="spin" /> : <ImageIcon size={18} />}
                                      <span>{frameBusy ? '生成中…' : source.selected ? '可复用 · 无需补图' : '可按需补图'}</span>
                                    </div>
                                  )}
                                  {renderCandidateStrip('frame', shot.id, frameLocked)}
                                </>
                              ) : (
                                <>
                                  <span className="sb-card-col-label">复刻动态视频 / 候选选版</span>
                                  {videoAsset?.file ? (
                                    <div className="sb-card-media-box">
                                      <video src={videoAsset.file} poster={source.selected?.src || undefined} controls playsInline preload="metadata" />
                                    </div>
                                  ) : (
                                    <div className="sb-card-media-box is-empty">
                                      {videoBusy ? <Loader2 size={18} className="spin" /> : <Film size={18} />}
                                      <span>{videoBusy ? '生成中…' : source.reason || '待生成视频'}</span>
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
                      <th style={{ width: isOverview ? '156px' : '172px' }}>关联资产与台词</th>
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
                      const source = sources.get(shot.id)!;
                      const frameLocked = lockedFrames.has(shot.id);
                      const videoLocked = inFlight(project.film);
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
                              <span className="tbl-shot-time">{Number(shot.start.toFixed(3))}s – {Number(shot.end.toFixed(3))}s（原片 {Number((shot.end - shot.start).toFixed(1))}秒）</span>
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
                              <div className="sb-cast-group" aria-label="关联资产">
                                {lockedBindings.has(shot.id) ? (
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
                                  <span className="viewport-tag">{Number(shot.start.toFixed(3))}s</span>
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
                                  <span>{frameBusy ? '生成中…' : source.selected ? '可复用 · 无需补图' : '可按需补图'}</span>
                                </div>
                              )}
                              {isOverview && !frameAsset?.confirmed && !frameLocked && <label className="reuse-inline">
                                <input type="checkbox" className="reuse-check" checked={redraw.includes(shot.id)} disabled={frameBusy||!!busy||!!autoStage}
                                  onChange={e=>setRedraw(e.target.checked ? [...redraw,shot.id] : redraw.filter(key=>key!==shot.id))}/>补画 S{shot.id}
                              </label>}
                              {isOverview && pickReference(shot,videoLocked||videoBusy)}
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
                                    <video src={videoAsset.file} poster={source.selected?.src || undefined} controls playsInline preload="metadata" />
                                  </div>
                                ) : (
                                  <div className="tbl-media-box is-empty">
                                    {videoBusy ? <Loader2 size={18} className="spin" /> : <Film size={18} />}
                                    <span>{videoBusy ? '生成中…' : source.reason || '待生成视频'}</span>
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
                                    disabled={frameBusy || !!autoStage || !!busy}
                                    onClick={() => void singleShot('frame', shot, framePromptText)}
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
                                    disabled={videoBusy || !!autoStage || !!busy || !!source.reason}
                                    onClick={() => void singleShot('video', shot, videoPromptText)}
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
                    <ArrowLeft size={14} /> {showFrames ? '上一步：资产制作' : '上一步：分镜首帧'}
                  </button>
                  <button type="button" className="btn-primary-action" onClick={() => jumpToStep(showFrames ? 5 : 6)}>
                    <span>{segmented ? '前往分段视频' : showFrames ? `下一步：生成分镜视频 (${videosReadyCount}/${plan.shots.length})` : '下一步：合成最终成片'}</span>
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
