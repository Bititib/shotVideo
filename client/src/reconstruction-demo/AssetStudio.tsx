import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Box, Check, ChevronDown, Clapperboard, Image as ImageIcon, Layers,
  Loader2, LockKeyhole, Maximize2, Package, Pencil, Plus, SlidersHorizontal,
  Sparkles, Trash2, Upload, UserRound, X,
} from 'lucide-react';
import { MOBILE_IMAGE_ACCEPT, normalizeImageFile, referenceImageOptions } from '../utils/imageNormalization';
import './asset-studio.css';

const kinds = {
  person: { name: '人物', icon: UserRound, hint: '年龄、发型、服装、体态和辨识特征' },
  scene: { name: '场景', icon: ImageIcon, hint: '地点、布局、光源方向、色调与环境细节' },
  product: { name: '商品', icon: Package, hint: '包装、尺寸、颜色、材质和品牌标识' },
  prop: { name: '道具', icon: Box, hint: '外形、材质、使用方式和镜头中的位置' },
} as const;
type Kind = keyof typeof kinds;
type Filter = Kind | 'all';
const allKinds = Object.keys(kinds) as Kind[];
const maxAssets = 120;
const kindOf = (value?: string): Kind => allKinds.find(k => k === value) ?? 'person';
type Role = { id: string; name: string; appearance: string; kind?: string; referenceShotIds?: string[]; referenceShotId?: string; replacement?:boolean; replacementPending?:boolean; replacementReason?:string };
type Shot = { id: string; title?: string; characters: string[]; start: number; end: number };
type ImageTask = {
  id: string; status: string; confirmed?: boolean; outdated?: boolean; file?: string | null; error?: string;
  input?: { model?: string; uploaded?: boolean; allowPartialAssets?: boolean; frameSource?: string; frameShotId?: string; assetId?: string; roles?: { slot: string }[] };
};
type Project = {
  id: string; plan: { characters: Role[]; shots: Shot[] }; hasSource?: boolean;
  assets: { role: Record<string, ImageTask>; frame: Record<string, ImageTask>; video?: Record<string, ImageTask> };
  versions?: { role?: Record<string, ImageTask[]>; frame?: Record<string, ImageTask[]>; video?: Record<string,ImageTask[]> };
};
export type AssetStudioProps = {
  project: Project; busy: boolean; embedded: boolean; settings: React.ReactNode;
  onGenerate: (id: string, prompt: string) => Promise<void>; onGenerateAll: () => Promise<void>;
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

function Studio({ project, busy, embedded, settings, onChange, api, onGenerate, onGenerateAll, onNext, onVideos, reusable=0, segmentCount=0, onDirtyChange }: AssetStudioProps) {
  const { characters, shots } = project.plan;
  const base = '/projects/' + encodeURIComponent(project.id);
  const characterUrl = (id: string) => base + '/characters/' + encodeURIComponent(id);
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
  const lockedShots = new Set<string>();
  const used = new Set<string>();
  for (const s of shots) {
    const history = [...(project.versions?.frame?.[s.id] ?? []), ...(project.versions?.video?.[s.id] ?? []),
      project.assets.frame[s.id], project.assets.video?.[s.id]];
    for (const frame of history) {
      if (!frame || frame.status === 'failed') continue;
      lockedShots.add(s.id);
      if (frame.input?.frameSource) {
        if (frame.input.frameSource==='asset' && frame.input.assetId) used.add(frame.input.assetId);
        continue;
      }
      if (!frame.input?.allowPartialAssets) for (const id of s.characters) used.add(id);
      for (const role of frame.input?.roles ?? []) used.add(role.slot);
    }
  }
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
    const stillId = (role.referenceShotId && shotIds.includes(role.referenceShotId) && role.referenceShotId)
      || role.referenceShotIds?.find(id => shotIds.includes(id)) || shotIds[0];
    const original = project.hasSource && !role.replacement && stillId
      ? '/demo' + base + '/original/' + encodeURIComponent(stillId) + '?frame=asset' : '';
    const src = image?.file || original;
    const ready = adopted(active);
    const last = records.at(-1);
    return { role, active, versions, image, check, generating, locked, shotIds, stillId, ready,
      problem: check?.error || (last?.status === 'failed' ? last.error || '生成失败，请检查任务记录' : ''),
      src: missing.has(src) ? '' : src, kind: kindOf(role.kind) };
  });
  const readyCount = rows.filter(r => r.ready).length;
  const remaining = rows.length - readyCount;
  const blocked = rows.some(r => r.check || r.generating);
  const needsReview = rows.filter(r => r.check).length;
  const missingDescriptions = rows.filter(r => !r.ready && !r.role.appearance?.trim()).length;
  const selectedRows = rows.filter(r => filter === 'all' || r.kind === filter);
  const toLink = rows.filter(r=>r.role.replacementPending);
  selectedRows.sort((a,b) => Number(!!b.role.replacementPending) - Number(!!a.role.replacementPending)
    || Number(!!b.active?.input?.uploaded) - Number(!!a.active?.input?.uploaded));
  const draft = editor?.draft;
  const current = rows.find(r => r.role.id === draft?.id);
  const originals = current?.role.replacementPending ? rows.filter(r=>!r.role.replacement && !r.role.replacementPending &&
    r.kind===draft?.kind && r.shotIds.length && !r.check && !r.generating && !r.locked && !r.shotIds.some(id=>lockedShots.has(id))) : [];
  const selectedSource = draft?.referenceShotId && draft.shotIds.includes(draft.referenceShotId) ? draft.referenceShotId : '';
  const still = selectedSource || current?.role.referenceShotIds?.find(id => draft?.shotIds.includes(id)) || draft?.shotIds[0];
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
  function edit(role?: Role) {
    const values: Draft = role ? { id: role.id, name: role.name, appearance: role.appearance || '',
      kind: kindOf(role.kind), shotIds: shotIdsFor(shots, role.id), referenceShotId:role.referenceShotId || '' }
      : { name: '', appearance: '', kind: filter === 'all' ? 'person' : filter, shotIds: [] };
    setEditor({ original: values, draft: values });
    setQuery(''); setError(''); setNotice('');
  }
  function update(patch: Partial<Draft>) {
    setEditor(prev => prev && { ...prev, draft: { ...prev.draft, ...patch } });
  }
  function closeEditor() {
    if (pending || (dirty && !window.confirm('资产修改尚未保存，放弃本次修改？'))) return;
    setEditor(undefined); setError('');
  }
  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || !draft.name.trim() || !draft.appearance.trim() || !dirty || current?.check || current?.generating) return;
    const { id, name, appearance, kind, shotIds } = draft;
    void run('save', async () => {
      const next = await api<Project>(id ? characterUrl(id) : base + '/characters', {
        name: name.trim(), appearance: appearance.trim(), kind, shotIds,
        ...(draft.replaceRoleId ? {replaceRoleId:draft.replaceRoleId} : {}),
        ...(selectedSource !== (current?.role.referenceShotId || '') ? {referenceShotId:selectedSource} : {}),
      });
      onChange(next);
      if (filter !== 'all') setFilter(kind);
      setEditor(undefined);
      setNotice(id ? '资产已保存' : '资产已添加，可上传参考图或生成图片。');
    });
  }
  function remove(role: Role) {
    if (!window.confirm('删除「' + role.name + '」并解除所有镜头关联？')) return;
    void run('remove', async () => {
      onChange(await api<Project>(characterUrl(role.id), undefined, 'DELETE'));
      setEditor(undefined); setNotice('已删除「' + role.name + '」');
    });
  }
  function uploadImage(file?: File) {
    const row = rows.find(r => r.role.id === target.current);
    if (!file || !row || row.locked || row.generating || row.check) return;
    void run('upload-' + row.role.id, async () => {
      const normalized = await normalizeImageFile(file, { ...referenceImageOptions(), browserOnly: !embedded, deferDataUrl: true });
      const body = new FormData();
      body.append('file', normalized.file);
      onChange(await api<Project>(characterUrl(row.role.id) + '/reference', body));
      setNotice('「' + row.role.name + '」已采用上传的参考图，可用于关联镜头。');
    });
  }
  const results = shots.filter(s => ('S' + s.id + ' ' + (s.title || '')).toLowerCase().includes(query.trim().toLowerCase()));
  const allChecked = results.every(s => lockedShots.has(s.id) || draft?.shotIds.includes(s.id));
  const editable = results.some(s => !lockedShots.has(s.id));
  const message = error && <p className="as-error" role="alert">{error}</p>;
  return <section className="asset-studio" aria-label="资产制作">
    {toLink.length>0 ? <div className="reuse-callout">
      <div><strong>{toLink.length} 项替换待确认</strong><p>{toLink[0].role.replacementReason || '请选择原片中的对应对象，自动关联它出现的全部镜头。'}</p></div>
      <button type="button" className="as-btn as-primary" disabled={pending||toLink[0].generating||!!toLink[0].check}
        onClick={()=>edit(toLink[0].role)}>确认替换对象<ArrowRight/></button>
    </div> : onVideos && <div className="reuse-callout">
      <div><strong>{segmentCount ? segmentCount+' 段剧情已关联资产' : reusable ? reusable + ' 镜可直接制作视频' : '已有画面可跨镜复用'}</strong>
        <p>{segmentCount ? '每段使用整段导演稿和多张参考图。优先采用已确认的资产图。未配图的替换对象沿用新设定。' : '同一资产只需准备一次。优先用本镜首帧或商品图，其余镜头可沿用原片。仅在需要改画面时补图。'}</p></div>
      <button type="button" className="as-btn as-primary" disabled={pending} onClick={onVideos}>{segmentCount ? '制作分段视频' : '直接制作视频'}<ArrowRight/></button>
    </div>}
    <div className="as-head">
      <div className="as-name"><h2>资产制作</h2><span>{onVideos ? readyCount+' 项已有图片' : readyCount+' / '+rows.length+' 已就绪'}</span></div>
      <div className="as-tools">
        <button type="button" className="as-btn" disabled={pending || rows.length >= maxAssets}
          title={rows.length >= maxAssets ? '每个项目最多 ' + maxAssets + ' 个资产' : undefined}
          onClick={() => edit()}><Plus/>新增资产</button>
        {onVideos && <button type="button" className="as-btn" disabled={pending} onClick={onNext}>按需补首帧</button>}
        <button type="button" className={onVideos ? "as-btn" : "as-btn as-primary"} disabled={pending || blocked || !remaining || !!missingDescriptions}
          title="生成全项目尚未就绪的资产，已采用的图片会保留"
          onClick={() => void run('batch', onGenerateAll)}>
          {operation === 'batch' ? <Loader2 className="spin"/> : <Sparkles/>}
          {operation === 'batch' ? '批量生成中' : remaining ? '批量生成 · ' + remaining : '批量生成'}
        </button>
      </div>
    </div>
    {settings && <details className="as-settings">
      <summary><SlidersHorizontal size={16}/>画风、画幅和生成模型<ChevronDown size={15}/></summary>
      <fieldset disabled={pending}>{settings}</fieldset>
    </details>}
    <div className="as-filters" role="group" aria-label="资产分类">
      {(['all', ...allKinds] as Filter[]).map(key => {
        const Icon = key === 'all' ? Layers : kinds[key].icon;
        const name = key === 'all' ? '全部' : kinds[key].name;
        const count = key === 'all' ? rows.length : rows.filter(r => r.kind === key).length;
        return <button type="button" aria-pressed={key === filter} key={key} onClick={() => setFilter(key)}>
          <Icon size={16}/>{name}<span>{count}</span></button>;
      })}
    </div>
    {!editor && message}
    {!!needsReview && <p className="as-warning" role="status">有 {needsReview} 项资产任务待核实。请先核对原任务，避免重复生成。</p>}
    {!!missingDescriptions && <p className="as-warning">还有 {missingDescriptions} 项资产缺少设定，补充后即可批量生成。</p>}
    {notice && <p className="as-notice" role="status">{notice}</p>}
    <input type="file" hidden aria-label="选择资产参考图" ref={upload} accept={MOBILE_IMAGE_ACCEPT}
      onChange={e => { const file = e.target.files?.[0]; e.target.value=''; uploadImage(file); }}/>
    {selectedRows.length ? <div className="as-grid">
      {selectedRows.map(({ role, ready, active, check, generating, locked, shotIds, stillId, versions, image, kind, src, problem }) => {
        const Icon = kinds[kind].icon;
        const waiting = generating || operation === 'generate-' + role.id;
        const uploading = operation === 'upload-' + role.id;
        const immutable = locked || pending || generating || !!check;
        const status = check ? '待核实' : role.replacementPending?'待关联':waiting ? '生成中' : uploading ? '上传中' : ready ? '已就绪' :
          image ? '待采用' : active?.outdated ? '设定已更新' : onVideos ? '仅设定' : '待制作';
        const sourceLabel = image ? image.input?.uploaded ? '上传图' : '生成图' : '原片 · S' + stillId;
        return <article className="as-card" aria-label={role.name} key={role.id}>
          <div className="as-image" data-kind={kind}>
            {src ? <button type="button" aria-label={'预览' + role.name + ' · ' + sourceLabel}
              onClick={() => setPreview({ title: role.name + ' · ' + sourceLabel, src })}>
              <img className="as-matte" alt="" loading="lazy" src={src}/>
              <img alt={role.name} src={src} loading="lazy" onError={() => setMissing(old => new Set(old).add(src))}/>
              <span><Maximize2 size={14}/>{sourceLabel}</span>
            </button> : <div className="as-placeholder">
              {waiting || uploading ? <Loader2 className="spin"/> : <Icon/>}
              <span>{src === '' && (image || (!role.replacement&&project.hasSource && shotIds.length)) ? '预览图暂不可用' : '等待上传或生成图片'}</span>
            </div>}
            <span className="as-badge" data-ready={ready && !check && !waiting && !uploading && !role.replacementPending}>
              {locked ? <LockKeyhole size={12}/> : ready && !role.replacementPending && <Check size={13}/>}{status}</span>
          </div>
          <div className="as-body">
            <div className="as-title"><span>{kinds[kind].name}</span><h3 title={role.name}>{role.name}</h3>
              <button type="button" className="as-icon" aria-label={'编辑' + role.name} title="编辑资产"
                disabled={pending || generating || !!check} onClick={() => edit(role)}><Pencil size={15}/></button>
            </div>
            {role.replacementPending&&<p className="as-warning" role="status">{role.replacementReason||'请确认这项替换对应的镜头。'}</p>}
            <p className="as-copy" title={role.appearance}>{role.appearance || '请补充资产设定'}</p>
            <button type="button" className="as-shots" disabled={pending || generating || !!check}
              aria-label={'关联镜头 · ' + role.name} onClick={() => edit(role)}><Clapperboard size={14}/>
              {shotIds.length ? <><b>{shotIds.length} 镜</b> {shotIds.slice(0,3).map(s => 'S'+s).join('、')}{shotIds.length>3 && '…'}</> : '关联镜头'}
            </button>
            {versions.length > 0 && (!ready || versions.length > 1) &&
              <div className="as-versions" role="group" aria-label={role.name + '的图片版本'}>
                {versions.map((version,n) => <button key={version.id} type="button"
                  disabled={immutable || !usable(version) || version.confirmed}
                  aria-label={'采用' + role.name + ' V' + (n+1)} aria-pressed={!!version.confirmed}
                  title={version.outdated ? '设定已更新，旧图不可采用' : version.confirmed ? '当前采用' : '采用此版本'}
                  onClick={() => void run('confirm', async () => {
                    onChange(await api<Project>(base + '/role/' + encodeURIComponent(role.id) + '/confirm', { taskId: version.id }));
                    setNotice(role.name + ' 已采用 V' + (n+1));
                  })}><img src={version.file!} alt="" loading="lazy"/><span>V{n+1}</span></button>)}
              </div>}
            {problem && <small className="as-error">{problem}</small>}
            {locked ? <div className="as-locked"><LockKeyhole size={14}/>已用于首帧，图片已锁定</div> :
              <div className="as-tools">
                <button type="button" className="as-btn" disabled={immutable}
                  aria-label={'上传参考图 · ' + role.name} onClick={() => {target.current = role.id;upload.current?.click();}}>
                  {uploading ? <Loader2 className="spin"/> : <Upload/>}上传参考图</button>
                <button type="button" className="as-btn as-tint" disabled={immutable || !role.appearance?.trim()}
                  aria-label={(ready ? '重新生成' : '生成图片') + ' · ' + role.name}
                  onClick={() => void run('generate-'+role.id, () => onGenerate(role.id, role.appearance))}>
                  {waiting ? <Loader2 className="spin"/> : <Sparkles/>}{ready ? '重新生成' : '生成图片'}</button>
              </div>}
          </div>
        </article>;
      })}
    </div> : <div className="as-empty">
      <Layers size={35}/>
      <h3>{filter === 'all' ? '还没有资产' : '还没有' + kinds[filter].name + '资产'}</h3>
      <p>添加资产并关联镜头，让同一人物、场景或物品在各镜头中保持一致。</p>
      <button type="button" className="as-btn" disabled={pending || rows.length >= maxAssets} onClick={() => edit()}>
        <Plus/>{filter === 'all' ? '添加第一项资产' : '添加' + kinds[filter].name}</button>
    </div>}
    <div className="as-footer">
      <p>{segmentCount ? '替换已采用的图片或修改设定后，只需重新制作受影响的剧情段。' : onVideos ? '未配图的资产会沿用文字设定。视频参考画面可以逐镜指定。' : remaining ? '还有 ' + remaining + ' 个资产待制作，可上传参考图或生成图片。' :
        rows.length ? '资产已就绪，关联镜头将使用已采用的图片。' : '无需固定资产时，可直接制作分镜首帧。'}</p>
      <button type="button" className="as-btn as-primary" disabled={pending || !!toLink.length || (!onVideos && (blocked || !!remaining))} onClick={onVideos || onNext}>
        {segmentCount ? '前往分段视频' : onVideos ? "前往分镜视频" : "下一步 · 分镜首帧"}<ArrowRight/></button>
    </div>
    {preview && <Dialog title={preview.title} close={() => setPreview(undefined)}>
      <img className="as-lightbox" src={preview.src} alt={preview.title}/>
    </Dialog>}
    {draft && <Dialog title={draft.id ? '编辑资产' : '新增资产'} close={closeEditor}>
      <form onSubmit={save}>
        <fieldset disabled={pending || current?.generating || !!current?.check}>
          <div className="as-fields">
            <label>资产名称<input required disabled={current?.locked} maxLength={40} placeholder="如主角、街角咖啡馆"
              value={draft.name} onChange={e => update({name:e.target.value})}/></label>
            <label>资产类型<select disabled={current?.locked || current?.role.replacementPending} value={draft.kind} onChange={e => update({kind:kindOf(e.target.value)})}>
              {allKinds.map(k => <option key={k} value={k}>{kinds[k].name}</option>)}
            </select></label>
          </div>
          <label>资产设定<textarea required disabled={current?.locked} maxLength={4800} rows={4}
            placeholder={kinds[draft.kind].hint} value={draft.appearance} onChange={e => update({appearance:e.target.value})}/></label>
          {changed && current?.versions.length ? <p className="as-warning">更改设定后需要重新制作图片，旧图保留在版本记录中。</p> : null}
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
                  {shots.filter(s=>draft.shotIds.includes(s.id)).map(s=>
                    <option key={s.id} value={s.id}>S{s.id} · {s.title}</option>)}
                </select>
                <small>下次生成资产图时使用。可从下方已关联的镜头中选取。</small>
              </label>
            </div>}
          <div className="as-selection"><strong>关联镜头 · 已选 {draft.shotIds.length} / {shots.length}</strong>
            <button type="button" disabled={!editable || !!draft.replaceRoleId} onClick={() => {
              const changeable = new Set(results.filter(s => !lockedShots.has(s.id)).map(s => s.id));
              update({ shotIds: shots.filter(s => changeable.has(s.id) ? !allChecked : draft.shotIds.includes(s.id)).map(s => s.id) });
            }}>{allChecked ? '取消全选' : query ? '全选匹配镜头' : '全选'}</button>
          </div>
          {!!lockedShots.size && <small>已制作首帧或视频的镜头不可更改关联。{current?.locked && '当前资产的设定和图片已锁定。'}</small>}
          {shots.length > 8 && <input type="search" aria-label="筛选镜头" value={query} placeholder="输入镜号或镜头标题"
            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} onChange={e => setQuery(e.target.value)}/>}
          <div className="as-options">
            {results.map(s => <label key={s.id}>
              <input type="checkbox" disabled={!!draft.replaceRoleId || lockedShots.has(s.id)} checked={draft.shotIds.includes(s.id)}
                onChange={e => update({shotIds:shots.filter(t => t.id===s.id ? e.target.checked : draft.shotIds.includes(t.id)).map(t => t.id)})}/>
              {project.hasSource && <img src={'/demo'+base+'/original/'+encodeURIComponent(s.id)} alt="" loading="lazy"/>}
              <b>S{s.id}</b><span>{s.title}</span>{lockedShots.has(s.id) && <LockKeyhole size={13}/>}
              <small>{time(s.start)}–{time(s.end)}</small>
            </label>)}
            {!results.length && <p>没有匹配的镜头</p>}
          </div>
          {message}
        </fieldset>
        <div className="as-tools">
          {current && <button type="button" className="as-btn as-remove" disabled={pending || current.locked || current.generating || !!current.check || current.shotIds.some(id=>lockedShots.has(id))}
            onClick={() => remove(current.role)}><Trash2/>删除资产</button>}
          <button type="button" className="as-btn" onClick={closeEditor} disabled={pending}>取消</button>
          <button type="submit" className="as-btn as-primary"
            disabled={pending || !dirty || !draft.name.trim() || !draft.appearance.trim() || current?.generating || !!current?.check}>
            {operation === 'save' && <Loader2 className="spin"/>}{draft.id ? '保存修改' : '确认添加'}</button>
        </div>
      </form>
    </Dialog>}
  </section>;
}

// Switching projects discards the previous project’s editor state and preview URLs.
export function AssetStudio(props: AssetStudioProps) {
  return <React.Fragment key={props.project.id}><Studio {...props}/></React.Fragment>;
}
