import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Box, Car, Check, ChevronDown, Clapperboard, Image as ImageIcon, Layers,
  Loader2, LockKeyhole, Maximize2, Package, Pencil, Plus, Search, SlidersHorizontal,
  Sparkles, Trash2, Upload, UserRound, X,
} from 'lucide-react';
import { MOBILE_IMAGE_ACCEPT, normalizeImageFile, referenceImageOptions } from '../utils/imageNormalization';
import { canReuseSource } from '../../../shared/reconstructionSource.mjs';
import { banList, scan } from '../../../shared/storyTerms.mjs';
import './asset-studio.css';

const kinds = {
  person: { name: '人物', icon: UserRound, hint: '年龄、发型、服装、体态和辨识特征' },
  scene: { name: '场景', icon: ImageIcon, hint: '地点、布局、光源方向、色调与环境细节' },
  vehicle: { name: '载具', icon: Car, hint: '车型、车身配色、车窗、内饰与比例' },
  product: { name: '商品', icon: Package, hint: '包装、尺寸、颜色、材质和品牌标识' },
  prop: { name: '道具', icon: Box, hint: '外形、材质、使用方式和镜头中的位置' },
} as const;
type Kind = keyof typeof kinds;
type Filter = Kind | 'all';
const allKinds = Object.keys(kinds) as Kind[];
const maxAssets = 120;
const kindOf = (value?: string): Kind => allKinds.find(k => k === value) ?? 'person';
type Role = { assetType?: string; textOnly?: boolean; faceFrom?: string; identityId?: string; stage?: string; storyKey?: string;
  id: string; name: string; appearance: string; kind?: string; referenceShotIds?: string[]; referenceShotId?: string; replacement?:boolean; replacementPending?:boolean; replacementReason?:string };
type Shot = { id: string; title?: string; characters: string[]; start: number; end: number; productionSourceIds?:string[] };
type ImageTask = {
  id: string; status: string; confirmed?: boolean; outdated?: boolean; file?: string | null; error?: string;
  input?: { model?: string; uploaded?: boolean; allowPartialAssets?: boolean; frameSource?: string; frameShotId?: string; assetId?: string;
    roles?: { slot: string }[]; segment?:boolean; shotIds?:string[]; references?:{id:string;shotId?:string}[] };
};
type Project = {
  segments?: { id:string; index:number; parentIndex?:number; shotIds:string[]; signature:string; directionReady?:boolean }[];
  id: string; plan: { characters: Role[]; shots: Shot[]; screenplay?: { confirmed?: boolean; settings?: { banned?: string } } }; hasSource?: boolean;
  assets: { role: Record<string, ImageTask>; frame: Record<string, ImageTask>; video?: Record<string, ImageTask> };
  versions?: { role?: Record<string, ImageTask[]>; frame?: Record<string, ImageTask[]>; video?: Record<string,ImageTask[]> };
};
export type AssetStudioProps = {
  project: Project; busy: boolean; embedded: boolean; settings: React.ReactNode;
  onGenerate: (id: string, prompt: string) => Promise<void>; onGenerateAll: (selected:string[]) => Promise<void>;
  focusPart?:{index:number;assetIds:string[]};
  onChange: (project: any) => void;
  api: <T>(endpoint: string, body?: object | FormData, methodOverride?: string) => Promise<T>;
  onNext: () => void;
  onVideos?: () => void; reusable?:number; segmentCount?:number; onDirtyChange?: (dirty: boolean) => void;
};
type Draft = { id?: string; replaceRoleId?: string; name: string; kind: Kind; appearance: string; shotIds: string[]; referenceShotId?: string };
const working = (asset: ImageTask) => ['queued', 'running'].includes(asset.status);
const uncertain = (asset: ImageTask) => ['needs_review', 'result_error'].includes(asset.status);
const usable = (asset?: ImageTask) => asset?.status === 'completed' && !asset.outdated && !!asset.file;
const adopted = (asset?: ImageTask) => usable(asset) && !!asset?.confirmed;
const time = (seconds: number) => [Math.floor(seconds / 60), Math.floor(seconds % 60)]
  .map(n => String(n).padStart(2, '0')).join(':');
const shotIdsFor = (shots: Shot[], id: string) => shots.filter(s => s.characters.includes(id)).map(s => s.id);

