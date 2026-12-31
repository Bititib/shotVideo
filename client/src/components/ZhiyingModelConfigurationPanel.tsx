import PanelModelActions from './PanelModelActions';
import { Fragment, useEffect, useState } from 'react';
import { allowsDuration, defaultRoutingLimits, type DurationRule } from '../../../shared/modelRouting';
import { zhiyingVideoDisplayName } from '../../../shared/zhiyingVideo';
import { ZHIYING_PUBLIC_NAME, type ZhiyingCatalogOption, type ZhiyingModelConfiguration, type ZhiyingModelDraft, type ZhiyingModelProfile } from '../../../shared/zhiyingModelConfiguration';
import { adminApi } from '../api/admin';
import AdminDrawer from './AdminDrawer';
import './V6kModelConfigurationPanel.css';

const blank = (): ZhiyingModelDraft => ({ modelId: '', upstreamModel: '', enabled: true, routeEnabled: true,
  limits: { ...defaultRoutingLimits(), maxReferences: 0, resolutions: [], ratios: [],
    duration: { mode: 'options', min: 1, max: 1, step: 1, values: [] } } });

function publicName(row: ZhiyingModelConfiguration) {
  return row.publicName || zhiyingVideoDisplayName(row.modelId) || row.modelId;
}

function durationValues(rule: DurationRule) {
  if (rule.mode === 'options') return rule.values;
  if (rule.mode === 'fixed') return [rule.min];
  if (!(rule.step > 0)) return [];
  return Array.from({ length: Math.floor((rule.max - rule.min) / rule.step) + 1 }, (_, i) => rule.min + i * rule.step);
}

function durationOptions(values: number[]): DurationRule {
  return { mode: 'options', min: values.length ? Math.min(...values) : 1, max: values.length ? Math.max(...values) : 1, step: 1, values };
}

// Keep the existing sales specification unless the administrator explicitly opts into more choices.
function compatibleLimits(previous: ZhiyingModelDraft['limits'], profile: ZhiyingModelProfile) {
  const next = profile.limits;
  const byResolution = profile.durationsByResolution;
  const resolutions = previous.resolutions.filter(r => next.resolutions.includes(r)
    && (!byResolution || byResolution[r]?.some(n => allowsDuration(previous.duration, n))));
  const maxVideos = Math.min(previous.maxVideos, next.maxVideos);
  const ratios = previous.ratios.filter(r => next.ratios.includes(r) && !(profile.adaptiveRequiresVideo && r === 'adaptive' && !maxVideos));
  const seconds = durationValues(next.duration).filter(n => allowsDuration(previous.duration, n)
    && (!byResolution || resolutions.some(r => byResolution[r].includes(n))));
  const first = byResolution?.[resolutions[0]] ?? seconds;
  const keepDefault = previous.defaultSeconds !== undefined && seconds.includes(previous.defaultSeconds) && first.includes(previous.defaultSeconds);
  return { ...next, resolutions, ratios, duration: durationOptions(seconds), defaultSeconds: keepDefault ? previous.defaultSeconds : undefined,
    minImages: Math.max(previous.minImages, next.minImages), maxImages: Math.min(previous.maxImages, next.maxImages),
    maxVideos, maxAudios: Math.min(previous.maxAudios, next.maxAudios),
    maxReferences: previous.maxReferences == null ? next.maxReferences : Math.min(previous.maxReferences, next.maxReferences ?? previous.maxReferences) };
}

type PanelProps = {
  channelId: number; onClose: () => void; onSaved: () => void;
};

export default function ZhiyingModelConfigurationPanel(props: PanelProps) {
  // A catalog and unsaved mapping are scoped to one channel's credentials.
  return <Fragment key={props.channelId}><ZhiyingModelEditor {...props} /></Fragment>;
}