function Dialog({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  return <dialog className="as-dialog" aria-label={title} ref={ref}
    onCancel={e => { e.preventDefault(); close(); }}>
    <div className="as-dialog-header"><h3>{title}</h3>
      <button type="button" className="as-icon" aria-label="关闭" onClick={close}><X size={18}/></button>
    </div>
    {children}
  </dialog>;
}

function Studio({ project, busy, embedded, settings, onChange, api, onGenerate, onGenerateAll, onNext, onVideos, focusPart, reusable=0, segmentCount=0, onDirtyChange }: AssetStudioProps) {
  const { characters, shots } = project.plan;
  const story = !!project.plan.screenplay?.confirmed;
  const terms = banList(story ? project.plan.screenplay?.settings?.banned : '');
  const assetWarnings = (asset: Pick<Role, 'name' | 'appearance'>): string[] =>
    terms.length ? scan(terms, asset.name + '｜' + asset.appearance) : [];
  const categories: Kind[] = story ? ['person','product','scene','vehicle','prop'] : allKinds.filter(key => key !== 'vehicle');
  const [search, setSearch] = useState('');
  const matches = search.trim().toLowerCase();
  const partByShot = new Map<string,Set<number>>();
  for (const {shotIds,index,parentIndex} of project.segments || []) {
    for (const sid of shotIds) {
      if (!partByShot.has(sid)) partByShot.set(sid,new Set());
      partByShot.get(sid)!.add((parentIndex ?? index)+1);
    }
  }
  function segmentsFor(ids:string[]) {
    const sources = shots.filter(s=>ids.includes(s.id)).flatMap(s=>s.productionSourceIds || [s.id.replace(/_\d+$/,'')]);
    return [...new Set(sources.flatMap(id=>[...(partByShot.get(id) || [])]))].sort((a,b)=>a-b);
  }
  const [onlyPending, setOnlyPending] = useState(false);
  const base = '/projects/' + encodeURIComponent(project.id);
  const characterUrl = (id: string) => base + '/characters/' + encodeURIComponent(id);
  const [partOnly,setPartOnly]=useState(!!focusPart?.assetIds.length);
  const [filter, setFilter] = useState<Filter>('all');
  const [editor, setEditor] = useState<{ original: Draft; draft: Draft }>();
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<{ title: string; src: string }>();
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [operation, setOperation] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const operationRef = useRef(false);
  const upload = useRef<HTMLInputElement>(null);
  const target = useRef('');
  const pending = busy || !!operation;
  const inline = story && !!editor?.draft.id;
  const pauseActions = pending || inline;
  const editForm = useRef<HTMLFormElement>(null);
  useEffect(()=>{
    if(!inline)return;
    const form = editForm.current;
    form?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({preventScroll:true});
    form?.scrollIntoView?.({block:'nearest'});
  },[inline]);
  const lockedShots = new Set<string>();
  const used = new Set<string>();
  const activeSources = new Set<string>();
  for (const list of Object.values(project.versions?.video ?? {})) {
    for (const video of list) {
      if (!video.input?.segment || (!working(video) && !uncertain(video))) continue;
      for (const id of video.input.shotIds || []) activeSources.add(id);
      for (const ref of video.input.references || []) {
        used.add(ref.id);
        if (ref.shotId) lockedShots.add(ref.shotId);
      }
    }
  }
  for (const s of shots) {
    if ((s.productionSourceIds || [s.id.replace(/_\d+$/,'')]).some(id=>activeSources.has(id))) lockedShots.add(s.id);
    const history = [...(project.versions?.frame?.[s.id] ?? []), ...(project.versions?.video?.[s.id] ?? []),
      project.assets.frame[s.id], project.assets.video?.[s.id]];
    for (const frame of history) {
      if (!frame || !['queued','running','needs_review','result_error'].includes(frame.status)) continue;
      lockedShots.add(s.id);
      if (frame.input?.frameSource) {
        if (frame.input.frameSource==='asset' && frame.input.assetId) used.add(frame.input.assetId);
        if (frame.input.frameSource==='generated') {
          const donor = frame.input.frameShotId || s.id;
          lockedShots.add(donor);
          for (const role of project.assets.frame[donor]?.input?.roles || []) used.add(role.slot);
        }
        continue;
      }
      if (!frame.input?.allowPartialAssets) for (const id of s.characters) used.add(id);
      for (const role of frame.input?.roles ?? []) used.add(role.slot);
    }
  }
  const safeSources = new Set(shots.filter(s => !story && canReuseSource(project.plan,s)).map(s => s.id));
  const rows = characters.map(role => {
    const active = project.assets.role[role.id];
    const history = project.versions?.role?.[role.id] ?? [];
    const records = active && !history.some(h => h.id === active.id) ? [...history, active] : history;
    const versions = records.filter(item => item.status === 'completed' && item.file);
    const check = records.find(uncertain);
    const generating = records.some(working);
    const locked = used.has(role.id);
    const shotIds = shotIdsFor(shots, role.id);
    const image = usable(active) ? active : [...versions].reverse().find(usable);
    const references = shotIds.filter(id => safeSources.has(id));
    const stillId = (role.referenceShotId && references.includes(role.referenceShotId) && role.referenceShotId)
      || role.referenceShotIds?.find(id => references.includes(id)) || references[0];
    const original = project.hasSource && !role.replacement && stillId
      ? '/demo' + base + '/original/' + encodeURIComponent(stillId) + '?frame=asset' : '';
    const src = image?.file || original;
    const kind = kindOf(role.assetType || role.kind);
    const realProduct = story && kind === 'product';
    const useText = story && !realProduct && !!role.textOnly;
    const ready = !useText && adopted(active);
    const previous = role.faceFrom && characters.find(r => r.id === role.faceFrom);
    const prior = previous || undefined;
    const needsPortrait = !!prior && (prior.textOnly || !adopted(project.assets.role[prior.id]));
    const last = records.at(-1);
    const warnings = assetWarnings(role);
    const needsEdit = !!shotIds.length && !!warnings.length;
    return { role, active, versions, image, check, generating, locked, shotIds, stillId, ready,
      problem: check?.error || (last?.status === 'failed' ? last.error || '生成失败，请检查任务记录' : ''),
      src: missing.has(src) || useText ? '' : src, kind, realProduct, useText, prior, needsPortrait,
      warnings, needsEdit, todo: !ready && !useText && (!story || !!shotIds.length) };
  });
  const readyCount = rows.filter(r => r.ready).length;
  const remaining = rows.filter(r => r.todo || r.needsEdit).length;
  const flagged = rows.filter(r => r.needsEdit).length;
  const blocked = rows.some(r => r.check || r.generating || (r.locked && !r.ready));
  const needsReview = rows.filter(r => r.check).length;
  const missingDescriptions = rows.filter(r => r.todo && !r.role.appearance?.trim()).length;
  const textOnlyCandidates = story
    ? rows.filter(r => r.todo && !r.realProduct && !r.needsEdit && !r.locked && !r.generating && !r.check)
    : [];
  const visible = rows.filter(r => (!story || !onlyPending || r.todo || r.needsEdit) &&
    (!matches || [r.role.name,r.role.appearance,...r.shotIds.map(id=>'S'+id)].join(' ').toLowerCase().includes(matches)) &&
    (!partOnly || !focusPart || focusPart.assetIds.includes(r.role.id) || r.role.replacementPending));
  const selectedRows = visible.filter(r => filter === 'all' || r.kind === filter);
  // runBatchKind visits the screenplay in order, locking each portrait before the next stage.
  const pendingIds: string[] = [];
  for (const row of selectedRows) {
    if (row.todo && !row.needsEdit && (!row.needsPortrait || pendingIds.includes(row.prior!.id))) pendingIds.push(row.role.id);
  }
  const batchBlocked=selectedRows.some(r=>pendingIds.includes(r.role.id) &&
    (r.check || r.generating || r.locked || !r.role.appearance?.trim()));
  const toLink = rows.filter(r=>r.role.replacementPending);
  // Keep the original sequence for batch dependencies. Group only the display.
  selectedRows.sort((a,b) => story ? Number(a.useText) - Number(b.useText) :
    Number(!!b.role.replacementPending) - Number(!!a.role.replacementPending)
    || Number(!!b.active?.input?.uploaded) - Number(!!a.active?.input?.uploaded));
  const sections: {kind?:Kind;items:typeof rows}[] = story ? categories.map(kind => ({
    kind, items:selectedRows.filter(item=>item.kind===kind),
  })).filter(section=>section.items.length) : [{kind:undefined, items:selectedRows}];
  const draft = editor?.draft;
  const draftWarnings = draft ? assetWarnings(draft) : [];
  const blockedDraft = !!draftWarnings.length && !!draft?.shotIds.length;
  const current = rows.find(r => r.role.id === draft?.id);
  const originals = current?.role.replacementPending ? rows.filter(r=>!r.role.replacement && !r.role.replacementPending &&
    r.kind===draft?.kind && r.shotIds.length && !r.check && !r.generating && !r.locked && !r.shotIds.some(id=>lockedShots.has(id))) : [];
  const draftSources = draft?.shotIds.filter(id => safeSources.has(id)) || [];
  const selectedSource = draft?.referenceShotId && draftSources.includes(draft.referenceShotId) ? draft.referenceShotId : '';
  const still = selectedSource || current?.role.referenceShotIds?.find(id => draftSources.includes(id)) || draftSources[0];
  const dirty = !!editor && JSON.stringify(draft) !== JSON.stringify(editor.original);
  const changed = !!editor && !!draft?.id && (['kind', 'name', 'appearance'] as const)
    .some(k => editor.original[k] !== draft[k]);
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  useEffect(() => {
    dirtyCallback.current?.(dirty);
    if (!dirty) return;
    const prevent = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', prevent);
    return () => { window.removeEventListener('beforeunload', prevent); dirtyCallback.current?.(false); };
  }, [dirty]);

  async function run(key: string, action: () => Promise<void>) {
    if (busy || operationRef.current) return;
    operationRef.current = true;
    setOperation(key); setError(''); setNotice('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { operationRef.current = false; setOperation(''); }
  }
  function showResult(next: Project, message:string) {
    const stale = new Set<number>();
    for(const segment of project.segments || []){
      if(!segment.directionReady)continue;
      const fresh = next.segments?.find(s=>s.id===segment.id);
      if(!fresh || fresh.signature!==segment.signature)stale.add((segment.parentIndex??segment.index)+1);
    }
    const affected = [...stale].map(n=>String(n).padStart(2,'0'));
    const summary = affected.length>4 ? affected.slice(0,3).join('、')+' 等 '+affected.length+' 段' : affected.join('、')+' 段';
    onChange(next);
    setNotice(story && stale.size ? message+'。第 '+summary+' 需要更新，已保留旧版视频。' : message);
  }
  function edit(role?: Role, newKind?: Kind) {
    const values: Draft = role ? { id: role.id, name: role.name, appearance: role.appearance || '',
      kind: kindOf(role.assetType || role.kind), shotIds: shotIdsFor(shots, role.id), referenceShotId:role.referenceShotId || '' }
      : { name: '', appearance: '', kind: newKind || (filter === 'all' ? 'person' : filter), shotIds: [] };
    const draft = role && newKind && newKind!==values.kind ? {...values,kind:newKind,appearance:''} : values;
    setEditor({ original: values, draft });
    setQuery(''); setError(''); setNotice('');
  }
  function update(patch: Partial<Draft>) {
    setEditor(prev => {
      if(!prev) return prev;
      const draft = { ...prev.draft, ...patch };
      // Default descriptions start with an asset name. Follow renames while
      // the user has not replaced that prefix with their own description.
      if(story && patch.name!==undefined && prev.original.appearance.startsWith(prev.original.name+'。') && prev.draft.appearance.startsWith(prev.draft.name+'。'))
        draft.appearance=patch.name+prev.draft.appearance.slice(prev.draft.name.length);
      if(story && patch.kind && patch.kind!==prev.draft.kind){
        if(patch.kind===prev.original.kind && !draft.appearance) draft.appearance=prev.original.appearance;
        else if(prev.original.appearance===draft.appearance)draft.appearance='';
      }
      return {...prev,draft};
    });
  }
  function closeEditor() {
    if (pending || (dirty && !window.confirm('资产修改尚未保存，放弃本次修改？'))) return;
    setEditor(undefined); setError('');
  }
  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || blockedDraft || !draft.name.trim() || !draft.appearance.trim() || !dirty || current?.check || current?.generating) return;
    const { id, name, appearance, kind, shotIds } = draft;
    void run('save', async () => {
      const next = await api<Project>(id ? characterUrl(id) : base + '/characters', {
        name: name.trim(), appearance: appearance.trim(), kind: kind === 'vehicle' ? 'prop' : kind, shotIds,
        ...(story ? { assetType: kind } : {}),
        ...(draft.replaceRoleId ? {replaceRoleId:draft.replaceRoleId} : {}),
        ...(selectedSource !== (current?.role.referenceShotId || '') ? {referenceShotId:selectedSource} : {}),
      });
      showResult(next, id ? '已保存「'+name.trim()+'」' : '资产已添加，可上传参考图或生成图片');
      if (filter !== 'all') setFilter(kind);
      if(!id || ![name,appearance,...shotIds.map(s=>'S'+s)].join(' ').toLowerCase().includes(matches))setSearch('');
      if(!id){ setPartOnly(false);setOnlyPending(false); }
      setEditor(undefined);
    });
  }
  function remove(role: Role) {
    if (!window.confirm('删除「' + role.name + '」并解除所有镜头关联？')) return;
    void run('remove', async () => {
      const next=await api<Project>(characterUrl(role.id), undefined, 'DELETE');
      showResult(next,'已删除「' + role.name + '」');
      setEditor(undefined);
    });
  }
  function setTextOnly(role: Role, textOnly: boolean) {
    void run('mode-' + role.id, async () => {
      const next=await api<Project>(base + '/story/assets', { roleId: role.id, textOnly });
      showResult(next,'「' + role.name + '」' + (textOnly ? '仅使用文字设定，原有图片已保留' : '已切换为使用图片'));
    });
  }
  function setAllTextOnly() {
    if (!textOnlyCandidates.length) return;
    const targets = [...textOnlyCandidates];
    void run('mode-batch', async () => {
      let next: Project | undefined;
      for (const item of targets) {
        next = await api<Project>(base + '/story/assets', { roleId: item.role.id, textOnly: true });
      }
      if (next) showResult(next, '已将 ' + targets.length + ' 项待确认资产设为仅用文字，可直接去生成分段视频');
    });
  }
  function uploadImage(file?: File) {
    const row = rows.find(r => r.role.id === target.current);
    if (!file || !row || row.locked || row.generating || row.check) return;
    void run('upload-' + row.role.id, async () => {
      // Native formats go directly to the authenticated, image-validating endpoint.
      // Canvas normalization turns PNG alpha into opaque JPEG and can downscale a master.
      const native = /^image\/(?:png|jpeg|webp)$/i.test(file.type) || (!file.type && /\.(?:png|jpe?g|webp)$/i.test(file.name));
      const reference = story && native ? file :
        (await normalizeImageFile(file, { ...referenceImageOptions(), browserOnly: !embedded, deferDataUrl: true })).file;
      const body = new FormData();
      body.append('file', reference);
      const next=await api<Project>(characterUrl(row.role.id) + '/reference', body);
      showResult(next,'「' + row.role.name + '」' + (story ? '已锁定上传的参考图' : '已采用上传的参考图，可用于关联镜头。'));
    });
  }
  const results = shots.filter(s => ('S' + s.id + ' ' + (s.title || '')).toLowerCase().includes(query.trim().toLowerCase()));
  const allChecked = results.every(s => lockedShots.has(s.id) || draft?.shotIds.includes(s.id));
  const editable = results.some(s => !lockedShots.has(s.id));
  const message = error && <p className="as-error" role="alert">{error}</p>;
  const affectedShots = draft && dirty ? shots.filter(s=>{
    const before=!!current?.shotIds.includes(s.id), after=draft.shotIds.includes(s.id);
    return before!==after || changed && after;
  }).map(s=>s.id) : [];
  const affectedParts=segmentsFor(affectedShots);
  const editorFields = draft && (
      <form ref={editForm} onSubmit={save} className="as-editor" aria-label={draft.id ? '编辑资产' : '新增资产'}
        onKeyDown={e=>{ if(inline && e.key==='Escape'){e.preventDefault(); closeEditor();} }}>
        <fieldset disabled={pending || current?.generating || !!current?.check}>
          <div className="as-attributes">
          <div className="as-fields">
            <label>资产名称<input required disabled={current?.locked} maxLength={40} placeholder="如主角、街角咖啡馆"
              value={draft.name} onChange={e => update({name:e.target.value})}/></label>
            <label>资产类型<select disabled={current?.locked || current?.role.replacementPending} value={draft.kind} onChange={e => update({kind:kindOf(e.target.value)})}>
              {categories.map(k => <option key={k} value={k}>{kinds[k].name}</option>)}
            </select></label>
          </div>
          <label>{story?'外观与材质':'资产设定'}<textarea required disabled={current?.locked} maxLength={4800} rows={4}
            placeholder={kinds[draft.kind].hint} value={draft.appearance} onChange={e => update({appearance:e.target.value})}/></label>
          {!!draftWarnings.length && <p role="status" className="as-warning">
            名称或外观含禁词「{draftWarnings.join('、')}」，{blockedDraft?'请修改后再保存。':'关联镜头前请先修改。'}
          </p>}
          {story && draft.kind==='person' && !draft.id && <small>
            添加同一人物的不同阶段时，可分别命名为「主角（前期）」和「主角（后期）」。生成后期形象时会参考前期锁定图。
          </small>}
          {story && draft.kind==='person' && current?.prior && <small>同脸参考 · {current.prior.name}，改名后仍保留关联。</small>}
          {story && draft.kind==='product' && current?.kind!=='product' &&
            <small>保存后上传商品实拍图或生成产品图，锁定后用于已选镜头。</small>}
          {story && current?.kind==='person' && draft.kind!=='person' &&
            (current.prior || rows.some(r=>r.prior?.id===draft.id)) &&
            <p className="as-warning">更换类型后，此形象将退出同脸参考。</p>}
          {changed && current?.versions.length ? story && current.kind===draft.kind && current.active?.input?.uploaded
            ? <small>将保留已锁定的上传图，可在保存后换图。</small>
            : <p className="as-warning">更改设定后需要重新制作图片，旧图保留在版本记录中。</p> : null}
          {story && dirty && <div className="as-impact" role="status">
            {affectedShots.length ? <>{affectedShots.length} 个关联镜头将更新
              {!!affectedParts.length && <span>第 {affectedParts.map(n=>String(n).padStart(2,'0')).join('、')} 段</span>}</>
              : '尚未关联镜头'}
          </div>}
          {!!originals.length && <label>替换哪一个原{current && kinds[current.kind].name}
            <select aria-label="选择原片中的替换对象" value={draft.replaceRoleId||''} onChange={e=>{
              const original=originals.find(r=>r.role.id===e.target.value);
              update({replaceRoleId:original?.role.id,shotIds:original?.shotIds??editor!.original.shotIds});
            }}>
              <option value="">手动关联镜头</option>
              {originals.map(r=><option key={r.role.id} value={r.role.id}>{r.role.name} · {r.shotIds.length} 镜 · {r.role.appearance.slice(0,42)}</option>)}
            </select>
            <small>{draft.replaceRoleId?'保存后，这些镜头将改用新资产，原资产仍保留在项目中。':'选择一个对象可自动替换它出现的全部镜头。'}</small>
          </label>}
          {project.hasSource && still && !current?.role.replacement && !current?.locked && !current?.active?.input?.uploaded &&
            <div className="as-reference">
              <img alt={'参考镜头 S'+still} src={'/demo'+base+'/original/'+encodeURIComponent(still)+'?frame=asset'}/>
              <label>原片参考镜头
                <select value={selectedSource} onChange={e=>update({referenceShotId:e.target.value})}>
                  <option value="">自动选取 · S{still}</option>
                  {shots.filter(s=>draftSources.includes(s.id)).map(s=>
                    <option key={s.id} value={s.id}>S{s.id} · {s.title}</option>)}
                </select>
                <small>下次生成资产图时使用。可从下方已关联的镜头中选取。</small>
              </label>
            </div>}
          </div>
          <div className="as-bindings">
          <div className="as-selection"><strong>关联镜头 · 已选 {draft.shotIds.length} / {shots.length}</strong>
            <button type="button" disabled={!editable || !!draft.replaceRoleId} onClick={() => {
              const changeable = new Set(results.filter(s => !lockedShots.has(s.id)).map(s => s.id));
              update({ shotIds: shots.filter(s => changeable.has(s.id) ? !allChecked : draft.shotIds.includes(s.id)).map(s => s.id) });
            }}>{allChecked ? '取消全选' : query ? '全选匹配镜头' : '全选'}</button>
          </div>
          {!!lockedShots.size && <small>任务处理中或待核实的镜头暂时不能调整。{current?.locked && '当前资产的设定和图片已锁定。'}</small>}
          {shots.length > 8 && <input type="search" aria-label="筛选镜头" value={query} placeholder="输入镜号或镜头标题"
            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} onChange={e => setQuery(e.target.value)}/>}
          <div className="as-options">
            {results.map(s => <label key={s.id}>
              <input type="checkbox" disabled={!!draft.replaceRoleId || lockedShots.has(s.id)} checked={draft.shotIds.includes(s.id)}
                onChange={e => update({shotIds:shots.filter(t => t.id===s.id ? e.target.checked : draft.shotIds.includes(t.id)).map(t => t.id)})}/>
              {project.hasSource && <span className="as-still"><Clapperboard size={15}/>
                <img src={'/demo'+base+'/original/'+encodeURIComponent(s.id)} alt="" loading="lazy"
                  onError={event=>{event.currentTarget.hidden=true;}}/></span>}
              <b>S{s.id}</b><span>{s.title}</span>{lockedShots.has(s.id) && <LockKeyhole size={13}/>}
              <small>{time(s.start)}–{time(s.end)}</small>
            </label>)}
            {!results.length && <p>没有匹配的镜头</p>}
          </div>
          </div>
          {message}
        </fieldset>
        <div className="as-tools">
          {current && !current.role.storyKey && <button type="button" className="as-btn as-remove" disabled={pending || current.locked || current.generating || !!current.check || current.shotIds.some(id=>lockedShots.has(id))}
            onClick={() => remove(current.role)}><Trash2/>删除资产</button>}
          <button type="button" className="as-btn" onClick={closeEditor} disabled={pending}>取消</button>
          <button type="submit" className="as-btn as-primary"
            disabled={pending || blockedDraft || !dirty || !draft.name.trim() || !draft.appearance.trim() || current?.generating || !!current?.check}>
            {operation === 'save' && <Loader2 className="spin"/>}{draft.id ? '保存修改' : '确认添加'}</button>
        </div>
      </form>
  );
  return <section className={story ? 'asset-studio as-story' : 'asset-studio'} aria-label="资产制作">
    {story ? null : toLink.length>0 ? <div className="reuse-callout">
      <div><strong>{toLink.length} 项替换待确认</strong><p>{toLink[0].role.replacementReason || '请选择原片中的对应对象，自动关联它出现的全部镜头。'}</p></div>
      <button type="button" className="as-btn as-primary" disabled={pending||toLink[0].generating||!!toLink[0].check}
        onClick={()=>edit(toLink[0].role)}>确认替换对象<ArrowRight/></button>
    </div> : onVideos && <div className="reuse-callout">
      <div><strong>{segmentCount ? segmentCount+' 段剧情已关联资产' : reusable ? reusable + ' 镜可直接制作视频' : '已有画面可跨镜复用'}</strong>
        <p>{segmentCount ? '每段使用整段导演稿和多张参考图。优先采用已确认的资产图。未配图的替换对象沿用新设定。' : '同一资产只需准备一次。优先用本镜首帧或商品图，其余镜头可沿用原片。仅在需要改画面时补图。'}</p></div>
      <button type="button" className="as-btn as-primary" disabled={pending} onClick={onVideos}>{segmentCount ? '制作分段视频' : '直接制作视频'}<ArrowRight/></button>
    </div>}
    <div className="as-head">
      <div className="as-name"><h2>资产制作</h2><span>{story ? '已锁定 ' + readyCount + ' 图 · 仅文字 ' + rows.filter(r => r.useText).length + ' 项'
        : onVideos ? readyCount+' 项已有图片' : readyCount+' / '+rows.length+' 已就绪'}</span></div>
      <div className="as-tools">
        <button type="button" className="as-btn" disabled={pauseActions || rows.length >= maxAssets}
          title={rows.length >= maxAssets ? '每个项目最多 ' + maxAssets + ' 个资产' : undefined}
          onClick={() => edit()}><Plus/>新增资产</button>
        {!story && onVideos && <button type="button" className="as-btn" disabled={pending} onClick={onNext}>按需补首帧</button>}
        <button type="button" className={onVideos ? "as-btn" : "as-btn as-primary"} disabled={pauseActions || batchBlocked || !pendingIds.length}
          title="只生成当前筛选范围内尚未就绪的资产，保留已采用的图片"
          onClick={() => void run('batch', ()=>onGenerateAll(pendingIds))}>
          {operation === 'batch' ? <Loader2 className="spin"/> : <Sparkles/>}
          {operation === 'batch' ? '批量生成中' : pendingIds.length ? '批量生成 · ' + pendingIds.length : '批量生成'}
        </button>
        {story && <button type="button" className="as-btn as-primary" disabled={pauseActions}
          title={remaining ? '可以先编辑导演稿，提交视频前再确认本段资产' : undefined} onClick={onVideos || onNext}>
          分段导演稿与视频<ArrowRight/></button>}
      </div>
    </div>
    {story && <div className="as-review">
      <p>{remaining ? <>还有 <b>{remaining}</b> 项待确认{flagged
        ? <span className="as-flagged">（其中 {flagged} 项含禁词，请编辑对应卡片的名称或外观）</span>
        : '（生成视频前需上传图、生成图或勾选「仅用文字」）'}。{rows.some(r=>r.realProduct&&r.todo)&&'商品需要锁定图片。'}可先编辑分段导演稿。</>
        : '可以直接替换形象、商品或场景，仅更新关联分段。'}</p>
      {!!textOnlyCandidates.length && <button type="button" disabled={pauseActions} onClick={setAllTextOnly}>
        全部设为仅文字 ({textOnlyCandidates.length})
      </button>}
      {(!!remaining || onlyPending) && <button type="button" disabled={inline} aria-pressed={onlyPending} onClick={() => {
        setSearch(''); setPartOnly(false); setFilter('all'); setOnlyPending(!onlyPending);
      }}>{onlyPending ? '查看全部资产' : '只看待确认'}</button>}
    </div>}
    {settings && <details className="as-settings">
      <summary><SlidersHorizontal size={16}/>画风、画幅和生成模型<ChevronDown size={15}/></summary>
      <fieldset disabled={pauseActions}>{settings}</fieldset>
    </details>}
    <div className="as-toolbar">
    <div className="as-filters" role="group" aria-label="资产分类">
      {focusPart && <button type="button" disabled={inline} aria-pressed={partOnly} onClick={()=>{setPartOnly(!partOnly);setFilter('all');}}>
        第 {focusPart.index+1} 段{partOnly?' · 查看全片':' · 仅看本段'}</button>}
      {(['all', ...categories] as Filter[]).map(key => {
        const Icon = key === 'all' ? Layers : kinds[key].icon;
        const name = key === 'all' ? '全部' : story && key === 'scene' ? '场景空镜' : story && key === 'product' ? '商品 / 产品' : kinds[key].name;
        const count = key === 'all' ? visible.length : visible.filter(r => r.kind === key).length;
        return <button type="button" disabled={inline} aria-pressed={key === filter} key={key} onClick={() => setFilter(key)}>
          <Icon size={16}/>{name}<span>{count}</span></button>;
      })}
    </div>
    {story && <label className="as-search"><Search size={15}/><input type="search" aria-label="搜索资产" disabled={inline}
      placeholder="名称、外观或镜号" value={search} onChange={e=>setSearch(e.target.value)}/></label>}
    </div>
    {!editor && message}
    {!!needsReview && <p className="as-warning" role="status">有 {needsReview} 项资产任务待核实。请先核对原任务，避免重复生成。</p>}
    {!!missingDescriptions && <p className="as-warning">还有 {missingDescriptions} 项资产缺少设定，补充后即可批量生成。</p>}
    {notice && <p className="as-notice" role="status">{notice}</p>}
    <input type="file" hidden aria-label="选择资产参考图" ref={upload} accept={MOBILE_IMAGE_ACCEPT}
      onChange={e => { const file = e.target.files?.[0]; e.target.value=''; uploadImage(file); }}/>
    {selectedRows.length ? sections.map(section=>{
      const category = section.kind;
      const GroupIcon = category && kinds[category].icon;
      return <div className="as-group" key={category || 'all'}>
        {category && <div className="as-group-header">
          <GroupIcon size={16}/><h3>{category==='scene'?'场景空镜':category==='product'?'商品 / 产品':kinds[category].name}</h3>
          <span>{section.items.length}</span>
          <button type="button" disabled={pauseActions||rows.length>=maxAssets} onClick={()=>edit(undefined,category)}>
            <Plus size={14}/>添加{kinds[category].name}
          </button>
        </div>}
        <div className="as-grid">
      {section.items.map(({ role, ready, active, check, generating, locked, shotIds, stillId, versions, image, kind, src,
        problem, useText, prior, needsPortrait, realProduct, warnings }) => {
        const Icon = kinds[kind].icon;
        const waiting = generating || operation === 'generate-' + role.id;
        const uploading = operation === 'upload-' + role.id;
        const immutable = locked || pauseActions || generating || !!check;
        const status = check ? '待核实' : role.replacementPending?'待关联':waiting ? '生成中' : uploading ? '上传中' : warnings.length ? '含禁词' : ready ? (story ? '已锁定' : '已就绪') :
          useText ? '仅文字' : image ? '待采用' : active?.outdated ? '需更新' : !story && onVideos ? '仅设定' : '待制作';
        const sourceLabel = image ? image.input?.uploaded ? '上传图' : story && !embedded ? '本地示例' : '生成图' : '原片 · S' + stillId;
        const face = prior && !needsPortrait ? project.assets.role[prior.id]?.file : undefined;
        if(inline && draft?.id===role.id)return <article className="as-card as-editing" aria-label={role.name} key={role.id}>
          <div className="as-edit-heading"><Pencil size={15}/><h3>编辑「{role.name}」</h3></div>
          {editorFields}
        </article>;
        return <article className="as-card" aria-label={role.name} key={role.id} data-text={useText}>
          <div className="as-image" data-kind={kind}>
            {src ? <button type="button" aria-label={'预览' + role.name + ' · ' + sourceLabel}
              onClick={() => setPreview({ title: role.name + ' · ' + sourceLabel, src })}>
              <img className="as-matte" alt="" loading="lazy" src={src}/>
              <img alt={role.name} src={src} loading="lazy" onError={() => setMissing(old => new Set(old).add(src))}/>
              <span><Maximize2 size={14}/>{sourceLabel}</span>
            </button> : <div className="as-placeholder">
              {waiting || uploading ? <Loader2 className="spin"/> : <Icon/>}
              <span>{useText ? '沿用文字设定' : realProduct ? '上传实拍图或生成产品图' : needsPortrait ? '等待上一阶段锁定' :
                src === '' && (image || (!story && !role.replacement&&project.hasSource && shotIds.length)) ? '预览图暂不可用' :
                story && kind === 'scene' ? '无人场景空镜' : '等待上传或生成图片'}</span>
            </div>}
            <span className="as-badge" data-ready={ready && !warnings.length && !check && !waiting && !uploading && !role.replacementPending}>
              {locked || (story && ready) ? <LockKeyhole size={12}/> : ready && !role.replacementPending && <Check size={13}/>}{status}</span>
          </div>
          <div className="as-body">
            <div className="as-title">
              {!story ? <span>{kinds[kind].name}</span> : role.stage && !role.name.includes(role.stage) && <span>{role.stage}</span>}
              <h3 title={role.name}>{role.name}</h3>
              <button type="button" className={story?'as-edit':'as-icon'} aria-label={'编辑' + role.name} title="编辑资产"
                disabled={pauseActions || generating || !!check} onClick={() => edit(role)}><Pencil size={14}/>{story && '编辑替换'}</button>
            </div>
            {!!warnings.length && <p className="as-warning">请修改名称或外观中的禁词「{warnings.join('、')}」</p>}
            {role.replacementPending&&<p className="as-warning" role="status">{role.replacementReason||'请确认这项替换对应的镜头。'}</p>}
            {prior && !useText && <div className="as-face" data-waiting={needsPortrait}>
              {face && <button type="button" aria-label={'查看同脸参考 · ' + prior.name}
                onClick={() => setPreview({title:prior.name + ' · 同脸参考',src:face})}>
                <img alt="" loading="lazy" src={face}/>
              </button>}
              {needsPortrait ? '生成前先锁定' : '同脸参考'} · {prior.name}
            </div>}
            <p className="as-copy" title={role.appearance}>{role.appearance || '请补充资产设定'}</p>
            <div className="as-links">
            <button type="button" className="as-shots" disabled={pauseActions || generating || !!check}
              aria-label={'关联镜头 · ' + role.name} onClick={() => edit(role)}><Clapperboard size={14}/>
              {shotIds.length ? <><b>{shotIds.length} 镜</b> {shotIds.slice(0,3).map(s => 'S'+s).join('、')}{shotIds.length>3 && '…'}</> : '关联镜头'}
            </button>
            {story && kind==='prop' && <button type="button" className="as-convert" disabled={immutable}
              onClick={()=>edit(role,'product')} aria-label={'转为商品 · '+role.name}><Package size={13}/>转为商品</button>}
            </div>
            {!useText && versions.length > 0 && (!ready || versions.length > 1) &&
              <div className="as-versions" role="group" aria-label={role.name + '的图片版本'}>
                {versions.map((version,n) => <button key={version.id} type="button"
                  disabled={immutable || !usable(version) || version.confirmed}
                  aria-label={'采用' + role.name + ' V' + (n+1)} aria-pressed={!!version.confirmed}
                  title={version.outdated ? '设定已更新，旧图不可采用' : version.confirmed ? '当前采用' : '采用此版本'}
                  onClick={() => void run('confirm', async () => {
                    const next=await api<Project>(base + '/role/' + encodeURIComponent(role.id) + '/confirm', { taskId: version.id });
                    showResult(next,role.name + (story ? ' 已锁定 V' : ' 已采用 V') + (n+1));
                  })}><img src={version.file!} alt="" loading="lazy"/><span>V{n+1}</span></button>)}
              </div>}
            {problem && <small className="as-error">{problem}</small>}
            {story && !realProduct && <label className="as-mode">
              <input type="checkbox" checked={useText} disabled={immutable}
                aria-label={'仅用文字 · ' + role.name} onChange={e => setTextOnly(role, e.target.checked)}/>
              仅用文字，不生成图片
            </label>}
            {locked ? <div className="as-locked"><LockKeyhole size={14}/>任务处理中或待核实，暂时无法修改</div> :
              <div className="as-tools">
                <button type="button" className="as-btn" disabled={immutable}
                  aria-label={'上传参考图 · ' + role.name} onClick={() => {target.current = role.id;upload.current?.click();}}>
                  {uploading ? <Loader2 className="spin"/> : <Upload/>}{realProduct ? ready ? '更换商品图' : '上传实拍图' : story && ready ? '更换参考图' : '上传参考图'}</button>
                {!useText && <button type="button" className="as-btn as-tint" disabled={immutable || !!warnings.length || needsPortrait || !role.appearance?.trim()}
                  title={warnings.length ? '请先修改名称或外观中的禁词' : needsPortrait ? '请先锁定上一阶段人物图' : undefined}
                  aria-label={(ready ? '重新生成' : '生成图片') + ' · ' + role.name}
                  onClick={() => void run('generate-'+role.id, () => onGenerate(role.id, role.appearance))}>
                  {waiting ? <Loader2 className="spin"/> : <Sparkles/>}{ready ? '重新生成' : prior ? '同脸生成' : '生成图片'}</button>}
              </div>}
          </div>
        </article>;
      })}
        </div>
      </div>;
    }) : story && matches ? <div className="as-empty">
      <Search size={24}/><h3>没有匹配的资产</h3>
      <button type="button" className="as-btn" onClick={()=>setSearch('')}>清除搜索</button>
    </div> : story && onlyPending ? <div className="as-empty">
      <Check size={30}/><h3>当前分类已确认</h3>
      <button type="button" className="as-btn" onClick={() => {setOnlyPending(false);setFilter('all');}}>查看全部资产</button>
    </div> : <div className="as-empty">
      <Layers size={35}/>
      <h3>{filter === 'all' ? '还没有资产' : '还没有' + kinds[filter].name + '资产'}</h3>
      <p>添加资产并关联镜头，让同一人物、场景或物品在各镜头中保持一致。</p>
      <button type="button" className="as-btn" disabled={pauseActions || rows.length >= maxAssets} onClick={() => edit()}>
        <Plus/>{filter === 'all' ? '添加第一项资产' : '添加' + kinds[filter].name}</button>
    </div>}
    {!story && <div className="as-footer">
      <p>{segmentCount ? '替换已采用的图片或修改设定后，只需重新制作受影响的剧情段。' : onVideos ? '未配图的资产会沿用文字设定。视频参考画面可以逐镜指定。' : remaining ? '还有 ' + remaining + ' 个资产待制作，可上传参考图或生成图片。' :
        rows.length ? '资产已就绪，关联镜头将使用已采用的图片。' : '无需固定资产时，可直接制作分镜首帧。'}</p>
      <button type="button" className="as-btn as-primary" disabled={pending || !!toLink.length || (!onVideos && (blocked || !!remaining))} onClick={onVideos || onNext}>
        {segmentCount ? '前往分段视频' : onVideos ? "前往分镜视频" : "下一步 · 分镜首帧"}<ArrowRight/></button>
    </div>}
    {preview && <Dialog title={preview.title} close={() => setPreview(undefined)}>
      <img className="as-lightbox" src={preview.src} alt={preview.title}/>
    </Dialog>}
    {!inline && draft && <Dialog title={draft.id ? '编辑资产' : '新增资产'} close={closeEditor}>
      {editorFields}
    </Dialog>}
  </section>;
}

// Switching projects discards the previous project’s editor state and preview URLs.
export function AssetStudio(props: AssetStudioProps) {
  return <React.Fragment key={props.project.id}><Studio {...props}/></React.Fragment>;
}