function ZhiyingModelEditor({ channelId, onClose, onSaved }: PanelProps) {
  const [rows, setRows] = useState<ZhiyingModelConfiguration[]>([]);
  const [options, setOptions] = useState<ZhiyingCatalogOption[]>([]);
  const [selected, setSelected] = useState<ZhiyingModelConfiguration | null>(null);
  const [name, setName] = useState('');
  const [draft, setDraft] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [listError, setListError] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [catalogWarnings, setCatalogWarnings] = useState<string[]>([]);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const editing = catalogRevision > 0;
  const [manual, setManual] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<object | null>(null);
  const [baseline, setBaseline] = useState(JSON.stringify(blank()));
  const nameChanged = Boolean(selected && !editing && name !== publicName(selected));
  const canRename = selected?.canRename ?? selected?.editable;
  const validName = ZHIYING_PUBLIC_NAME.test(name);
  const dirty = nameChanged || JSON.stringify(draft) !== baseline;
  const [pending, setPending] = useState<{ close?: boolean; row?: ZhiyingModelConfiguration } | null>(null);
  useEffect(() => {
    let active = true;
    setLoaded(false); setListError('');
    adminApi.getZhiyingModelConfigurations(channelId)
      .then(models => { if (active) { setRows(models); setLoaded(true); } })
      .catch(err => { if (active) setListError(err.message); });
    return () => { active = false; };
  }, [channelId, listRevision]);
  useEffect(() => {
    if (!catalogRevision) return;
    const request = new AbortController();
    adminApi.getZhiyingModelCatalog(channelId, request.signal)
      .then(catalog => { if (!request.signal.aborted) { setOptions(catalog.options); setCatalogWarnings(catalog.warnings); } })
      .catch(err => { if (!request.signal.aborted) { setCatalogError(err.message); setManual(true); } })
      .finally(() => { if (!request.signal.aborted) setCatalogLoading(false); });
    return () => request.abort();
  }, [channelId, catalogRevision]);
  function resetCatalog(read: boolean) {
    setOptions([]); setCatalogError(''); setCatalogWarnings([]); setCatalogLoading(read);
    setCatalogRevision(n => read ? n + 1 : 0);
  }
  function choose(row: ZhiyingModelConfiguration | null, edit = false) {
    const value = row ?? blank();
    resetCatalog(edit); setManual(false);
    setName(row ? publicName(row) : '');
    setSelected(row); setDraft(value); setBaseline(JSON.stringify(value)); setPreview(null); setNotice(''); setError(''); setPending(null);
  }
  function navigate(next: { close?: boolean; row?: ZhiyingModelConfiguration }) {
    if (busy) return;
    if (dirty) { setPending(next); return; }
    next.close ? onClose() : choose(next.row ?? null, !next.row);
  }
  function update(changes: Partial<ZhiyingModelDraft>) { setDraft(d => ({ ...d, ...changes })); setPreview(null); setNotice(''); }
  async function showSaved(saved: ZhiyingModelConfiguration, message: string) {
    let refreshed: ZhiyingModelConfiguration[] | undefined;
    try { refreshed = await adminApi.getZhiyingModelConfigurations(channelId); } catch { /* The write already succeeded. */ }
    setRows(old => {
      const list = refreshed ?? old;
      const remaining = selected && selected.modelId !== saved.modelId ? list.filter(row => row.modelId !== selected.modelId) : list;
      return remaining.some(row => row.modelId === saved.modelId)
        ? remaining.map(row => row.modelId === saved.modelId ? saved : row) : [...remaining, saved];
    });
    choose(saved);
    setNotice(message);
    onSaved();
  }
  async function rename() {
    if (busy || !selected || !canRename || !nameChanged || !validName) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = await adminApi.renameZhiyingModel(channelId, { modelId: selected.modelId, version: selected.version, publicName: name });
      await showSaved(saved, '名称已保存。前端和本站 API 已同步，旧 API ID 仍可调用。');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function act(save: boolean) {
    setBusy(true); setError(''); setPreview(null);
    try {
      if (save) {
        const saved = await adminApi.saveZhiyingModel(channelId, draft, selected?.version ?? null);
        await showSaved(saved, selected ? '配置已保存。后续任务使用新配置。' : '模型已添加，默认停用。请到关联模型列表设置本站售价并启用。');
      } else setPreview(await adminApi.previewZhiyingModel(channelId, draft));
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  const limits = draft.limits;
  const changeLimits = (changes: Partial<typeof limits>) => update({ limits: { ...limits, ...changes } });
  const disabled = busy || !editing || selected?.editable === false;
  const profile: ZhiyingModelProfile | undefined = options.find(row => row.id === draft.upstreamModel)?.profile;
  function applyProfile(id: string, keep = Boolean(selected)) {
    const profile = options.find(row => row.id === id)?.profile;
    if (!profile) { update({ upstreamModel: id, promptMax: undefined, expectedPath: undefined }); return; }
    let limits = profile.limits, promptMax = profile.promptMax;
    if (selected && keep) {
      limits = compatibleLimits(selected.limits, profile);
      if (selected.promptMax !== undefined && selected.promptMax >= (profile.promptMin ?? 1))
        promptMax = profile.localPromptLimit ? selected.promptMax : Math.min(selected.promptMax, profile.promptMax);
    }
    update({ upstreamModel: id, promptMax, expectedPath: profile.transport?.createPath, limits });
  }
  const selectableCount = options.filter(row => row.profile).length;
  const durations = durationValues(limits.duration);
  const missingSpec = !limits.resolutions.some(Boolean) || !limits.ratios.some(Boolean) || !durations.some(Boolean) || !limits.defaultSeconds;
  const incomplete = !loaded || !draft.modelId.trim() || !draft.upstreamModel.trim() || missingSpec;
  return <AdminDrawer modal panelClassName="v6k-model-dialog" title="智赢 · 模型与参数" blocked={busy} onClose={() => navigate({ close: true })}>
    <div className="v6k-workspace">
      <aside className="v6k-model-sidebar" aria-label="模型选择">
        <button className="v6k-add-model v6k-button v6k-button-primary" disabled={busy} onClick={() => navigate({})}>添加新模型</button>
        <label className="v6k-mobile-picker">已有模型<select className="v6k-field" disabled={busy} value={selected?.modelId ?? ''}
          onChange={event => navigate({ row: rows.find(row => row.modelId === event.target.value) })}>
          <option disabled value="">选择已保存的模型</option>
          {rows.map(row => <option key={row.modelId} value={row.modelId}>{publicName(row)}</option>)}
        </select></label>
        <div className="v6k-sidebar-heading"><h3>已有模型</h3><span>{loaded ? `${rows.length} 个` : listError ? '读取失败' : '读取中…'}</span></div>
        {listError && <div><p role="alert">已有配置读取失败：{listError}</p><button className="v6k-button" disabled={busy} onClick={() => setListRevision(n => n + 1)}>重试已有配置</button></div>}
        <div className="v6k-model-list">{rows.map(row => <button key={row.modelId} className="v6k-model-list-item" disabled={busy}
          aria-current={selected?.modelId === row.modelId} onClick={() => navigate({ row })}>
          <strong>{publicName(row)}</strong><small>{row.upstreamModel}</small>
        </button>)}</div>
      </aside>
      <div className="min-w-0 overflow-y-auto p-6 space-y-5">
        <p className="text-sm">前端和本站 API 使用相同的本站名称。生成时使用已保存的规格，不请求上游目录。</p>
        {!editing && !selected && <p>选择已有模型查看配置，或点击「添加新模型」读取智赢上游目录。</p>}
        {selected && !editing && <form className="space-y-2" onSubmit={e => { e.preventDefault(); void rename(); }}>
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-0 flex-1 basis-60">本站名称 / API 模型 ID
              <input className="v6k-field mt-2 w-full" value={name} disabled={busy || !canRename}
                aria-invalid={nameChanged && !validName} autoComplete="off" spellCheck={false}
                onChange={e => { setName(e.target.value); setError(''); setNotice(''); }} />
            </label>
            {canRename && <button type="submit" className="v6k-button v6k-button-primary"
              disabled={busy || !nameChanged || !validName}>保存名称</button>}
            {nameChanged && <button type="button" className="v6k-button" disabled={busy} onClick={() => choose(selected)}>还原名称</button>}
          </div>
          {nameChanged && !validName && <p role="alert" className="text-sm text-red-700">请以 Lx- 开头，接英文字母或数字，其余可用英文、数字、点、下划线和短横线，总长不超过 119 个字符。</p>}
          {canRename && <p className="text-sm">改名保留售价、上游映射和历史记录，旧 API ID 仍可调用。</p>}
        </form>}
        {selected?.editable && !editing && <button type="button" disabled={busy || nameChanged} className="v6k-button v6k-button-primary"
          onClick={() => choose(selected, true)}>更换上游 / 刷新参数</button>}
        {editing && <>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="v6k-button" disabled={busy || catalogLoading} onClick={() => resetCatalog(true)}>{catalogLoading ? '正在读取上游目录…' : '重新读取上游目录'}</button>
          {selected && <button type="button" className="v6k-button" disabled={busy} onClick={() => navigate({ row: selected })}>返回已保存配置</button>}
          {!catalogLoading && !catalogError && <p role="status" className="text-sm">目录已读取，可选择 {selectableCount} 个视频型号。{!selectableCount && '当前目录没有可直接添加的型号。'}</p>}
        </div>
        {catalogWarnings.length > 0 && <details className="rounded-lg border p-3 text-sm" key={catalogRevision}>
          <summary className="cursor-pointer">已接入型号有 {catalogWarnings.length} 条目录提示（展开查看）</summary>
          <ul className="mt-3 max-h-40 overflow-y-auto space-y-2 break-words" aria-label="目录诊断详情">
            {catalogWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>
        </details>}
        {catalogError && <div role="alert" className="text-red-700"><p>{catalogError}</p><p>上游目录读取失败，仍可手动填写模型参数。保存需要上游连接恢复，已填写的内容会保留在当前表单。</p></div>}
        </>}
        {busy && <p role="status">{nameChanged ? '正在保存名称…' : '正在校验模型配置…'}</p>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {pending && <div role="alertdialog" aria-label="未保存的修改" className="space-x-3">
          <p>当前修改尚未保存，是否放弃？</p><button className="v6k-button" onClick={() => setPending(null)}>继续编辑</button>
          <button className="v6k-button" onClick={() => pending.close ? onClose() : choose(pending.row ?? null, !pending.row)}>放弃修改</button>
        </div>}
        <PanelModelActions channelId={channelId} selected={selected} disabled={busy || !loaded || dirty}
          setBusy={setBusy} setError={setError} setNotice={setNotice} onRemoved={async () => {
            choose(null);
            setRows(rows => rows.filter(row => row.modelId !== selected?.modelId));
            onSaved();
            setRows(await adminApi.getZhiyingModelConfigurations(channelId));
          }} />
        {selected?.reason && <p>{canRename ? '该模型关联多条线路，改名对所有线路生效。此处不能更换上游。' : selected.reason}</p>}
        {(editing || selected) && <fieldset disabled={disabled} className="space-y-5">
          {editing && (selected ? <p className="break-all">本站名称 / API 模型 ID　<strong>{publicName(selected)}</strong></p>
            : <label className="block">本站名称 / API 模型 ID<input className="v6k-field mt-2 w-full" value={draft.modelId}
              placeholder="Lx-Seedance2.5-3" onChange={e => update({ modelId: e.target.value })} /></label>)}
          {!editing ? <>
            <label className="block">已保存的智赢上游 ID<input className="v6k-field mt-2 w-full" value={draft.upstreamModel} readOnly /></label>
            {draft.expectedPath && <p className="text-sm break-all">提交 <code>POST {draft.expectedPath}</code></p>}
            {draft.promptMax != null && <p className="text-sm">本站提示词上限 {draft.promptMax} 字符</p>}
          </> : <>
          <div className="flex gap-3"><button type="button" className="v6k-button" aria-pressed={!manual} onClick={() => setManual(false)}>从目录选择</button>
            <button type="button" className="v6k-button" aria-pressed={manual} onClick={() => setManual(true)}>手动填写上游 ID</button></div>
          {manual ? <div className="space-y-2"><label className="block">智赢上游 ID（手动填写）<input className="v6k-field mt-2 w-full" value={draft.upstreamModel}
            placeholder="例如 sd-2.5-fullblood-line3" onChange={e => update({ upstreamModel: e.target.value, promptMax: undefined, expectedPath: undefined })} /></label>
          </div> : <label className="block">智赢上游型号<select className="v6k-field mt-2 w-full" disabled={catalogLoading} value={draft.upstreamModel} onChange={e => applyProfile(e.target.value)}><option value="">请选择上游型号</option>
            {draft.upstreamModel && !options.some(row => row.id === draft.upstreamModel) && <option value={draft.upstreamModel}>{draft.upstreamModel}{!catalogLoading && '（当前目录不可用）'}</option>}
            {options.map(row => <option key={row.id} value={row.id} disabled={!row.profile}>{row.id}{row.reason ? ' · ' + row.reason : ''}</option>)}
          </select></label>}
            {profile ? <div className="space-y-2 text-sm">
              {selected && <p>换线时默认保留新上游支持的原有规格。使用上游全部参数可能扩大可选范围，请核对本站售价后保存。</p>}
              <div className="flex flex-wrap gap-3">
                {selected && <button type="button" className="v6k-button" onClick={() => applyProfile(draft.upstreamModel)}>按原规格刷新参数</button>}
                <button type="button" className="v6k-button" onClick={() => applyProfile(draft.upstreamModel, false)}>{selected ? '使用上游全部参数' : '填入该型号的上游参数'}</button>
              </div>
              {missingSpec && <p role="alert" className="text-red-700">请补全清晰度、比例、可选秒数和默认时长，或使用上游全部参数后调整。</p>}
              {profile.transport && <div className="break-all rounded-lg border p-3">
                <p>提交 <code>POST {profile.transport.createPath}</code></p>
                <p>查询 <code>GET {profile.transport.queryPath}</code></p>
                {profile.transport.contentPath && <p>成片 <code>GET {profile.transport.contentPath}</code></p>}
                {draft.expectedPath && draft.expectedPath !== profile.transport.createPath &&
                  <button type="button" className="v6k-button" onClick={() => update({ expectedPath: profile.transport?.createPath })}>确认使用新的上游接口</button>}
              </div>}
              <p>{profile.localPromptLimit ? '上游未声明提示词上限，以下为本站限制，可手动调整。' : '上游提示词上限 ' + profile.promptMax + ' 字符。本站参数可以缩小范围，保存时重新核对。'}</p>
              {!!profile.localDefaults?.length && <p>上游未指定{profile.localDefaults.join('、')}，已从允许范围内预填，请核对。清晰度和比例列表的第一项为默认值。</p>}
              <label>本站提示词上限（字符）<input className="v6k-field w-full" type="number"
                min={profile.promptMin ?? 1} max={profile.localPromptLimit ? 1000000 : profile.promptMax}
                value={draft.promptMax ?? profile.promptMax} onChange={e => update({ promptMax: e.target.value ? Number(e.target.value) : undefined })} /></label>
              {profile.promptMin && profile.promptMin > 1 && <p>提示词至少 {profile.promptMin} 字符</p>}
              {profile.promptMaxNonAscii && <p>非 ASCII 字符最多 {profile.promptMaxNonAscii} 个，混排按各自上限折算。</p>}
              {profile.durationsByResolution && <div className="break-words">
                <p>各清晰度支持的时长不同，默认时长需匹配第一项清晰度。</p>
                {Object.entries(profile.durationsByResolution).map(([resolution, seconds]) => <p key={resolution}>{resolution} · {seconds.join('、')} 秒</p>)}
              </div>}
              {profile.adaptiveRequiresVideo && <p>选择 adaptive 比例时需要参考视频。</p>}
              {profile.videoDurationMin && <p>每段参考视频至少 {profile.videoDurationMin} 秒</p>}
              {profile.audioDurationMin && <p>每段参考音频至少 {profile.audioDurationMin} 秒</p>}
              {profile.avDurationMax && <p>参考音视频合计最多 {profile.avDurationMax} 秒</p>}
              {profile.videoDurationTotalMax && <p>参考视频合计最多 {profile.videoDurationTotalMax} 秒</p>}
              {profile.audioDurationTotalMax && <p>参考音频合计最多 {profile.audioDurationTotalMax} 秒</p>}
              {profile.totalBytes && <p>参考素材合计最多 {profile.totalBytes / 1048576} MiB</p>}
              {profile.imagesTotalBytes && <p>参考图片合计最多 {profile.imagesTotalBytes / 1048576} MiB</p>}
            </div>
              : <p className="text-sm">请选择型号或按上游说明填写参数，保存时会重新校验授权与参数。</p>}
          </>}
            <div className="grid gap-4 sm:grid-cols-2">
              <label>清晰度（逗号分隔）<input className="v6k-field w-full" value={limits.resolutions.join(',')} onChange={e => changeLimits({ resolutions: e.target.value.split(/[,，]/).map(value => value.trim()) })} /></label>
              <label>比例（逗号分隔）<input className="v6k-field w-full" value={limits.ratios.join(',')} onChange={e => changeLimits({ ratios: e.target.value.split(/[,，]/).map(value => value.trim()) })} /></label>
              <label>可选秒数（逗号分隔）<input className="v6k-field w-full" value={durations.map(n => n || '').join(',')} onChange={e => {
                const values = e.target.value.split(/[,，]/).map(value => value.trim()).map(Number); changeLimits({ duration: durationOptions(values) });
              }} /></label>
              <label>默认时长<input className="v6k-field w-full" type="number" value={limits.defaultSeconds ?? ''} onChange={e => changeLimits({ defaultSeconds: e.target.value ? Number(e.target.value) : undefined })} /></label>
              {([['maxImages','图片上限'], ['maxVideos','视频上限'], ['maxAudios','音频上限'], ['maxReferences','素材合计上限']] as const).map(([key,label]) => <label key={key}>{label}<input className="v6k-field w-full" type="number" min="0" value={limits[key] ?? 0} onChange={e => changeLimits({ [key]: Number(e.target.value) })} /></label>)}
            </div>
            <div className="flex gap-6"><label><input type="checkbox" checked={draft.enabled} onChange={e => update({ enabled: e.target.checked })} /> 开放规格</label>
              <label><input type="checkbox" checked={draft.routeEnabled} onChange={e => update({ routeEnabled: e.target.checked })} /> 开放线路</label></div>
          {editing && <div className="flex gap-3"><button type="button" className="v6k-button" disabled={incomplete} onClick={() => void act(false)}>预览上游请求</button>
            <button type="button" className="v6k-button v6k-button-primary" disabled={incomplete} onClick={() => void act(true)}>校验并保存</button></div>}
        </fieldset>}
        {preview && <div><p className="text-sm">以下为本地预览，未提交生成任务。</p><pre className="overflow-auto rounded-lg border p-4 text-xs">{JSON.stringify(preview, null, 2)}</pre></div>}
      </div>
    </div>
  </AdminDrawer>;
}
