import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { channelVideoProtocols, type ChannelModelCatalogEntry, type ChannelModelConfiguration, type ChannelModelConfigurations,
  type ChannelModelDraft, type ChannelModelRequestPreview } from '../../../shared/channelModelConfiguration';
import type { V6kRequestSample } from '../../../shared/v6kModelConfiguration';
import { funAiModelKind, funAiModelLimits, isFunAiGeminiImage } from '../../../shared/funAi';
import {
  ARUNOS_GENERAL_REASONING_EFFORTS,
  ARUNOS_MAX_CONFIGURABLE_OUTPUT_TOKENS,
  ARUNOS_REASONING_EFFORT_LABELS,
  arunosDefaultModelConfig,
  arunosDisplayName,
  type ArunosModelConfig,
  type ArunosReasoningEffort,
} from '../../../shared/arunos';
import { defaultRoutingLimits, type DurationRule, type MediaKind } from '../../../shared/modelRouting';
import { adminApi } from '../api/admin';
import AdminDrawer from './AdminDrawer';
import './V6kModelConfigurationPanel.css';

const field = 'v6k-field';
const button = 'v6k-button';
const tabs = ['参数与媒体', '请求体样例', '线路配置 JSON'] as const;
const kindLabels: Record<string, string> = {
  video: '视频', image: '图片', image_gen: '图片', music: '音乐', text: '文本', tts: '语音',
};
const blank = (): ChannelModelDraft => ({
  modelId: '', displayName: '', upstreamModel: '', kind: 'video',
  limits: { ...defaultRoutingLimits(), resolutions: [], ratios: [] },
});
const split = (text: string) => [...new Set(text.split(/[,，]/).map(value => value.trim()).filter(Boolean))];
const durationText = (rule: DurationRule) => rule.mode === 'options' ? rule.values.join('、')
  : rule.min === rule.max ? String(rule.min) : `${rule.min}–${rule.max}，步长 ${rule.step}`;

function draftWithFields(draft: ChannelModelDraft, resolutions: string, ratios: string, seconds: string): ChannelModelDraft {
  const rule = draft.limits.duration, values = split(seconds).map(Number);
  const duration = rule.mode === 'options' && values.length
    ? { ...rule, min: Math.min(...values), max: Math.max(...values), step: 1, values }
    : { ...rule, max: rule.mode === 'fixed' ? rule.min : rule.max, values: [] };
  return { ...draft, modelId: draft.modelId.trim(), displayName: draft.displayName.trim(), upstreamModel: draft.upstreamModel.trim(),
    limits: { ...draft.limits, resolutions: split(resolutions), ratios: split(ratios), duration } };
}

export default function ChannelModelConfigurationPanel({ channelId, channelName, channelType, onClose, onSaved, onManage }: {
  channelId: number; channelName: string; channelType?: string; onClose: () => void; onSaved: () => void; onManage: () => void;
}) {
  const [data, setData] = useState<ChannelModelConfigurations | null>(null);
  const [selected, setSelected] = useState<ChannelModelConfiguration | null>(null);
  const [draft, setDraft] = useState<ChannelModelDraft | null>(null);
  const [catalog, setCatalog] = useState<ChannelModelCatalogEntry[] | null>(null);
  const [resolutions, setResolutions] = useState('');
  const [ratios, setRatios] = useState('');
  const [seconds, setSeconds] = useState('');
  const [tab, setTab] = useState<typeof tabs[number]>('参数与媒体');
  const [sample, setSample] = useState<V6kRequestSample>({});
  const [preview, setPreview] = useState<ChannelModelRequestPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [reload, setReload] = useState(0);
  const [baseline, setBaseline] = useState('');
  const [nextSelection, setNextSelection] = useState<ChannelModelConfiguration | 'new' | 'close' | null>(null);

  const select = useCallback((next: ChannelModelConfiguration | 'new' | null, channel?: ChannelModelConfigurations | null) => {
    const value: ChannelModelDraft | null = next === 'new' ? { ...blank(),
      ...(channel?.arunos ? { kind: 'text' as const, arunos: arunosDefaultModelConfig('') } : {}),
      ...(channel?.apipath ? { apipathManual: true } : {}),
      ...(channel?.funai ? { funai: { protocol: 'videos' as const } } : {}),
    } : next?.editable && (next.limits || next.capabilities.includes('text'))
      ? { modelId: next.modelId, displayName: next.displayName, upstreamModel: next.upstreamModel,
        ...(next.apipathManual ? { apipathManual: true } : {}),
        ...(next.funai ? { funai: next.funai } : {}),
        ...(next.arunos ? { arunos: next.arunos } : {}),
        kind: next.capabilities.includes('text') ? 'text' as const : next.capabilities.includes('video') ? 'video' as const : 'image' as const, limits: next.limits ?? defaultRoutingLimits(),
        specificationEnabled: next.specificationEnabled, routeEnabled: next.routeEnabled, snumom: next.snumom }
      : null;
    setSelected(next === 'new' ? null : next);
    setDraft(value);
    setResolutions(value?.limits.resolutions.join(',') ?? '');
    setRatios(value?.limits.ratios.join(',') ?? '');
    setSeconds(value?.limits.duration.values.join(',') ?? '');
    setTab('参数与媒体');
    setSample({});
    setPreview(null);
    setBaseline(JSON.stringify(value && draftWithFields(value, value.limits.resolutions.join(','), value.limits.ratios.join(','), value.limits.duration.values.join(','))));
  }, []);

  useEffect(() => {
    let active = true;
    adminApi.getChannelModelConfigurations(channelId).then(result => {
      if (active) { setData(result); select(result.models.find(model => model.editable) ?? result.models[0] ?? null); }
    }).catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [channelId, reload, select]);

  const currentValues = draft && {...draftWithFields(draft, resolutions, ratios, seconds),
    ...((data?.image2pro || data?.funai) && selected ? { originalModelId: selected.modelId } : {})};
  const serialized = JSON.stringify(currentValues && draftWithFields(draft!, resolutions, ratios, seconds));
  const dirty = currentValues && serialized !== baseline;
  useEffect(() => {
    setPreview(null);
    if (data?.funai) setSample({});
  }, [serialized, data?.funai]);
  const matching = data?.models.filter(model => [model.modelId, model.displayName, model.upstreamModel]
    .some(value => value.toLowerCase().includes(search.trim().toLowerCase()))) ?? [];

  function choose(next: ChannelModelConfiguration | 'new' | 'close') {
    if (next === 'close') { onClose(); return; }
    select(next, data);
    setNextSelection(null);
    setError('');
    setNotice('');
  }

  function navigate(next: ChannelModelConfiguration | 'new' | 'close') {
    if (busy || (typeof next !== 'string' && next.modelId === selected?.modelId)) return;
    if (dirty) setNextSelection(next);
    else choose(next);
  }

  async function loadCatalog() {
    setBusy(true);
    setError('');
    if (wanfeng) { setCatalog(null); setPreview(null); setNotice(''); }
    try { setCatalog(await adminApi.getAuthorizedChannelModels(channelId)); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  function applyCatalogParameters() {
    const entry = catalog?.find(row => row.id === draft?.upstreamModel);
    if (!draft || !entry?.limits) return;
    setDraft({ ...draft, limits: entry.limits });
    setResolutions(entry.limits.resolutions.join(','));
    setRatios(entry.limits.ratios.join(','));
    setPreview(null);
    if (wanfeng) {
      setSeconds(entry.limits.duration.values.join(','));
      setSample({});
      setError('');
      setNotice('已填入最新参数，保存后生效。本站映射和售价不变。');
    } else setNotice('已填写查询参数，请检查来源说明后保存。');
  }

  async function showPreview() {
    if (!currentValues) return;
    setBusy(true);
    setError('');
    setPreview(null);
    try { setPreview(await adminApi.previewChannelModelRequest(channelId, currentValues, sample)); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function sync() {
    if (wanfeng && draft) return loadCatalog();
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await adminApi.syncChannelModels(channelId);
      onSaved();
      setNotice([`已同步 ${result.count} 个，新增 ${result.added} 个。`, ...(result.warnings || [])].join(' '));
      try {
        const refreshed = await adminApi.getChannelModelConfigurations(channelId);
        setData(refreshed);
        select(refreshed.models.find(model => model.modelId === selected?.modelId) ?? refreshed.models[0] ?? null);
      } catch (err) { setError('同步已完成。刷新模型列表失败：' + (err as Error).message); }
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function removeModel(action: 'detach' | 'delete') {
    if (!selected?.custom || busy || dirty || !data) return;
    const name = `「${selected.displayName}」（${selected.modelId}）`;
    const message = action === 'delete'
      ? `确定全局删除自定义模型${name}？\n将移除全部 ${selected.linkedChannelCount ?? 1} 个渠道的关联、规格、价格和访问权限。历史任务和消费流水保留。重新添加后需重新定价和启用。`
      : `确定从「${channelName}」解除${name}的关联？\n仅移除当前渠道的映射和线路，保留模型、价格及其他渠道。解除最后一个关联后模型将停用。`;
    if (!window.confirm(message)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await adminApi.removeChannelModelConfiguration(channelId, selected.modelId, action, data.version);
      setData(result);
      setSearch('');
      setCatalog(null);
      select(result.models[0] ?? null);
      setNotice(action === 'delete' ? `已删除${name}，可重新添加相同 ID。` : `已解除${name}与当前渠道的关联。`);
      onSaved();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!currentValues || !data || busy) return;
    if (data.funai && !selected && data.models.some(row => row.modelId === currentValues.modelId)) {
      setError('本站 API 模型 ID 已存在。请使用新的 ID，或在模型列表中查看已有配置。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await adminApi.saveChannelModelConfiguration(channelId, currentValues, data.version);
      setData(result);
      const saved = result.models.find(model => model.modelId === currentValues.modelId.trim());
      if (saved) choose(saved);
      setNotice(selected ? '模型配置已保存。' : '新模型已添加，默认停用。可以到关联模型中设置售价并启用。');
      onSaved();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  const setLimits = (changes: Partial<ChannelModelDraft['limits']>) => {
    setDraft(value => value && { ...value, limits: { ...value.limits, ...changes } });
  };
  const setArunosConfig = (changes: Partial<ArunosModelConfig>) => {
    setDraft(value => {
      if (!value) return value;
      const base = value.arunos ?? arunosDefaultModelConfig(value.upstreamModel);
      const next: ArunosModelConfig = { ...base, ...changes };
      if (next.defaultReasoningEffort && !next.reasoningEfforts.includes(next.defaultReasoningEffort)) {
        next.defaultReasoningEffort = '';
      }
      return { ...value, arunos: next };
    });
  };
  const limits = draft?.limits ?? selected?.limits;
  const duration = limits?.duration;
  // A missing protocol must not silently turn a typed snumom channel into a
  // generic form. An explicit server protocol remains authoritative.
  const protocolId = data?.protocol ?? (channelType === 'snumom' ? 'snumom' : undefined);
  const protocol = protocolId ? channelVideoProtocols[protocolId] : null;
  const snumom = protocolId === 'snumom';
  const asyncVideo = data?.protocol === 'async-video';
  const wanfeng = data?.protocol === 'wanfeng';
  const yinhe = data?.protocol === 'yinhe';
  const image2pro = data?.image2pro === true;
  const huss = data?.huss === true;
  const apipath = data?.apipath === true;
  const muye = data?.muye === true;
  const pokoo = data?.pokoo === true;
  const maxforai = data?.maxforai === true;
  const xdeal = data?.xdeal === true;
  const arunos = data?.arunos === true;
  const hmstudio = data?.hmstudio === true;
  const funai = data?.funai === true;
  const funAiModel = funai ? draft?.upstreamModel.trim() || '' : '';
  const presetKind = funAiModel && funAiModelKind(funAiModel);
  const preset = presetKind ? funAiModelLimits(funAiModel) : null;
  const funAiVideo = funai && draft?.kind === 'video';
  const fixedImageResolution = draft?.kind === 'image' && !snumom && !image2pro && !huss && !muye && !pokoo && !maxforai && !xdeal && !hmstudio && !funai;
  const manual = (apipath && draft?.apipathManual === true) || hmstudio || funai || Boolean(protocol?.manualOnly);
  const showMediaLimits = Boolean(protocol?.multimedia && draft?.kind === 'video' || huss || image2pro
    || (muye || pokoo || maxforai || xdeal || hmstudio) && draft?.kind === 'video' || apipath && (!manual || draft?.kind === 'video'));
  const chooseFromCatalog = huss || apipath && !manual || image2pro || muye || pokoo || maxforai || xdeal || arunos || wanfeng || yinhe || asyncVideo || data?.protocol === 'megaby' || snumom;
  const catalogEntry = catalog?.find(entry => entry.id === draft?.upstreamModel);
  const upstreamPricing = catalogEntry?.upstreamPricing;
  const upstreamLimits = wanfeng ? catalogEntry?.limits : undefined;
  const mappedElsewhere = new Set(data?.models.filter(row => row.modelId !== selected?.modelId).map(row => row.upstreamModel));
  const availableModels = wanfeng || image2pro || apipath || huss || muye || pokoo || maxforai || xdeal || arunos || yinhe ? catalog : catalog?.filter(entry => !mappedElsewhere.has(entry.id));

  function setFunAiKind(kind: MediaKind, usePreset = false) {
    if (!draft) return;
    const limits = usePreset && preset ? preset : blank().limits;
    const protocol = kind === 'video' ? 'videos' : isFunAiGeminiImage(funAiModel) ? 'gemini' : 'images';
    setDraft({ ...draft, kind, funai: { protocol }, limits });
    setResolutions(limits.resolutions.join(','));
    setRatios(limits.ratios.join(','));
    setSeconds(limits.duration.values.join(','));
    setError('');
    setNotice(usePreset ? '已填入该型号的接入协议和规格，请核对后保存。' : '');
  }

  return <AdminDrawer modal panelClassName="v6k-model-dialog" title={channelName + ' · 模型与参数'}
    blocked={busy} onClose={() => navigate('close')}>
    <div className="v6k-workspace">
      <aside className="v6k-model-sidebar" aria-label="渠道模型">
        {data?.canAdd && <button type="button" className={button + ' v6k-button-primary v6k-add-model'} disabled={busy}
          onClick={() => navigate('new')}>添加新模型</button>}
        <div className="v6k-sidebar-heading"><h3>渠道模型</h3>{data && <span>{data.models.length} 个</span>}</div>
        <input className={field} aria-label="搜索渠道模型" placeholder="搜索名称或模型 ID" value={search}
          onChange={event => setSearch(event.target.value)} />
        <label className="v6k-mobile-picker">切换模型
          <select className={field} value={selected?.modelId ?? ''} disabled={busy}
            onChange={event => {
              const found = data?.models.find(model => model.modelId === event.target.value);
              if (found) navigate(found);
            }}>
            <option value="" disabled>选择模型</option>
            {data?.models.map(model => <option key={model.modelId} value={model.modelId}>{model.displayName}</option>)}
          </select>
        </label>
        <div className="v6k-model-list">
          {data && !matching.length && <p className="v6k-sidebar-empty">{data.models.length ? '没有匹配的模型' : '暂无已配置的型号'}</p>}
          {matching.map(model => <button type="button" key={model.modelId} className="v6k-model-list-item" disabled={busy}
            onClick={() => navigate(model)} aria-current={selected?.modelId === model.modelId ? 'true' : undefined}>
            <strong>{model.displayName}</strong><code>{model.modelId}</code><span className="v6k-route-label">上游：{model.upstreamModel}</span>
            <span className={`v6k-model-badge${model.enabled ? ' is-enabled' : ''}`}>{model.enabled ? '已启用' : '已停用'}</span>
          </button>)}
        </div>
      </aside>
      <div className="v6k-editor">
        <header className="v6k-editor-heading"><h3>{selected?.displayName ?? (draft ? '添加新模型' : '渠道模型')}</h3>
          {dirty && <span className="v6k-unsaved">有未保存的修改</span>}
        </header>
        {draft && <nav aria-label="模型配置内容" className="v6k-model-tabs">
          {tabs.map(item => <button type="button" key={item} disabled={busy} aria-pressed={tab === item} onClick={() => setTab(item)}>{item}</button>)}
        </nav>}
        <div className="v6k-model-content">
          {nextSelection && <div className="v6k-navigation-prompt" role="alert">
            <strong>当前修改尚未保存</strong>
            <div><button type="button" className={button} onClick={() => setNextSelection(null)}>继续编辑</button>
              <button type="button" className={button} onClick={() => choose(nextSelection)}>放弃修改</button></div>
          </div>}
          {!data && !error && <p role="status">正在加载模型配置…</p>}
          {error && <p className="v6k-message is-error" role="alert">{error}{!data && <>
            {' '}<button type="button" onClick={() => { setError(''); setReload(value => value + 1); }}>重试</button>
          </>}</p>}
          {notice && <p className="v6k-message is-success" role="status">{notice}</p>}
          {data?.addUnavailableReason && <p className="v6k-message">{data.addUnavailableReason}</p>}
          {draft ? <form id="channel-model-form" className="v6k-model-form" style={tab === '参数与媒体' ? undefined : { display: 'none' }} onSubmit={event => void save(event)}>
            <fieldset disabled={busy} className="v6k-model-form">
              {apipath && !selected && <label>录入方式<select className={field} value={manual ? 'manual' : 'catalog'}
                onChange={event => {
                  setDraft({ ...blank(), modelId: draft.modelId, displayName: draft.displayName, ...(event.target.value === 'manual' ? { apipathManual: true } : {}) });
                  setResolutions(''); setRatios(''); setSeconds('');
                }}><option value="manual">手动填写</option><option value="catalog">从授权目录选择</option></select></label>}
              <div className="v6k-identity-grid">
                <label>本站 API 模型 ID<input className={field} value={draft.modelId} required readOnly={!image2pro && (Boolean(selected) || snumom || huss && draft.kind === 'image')}
                  onChange={event => setDraft({ ...draft, modelId: event.target.value })} /></label>
                <label>显示名称<input className={field} value={draft.displayName} required
                  onChange={event => setDraft({ ...draft, displayName: event.target.value })} /></label>
                <label>上游模型 ID{chooseFromCatalog ? <select className={field} value={draft.upstreamModel} required disabled={(apipath || snumom) && Boolean(selected)}
                  onChange={event => {
                    const entry = availableModels?.find(model => model.id === event.target.value);
                    if (apipath && entry && !entry.limits) {
                      const kind = entry.apipathKeyKinds?.length === 1 && entry.apipathKeyKinds[0] === 'image' ? 'image' : 'video';
                      setDraft({ ...draft, upstreamModel: entry.id, kind, limits: defaultRoutingLimits(), apipathManual: true });
                      setResolutions(kind === 'image' ? 'default' : ''); setRatios(''); setSeconds('');
                      setNotice('已带入上游型号。请核对生成类型并填写该型号规格。');
                      return;
                    }
                    if (!entry || !entry.limits && entry.kind !== 'text' && !snumom) return;
                    const limits = entry.limits ?? (snumom && draft.kind === 'video' ? draft.limits : defaultRoutingLimits());
                    if (snumom || wanfeng) setSample({});
                    if (wanfeng) { setNotice(''); setError(''); }
                    const identity = wanfeng && !selected ? {
                      modelId: draft.modelId && draft.modelId !== draft.upstreamModel ? draft.modelId
                        : /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(entry.id) ? entry.id : '',
                      displayName: draft.displayName && draft.displayName !== draft.upstreamModel ? draft.displayName : entry.id,
                    } : {};
                    setDraft({ ...draft, ...identity, upstreamModel: entry.id, limits, ...(huss ? {kind:entry.kind!,...(!selected ? {modelId:entry.id === 'Midjourney V8.2' ? entry.id : draft.modelId,displayName:draft.displayName || entry.id} : {})} : apipath ? {kind:entry.kind!} : arunos ? {kind:'text' as const, arunos: entry.arunos ?? arunosDefaultModelConfig(entry.id), ...(!selected ? {modelId:draft.modelId || entry.id,displayName:draft.displayName || arunosDisplayName(entry.id)} : {})} : image2pro || muye || pokoo || maxforai || xdeal ? {kind:entry.kind!,...(!selected ? {modelId:draft.modelId || entry.id,displayName:draft.displayName || entry.id} : {})} : yinhe ? (!selected ? {modelId:draft.modelId || entry.id,displayName:draft.displayName || entry.id} : {}) : snumom ? {modelId:entry.id,displayName:entry.id,kind:entry.kind ?? 'video',snumom:entry.kind==='image' ? undefined : draft.snumom} : {}) });
                    if (image2pro && selected) setNotice(entry.kind !== (selected.capabilities.includes('text') ? 'text' : selected.capabilities.includes('video') ? 'video' : 'image') ? '跨类型保存后模型将停用；原售价保留，请核对计费方式后再启用。历史任务继续查询原任务。' : '已带入上游参数。本站 ID 和名称可编辑，售价保留；历史任务继续查询原任务。');
                    setResolutions(limits.resolutions.join(','));
                    setRatios(limits.ratios.join(','));
                    setSeconds(limits.duration.values.join(','));
                  }}>
                  <option value="" disabled>{wanfeng ? '读取公开目录后选择' : '读取授权目录后选择'}</option>
                  {wanfeng && draft.upstreamModel && !availableModels?.some(entry => entry.id === draft.upstreamModel) &&
                    <option value={draft.upstreamModel}>{draft.upstreamModel}{catalog ? '（当前未列出）' : ''}</option>}
                  {!wanfeng && selected?.upstreamModel && !availableModels?.some(entry => entry.id === selected.upstreamModel) &&
                    <option value={selected.upstreamModel}>{selected.upstreamModel}</option>}
                  {availableModels?.map(entry => <option key={entry.id} value={entry.id}
                    disabled={Boolean(entry.unavailableReason) || (huss || wanfeng) && mappedElsewhere.has(entry.id)}>
                    {entry.id}{wanfeng && mappedElsewhere.has(entry.id) ? '（已映射）' : ''}{entry.unavailableReason ? '（暂不可配置）' : ''}{apipath && !entry.limits ? '（需手填规格）' : ''}
                  </option>)}
                </select> : <input className={field} value={draft.upstreamModel} required list={catalog ? 'channel-model-catalog' : undefined}
                  onChange={event => {
                    if (funai) setNotice('');
                    setDraft({ ...draft, upstreamModel: event.target.value });
                  }} />}</label>
                {huss || image2pro || muye || pokoo || maxforai || xdeal || arunos || apipath && !manual ? <label>模型类型<input className={field} readOnly value={kindLabels[draft.kind]} /></label> : protocol ? <label>接入协议<input className={field} value={snumom && draft.kind==='image' ? 'snumom 图片 JSON · 按次' : protocol.label} readOnly /></label> : <label>生成类型<select className={field} value={draft.kind} disabled={Boolean(selected)}
                  onChange={event => {
                    const nextKind = event.target.value as ChannelModelDraft['kind'];
                    if (funai && nextKind !== 'text') return setFunAiKind(nextKind);
                    setDraft({ ...draft, kind: nextKind, ...(manual ? { limits: defaultRoutingLimits() } : {}) });
                    setResolutions(nextKind === 'image' ? (manual ? 'default' : '1K') : '');
                  }}><option value="video">视频</option><option value="image">图片</option>{!apipath && !hmstudio && !funai && <option value="text">文本</option>}</select></label>}
                {funai && <label>接入协议{funAiVideo ? <input className={field} readOnly value="异步视频 · /v1/videos" />
                  : <select className={field} value={draft.funai?.protocol} required onChange={event => {
                    const protocol = event.target.value === 'gemini' ? 'gemini' : 'images';
                    setDraft({ ...draft, funai: { protocol }, limits: { ...draft.limits, qualities: [] } });
                  }}>
                    <option value="images">OpenAI 异步图片 · /v1/videos</option>
                    <option value="gemini">Gemini 图片 · generateContent</option>
                  </select>}</label>}
                {funai && presetKind && (!selected || presetKind === draft.kind) &&
                  <div className="self-end"><button type="button" className={button} onClick={() => setFunAiKind(presetKind, true)}>填入该型号规格</button></div>}
              </div>
              {muye && <p className="v6k-field-help">牧野使用 OpenAI 兼容接口。新模型默认停用，请先核对画幅、时长、参考素材上限和本站售价。部分型号会额外收取参考视频时长费用。</p>}
              {image2pro && <p className="v6k-field-help">本站 ID、显示名称和上游均可编辑；模型类型由所选授权上游决定。跨类型保存后会停用，请核对本站计费后重新启用。</p>}
              {arunos && <p className="v6k-field-help">Arunos 同时支持 POST /v1/chat/completions（传 reasoning_effort）与 POST /v1/responses（传 reasoning.effort）。可按型号配置最大输出、看图权限、允许的推理强度及站内默认强度；新模型默认停用，请先设置本站百万 Token 售价后再启用。</p>}
              {arunos && (() => {
                const cfg = draft.arunos ?? arunosDefaultModelConfig(draft.upstreamModel);
                return <section className="v6k-section" aria-label="Arunos 文本与推理参数">
                  <div className="v6k-section-heading">
                    <h4>Arunos 文本与推理参数</h4>
                    <p>对外 API 未传推理强度时保持省略（遵循上游默认及 persistent reasoning）；站内对话与技能默认使用下方所选档位。</p>
                  </div>
                  <div className="v6k-spec-grid">
                    <label>最大输出 Tokens
                      <input className={field} type="number" min={1} max={ARUNOS_MAX_CONFIGURABLE_OUTPUT_TOKENS} step={1} required
                        value={cfg.maxOutputTokens}
                        onChange={event => setArunosConfig({ maxOutputTokens: Math.max(1, Number.parseInt(event.target.value, 10) || 1) })} />
                    </label>
                    <label>站内默认推理强度
                      <select className={field} value={cfg.defaultReasoningEffort || ''} disabled={!cfg.reasoningEfforts.length}
                        onChange={event => setArunosConfig({ defaultReasoningEffort: event.target.value as ArunosReasoningEffort | '' })}>
                        <option value="">跟随上游默认（不传该字段）</option>
                        {cfg.reasoningEfforts.map(effort => <option key={effort} value={effort}>{ARUNOS_REASONING_EFFORT_LABELS[effort]}</option>)}
                      </select>
                    </label>
                    <label className="self-end">
                      <input type="checkbox" checked={cfg.imageInput}
                        onChange={event => setArunosConfig({ imageInput: event.target.checked })} /> 支持网站对话看图（image_url）
                    </label>
                  </div>
                  <fieldset className="v6k-model-switches">
                    <legend>允许的推理强度（reasoning_effort / reasoning.effort）</legend>
                    {ARUNOS_GENERAL_REASONING_EFFORTS.map(effort => (
                      <label key={effort}>
                        <input type="checkbox" checked={cfg.reasoningEfforts.includes(effort)}
                          onChange={event => {
                            const nextEfforts = event.target.checked
                              ? ARUNOS_GENERAL_REASONING_EFFORTS.filter(item => item === effort || cfg.reasoningEfforts.includes(item))
                              : cfg.reasoningEfforts.filter(item => item !== effort);
                            setArunosConfig({ reasoningEfforts: nextEfforts });
                          }} />
                        {ARUNOS_REASONING_EFFORT_LABELS[effort]}
                      </label>
                    ))}
                  </fieldset>
                </section>;
              })()}
              {draft.kind === 'text' && <p className="v6k-field-help">支持 Chat Completions 多轮消息、流式、输出长度和采样参数；新模型默认停用，配置售价后在模型管理中启用。</p>}
              <div>
                {!manual && <button type="button" className={button} disabled={busy} onClick={() => void loadCatalog()}>{wanfeng ? '读取晚风公开型号' : '读取已授权的上游型号'}</button>}
                {(huss || wanfeng) && catalog?.some(e=>e.unavailableReason) && <details open className="v6k-field-help">
                  <summary>暂不可配置型号及具体原因（{catalog.filter(e=>e.unavailableReason).length}）</summary>
                  <ul>{catalog.filter(e=>e.unavailableReason).map(e=><li key={e.id}><strong>{e.id}</strong>：{e.unavailableReason}</li>)}</ul>
                </details>}
                {huss && <p className="v6k-field-help">展示当前 Key 的完整授权列表。视频参数读取实时统一能力目录；未返回可用能力的型号会标注原因。选择后自动填写规格；新模型默认停用，售价另行设置。已删除的本站模型不会被同步恢复。</p>}
                {upstreamLimits && <button type="button" className={button} disabled={busy} onClick={applyCatalogParameters}>应用最新参数</button>}
                {wanfeng && <p className="v6k-field-help">选择型号后自动填写参数。已映射的型号可应用最新参数后保存。实际可用型号取决于晚风 Key 的权限。</p>}
                {wanfeng && catalog && draft.upstreamModel && !catalogEntry && <p className="v6k-field-help" role="alert">晚风当前公开目录未列出此型号，原映射和售价已保留。</p>}
                {upstreamLimits && <p className="v6k-field-help">
                  上游当前参数　{durationText(upstreamLimits.duration)} 秒 · {upstreamLimits.resolutions.join(' / ')} · {upstreamLimits.ratios.join(' / ')} · 参考图 {upstreamLimits.minImages}–{upstreamLimits.maxImages} 张 · 视频最多 {upstreamLimits.maxVideos} 段 · 音频最多 {upstreamLimits.maxAudios} 段
                  {upstreamLimits.maxReferences !== undefined && ' · 素材合计最多 ' + upstreamLimits.maxReferences + ' 项'}
                </p>}
                {funai && <p className="v6k-field-help">本站 ID 不加 funai- 前缀。请按上游说明选择协议并填写规格，保存时不会校验上游授权。多个分辨率和比例用逗号分隔。
                  {funAiVideo ? '首尾帧计入参考图上限，不能与普通参考图混用。' : '支持 1K、2K、4K。'}</p>}
                {manual && !funai && <p className="v6k-field-help">填写上游原始型号，按模型说明填写规格。保存后使用渠道 API Key，新模型默认停用。</p>}
                {apipath && !manual && <p className="v6k-field-help">列出渠道 API Key 返回的全部型号。已核实的规格会自动填入，其余型号可选中后手填图片或视频规格。</p>}
                {catalog && !manual && <>
                  {!chooseFromCatalog && <datalist id="channel-model-catalog">{availableModels?.map(({ id }) => <option key={id} value={id} />)}</datalist>}
                  <p className="v6k-field-help" role="status">{availableModels?.length
                    ? wanfeng ? `晚风公开目录共 ${availableModels.length} 个型号。` : huss ? `已授权 ${availableModels.length} 个型号，其中 ${availableModels.filter(e=>!e.unavailableReason).length} 个具备可配置协议。` : `可选 ${availableModels.length} 个型号。请确认所选型号支持当前生成协议。` : wanfeng ? '公开目录里暂无可添加的型号。' : '授权目录里暂无可添加的型号。'}</p>
                </>}
              </div>
              {(image2pro || arunos) && upstreamPricing && <section className="v6k-section" aria-label="上游价格参考">
                <h4>上游价格参考（不修改本站售价）</h4>
                <dl>
                  {draft.kind === 'image' && <><dt>文生图价格</dt><dd>{upstreamPricing.textToImage === null ? '未公布' : upstreamPricing.textToImage}</dd>
                  <dt>图生图价格</dt><dd>{upstreamPricing.imageToImage === null ? '未公布' : upstreamPricing.imageToImage}</dd></>}
                  {draft.kind === 'video' && <><dt>视频价格</dt><dd>{upstreamPricing.video ?? '未公布'}</dd></>}
                  {draft.kind === 'text' && <><dt>文本请求价格</dt><dd>{upstreamPricing.textPerRequest ?? '未公布'}</dd></>}
                  <dt>计价单位</dt><dd>{upstreamPricing.unit}</dd>
                  <dt>查询时间</dt><dd>{upstreamPricing.checkedAt}</dd>
                  <dt>来源</dt><dd>{upstreamPricing.source}</dd>
                </dl>
                {upstreamPricing.note && <p>{upstreamPricing.note}</p>}
                <p>仅供上游成本参考，不是人民币或本站售价。未公布的价格不按零处理；未返回分辨率分档价格，不据此推断各档同价。</p>
              </section>}
              {image2pro && draft.kind === 'image' && catalog?.find(row => row.id === draft.upstreamModel)?.imageEvidence && <section className="v6k-section" aria-label="图片参数查询依据">
                <h4>图片参数查询依据</h4>
                <p>查询时间：{catalog.find(row => row.id === draft.upstreamModel)!.imageEvidence!.checkedAt}</p>
                <ul>{catalog.find(row => row.id === draft.upstreamModel)!.imageEvidence!.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>
                <p>新型号选择时自动填写；已有配置读取后不会覆盖，点击下方按钮才应用。保存后生效。</p>
                <button type="button" className={button} onClick={applyCatalogParameters}>填入查询参数</button>
              </section>}
              {draft.kind !== 'text' && <section className="v6k-section">
                <div className="v6k-section-heading"><h4>规格与素材</h4>
                  {image2pro && draft.kind === 'image' && <p>分辨率和比例可用逗号分隔多个选项，例如 1K,2K 和 1:1,16:9。目录未公布时可按模型说明配置；接口最多接收 16 张参考图，实际支持数量由模型决定。</p>}
                  {asyncVideo && <p>画幅与时长可从授权目录给出的选项中选择，分辨率由上游决定。</p>}</div>
                <div className="v6k-spec-grid">
                  {!asyncVideo && <label>{fixedImageResolution ? '固定分辨率' : '可选分辨率'}<input className={field} value={resolutions} required
                    readOnly={fixedImageResolution && !(manual && draft.upstreamModel === 'gpt-image-2-5-sunburst')} placeholder={draft.kind === 'image' ? '2K' : '例如 720p,1080p'}
                    onChange={event => setResolutions(event.target.value)} /></label>}
                  <label>可选比例<input className={field} value={ratios} placeholder="例如 16:9,9:16" required onChange={event => setRatios(event.target.value)} /></label>
                  <label>最多参考图<input className={field} type="number" min="0" value={draft.limits.maxImages}
                    max={funai ? (funAiVideo ? preset?.maxImages : draft.funai?.protocol === 'gemini' ? 14 : 16) : undefined}
                    onChange={event => setLimits({ maxImages: Number(event.target.value) })} /></label>
                  <label>最少参考图<input className={field} type="number" min="0" max={draft.limits.maxImages} value={draft.limits.minImages}
                    onChange={event => setLimits({ minImages: Number(event.target.value) })} /></label>
                  {(showMediaLimits || funAiVideo) && <>
                    {(!funAiVideo || Boolean(preset?.maxVideos || draft.limits.maxVideos)) && <label>最多参考视频<input className={field} type="number" min="0" max={funAiVideo ? preset?.maxVideos ?? 0 : 100}
                      value={draft.limits.maxVideos} onChange={event => setLimits({ maxVideos: Number(event.target.value) })} /></label>}
                    {(!funAiVideo || Boolean(preset?.maxAudios || draft.limits.maxAudios)) && <label>最多参考音频<input className={field} type="number" min="0" max={funAiVideo ? preset?.maxAudios ?? 0 : 100}
                      value={draft.limits.maxAudios} onChange={event => setLimits({ maxAudios: Number(event.target.value) })} /></label>}
                    <label>参考素材合计上限<input className={field} type="number" min="0" max="300" value={draft.limits.maxReferences ?? ''}
                      onChange={event => setLimits({ maxReferences: event.target.value ? Number(event.target.value) : undefined })} /></label>
                  </>}
                  {(funAiVideo || huss || wanfeng || image2pro || snumom && draft.kind === 'video' || (muye || maxforai || xdeal || hmstudio) && draft.kind === 'video' || apipath && (!manual || draft.kind === 'video')) && <>
                    <label><input type="checkbox" checked={draft.limits.firstFrame}
                      disabled={funAiVideo && preset?.firstFrame === false && !draft.limits.firstFrame}
                      onChange={event => setLimits({ firstFrame: event.target.checked, ...((snumom || funAiVideo) && !event.target.checked ? { lastFrame: false } : {}) })} />独立首帧</label>
                    <label><input type="checkbox" checked={draft.limits.lastFrame}
                      disabled={(snumom || funAiVideo) && !draft.limits.firstFrame || funAiVideo && preset?.lastFrame === false && !draft.limits.lastFrame}
                      onChange={event => setLimits({ lastFrame: event.target.checked })} />独立尾帧</label>
                  </>}
                  {draft.kind === 'image' && <label>最多输出图片<input className={field} type="number" min="1" max="4" value={draft.limits.maxOutputs} readOnly={apipath || snumom}
                    onChange={event => setLimits({ maxOutputs: Number(event.target.value) })} /></label>}
                </div>
                {funai && draft.funai?.protocol === 'images' && <fieldset className="v6k-model-switches">
                  <legend>可选质量档位</legend>
                  {['low', 'medium', 'high'].map(quality => <label key={quality}><input type="checkbox" checked={draft.limits.qualities.includes(quality)}
                    disabled={presetKind === 'image' && !preset?.qualities.includes(quality) && !draft.limits.qualities.includes(quality)}
                    onChange={event => setLimits({ qualities: event.target.checked ? [...draft.limits.qualities, quality] : draft.limits.qualities.filter(item => item !== quality) })} />
                    {quality}</label>)}
                </fieldset>}
                {snumom && draft.kind==='image' && <p>每次生成 1 张，按次计费。请在“关联型号与价格”设置售价后启用。</p>}
                {snumom && draft.kind==='video' && <fieldset><legend>snumom 同接口计费规则</legend>
                  <p>仅适用于 /v1/videos JSON 协议。按次/按秒不适用于 Token 计费型号。售价请到“关联型号与价格”单独设置；不会自动修改已有价格。</p>
                  <label>计费方式<select className={field} required value={draft.snumom?.billingType??''} onChange={e=>setDraft({...draft,snumom:{billingType:e.target.value as 'per_call'|'per_second',referenceVideoBilling:false}})}>
                    <option value="" disabled>请选择</option><option value="per_call">按次（每条视频）</option><option value="per_second">按秒（输出时长）</option>
                  </select></label>
                  <label><input type="checkbox" disabled={draft.snumom?.billingType!=='per_second'} checked={draft.snumom?.referenceVideoBilling??false}
                    onChange={e=>setDraft({...draft,snumom:{billingType:'per_second',referenceVideoBilling:e.target.checked}})}/>参考视频计费（逐段向上取 0.1 秒后加总；音频不计费）</label>
                  <label>默认秒数<input className={field} type="number" min="1" value={draft.limits.defaultSeconds??''}
                    onChange={e=>setLimits({defaultSeconds:e.target.value?Number(e.target.value):undefined})}/></label>
                </fieldset>}
                {draft.kind === 'video' && <div className="v6k-duration-toolbar">
                  {funAiVideo && <label>默认秒数<input className={field} type="number" min="1" placeholder="留空使用首个可选时长"
                    value={draft.limits.defaultSeconds ?? ''} onChange={event => setLimits({defaultSeconds: event.target.value ? Number(event.target.value) : undefined})} /></label>}
                  <label>时长规则<select className={field} value={draft.limits.duration.mode}
                    onChange={event => setLimits({ duration: { ...draft.limits.duration, mode: event.target.value as DurationRule['mode'] } })}>
                    <option value="range">连续范围</option><option value="options">指定秒数</option><option value="fixed">固定时长</option>
                  </select></label>
                  {draft.limits.duration.mode === 'options' ? <label>可选时长<input className={field} required value={seconds}
                    placeholder="例如 5,10,15" onChange={event => setSeconds(event.target.value)} /></label>
                    : <div className="v6k-duration-range">
                      {(draft.limits.duration.mode === 'fixed' ? ['min'] as const : ['min', 'max', 'step'] as const).map(key =>
                        <label key={key}>{draft.limits.duration.mode === 'fixed' ? '固定秒数' : ({ min: '最短秒数', max: '最长秒数', step: '秒数步长' })[key]}
                          <input className={field} type="number" min="1" required value={draft.limits.duration[key] || ''}
                            onChange={event => setLimits({ duration: { ...draft.limits.duration, [key]: Number(event.target.value) } })} />
                        </label>)}
                    </div>}
                </div>}
              </section>}
              {draft.kind !== 'text' && <div className="v6k-model-switches">
                <label><input type="checkbox" checked={draft.specificationEnabled ?? true}
                  onChange={event => setDraft({ ...draft, specificationEnabled: event.target.checked })} />启用规格</label>
                <label><input type="checkbox" checked={draft.routeEnabled ?? true}
                  onChange={event => setDraft({ ...draft, routeEnabled: event.target.checked })} />启用线路</label>
              </div>}
            </fieldset>
          </form> : selected ? <dl className="v6k-spec-grid text-sm">
            <div><dt>本站 API 模型 ID</dt><dd className="break-all">{selected.modelId}</dd></div>
            <div><dt>上游模型 ID</dt><dd className="break-all">{selected.upstreamModel}</dd></div>
            <div><dt>生成类型</dt><dd>{selected.capabilities.map(kind => kindLabels[kind] ?? kind).join('、') || '未登记'}</dd></div>
            {limits && <>
              <div><dt>分辨率</dt><dd>{limits.resolutions.join('、')}</dd></div>
              <div><dt>画面比例</dt><dd>{limits.ratios.join('、')}</dd></div>
              {selected.capabilities.includes('video') && duration && <div><dt>时长（秒）</dt><dd>{durationText(duration)}</dd></div>}
              <div><dt>参考素材上限</dt><dd>{limits.maxImages} 图 · {limits.maxVideos} 视频 · {limits.maxAudios} 音频</dd></div>
              {(limits.firstFrame || limits.lastFrame) && <div><dt>独立首尾帧</dt><dd>{[limits.firstFrame && '首帧', limits.lastFrame && '尾帧'].filter(Boolean).join('、')}</dd></div>}
            </>}
            {!limits && selected.arunos && <>
              <div><dt>最大输出 Tokens</dt><dd>{selected.arunos.maxOutputTokens.toLocaleString('en-US')}</dd></div>
              <div><dt>网站对话看图</dt><dd>{selected.arunos.imageInput ? '支持' : '不支持'}</dd></div>
              <div><dt>允许推理强度</dt><dd>{selected.arunos.reasoningEfforts.length ? selected.arunos.reasoningEfforts.join(' / ') : '未启用'}</dd></div>
              <div><dt>站内默认强度</dt><dd>{selected.arunos.defaultReasoningEffort || '跟随上游默认'}</dd></div>
            </>}
            {!limits && !selected.arunos && <div><dt>规格参数</dt><dd>当前型号没有单独登记的规格</dd></div>}
          </dl> : null}
          {draft && tab === '请求体样例' && <section className="v6k-section">
            <div className="v6k-section-heading"><h4>预览实际请求字段</h4><p>预览使用示例素材链接，无需提交生成任务。</p></div>
            {draft.kind !== 'text' && <div className="v6k-sample-grid">
              {draft.kind === 'video' && <label>样例时长<input className={field} type="number" min="1" value={sample.seconds ?? ''}
                onChange={event => { setPreview(null); setSample({ ...sample, seconds: event.target.value ? Number(event.target.value) : undefined }); }} /></label>}
              {(funai || muye || huss || image2pro || wanfeng || apipath) && draft.kind === 'video' && <>
                {draft.limits.firstFrame && <label><input type="checkbox" checked={sample.firstFrame??false} onChange={event=>{
                  setPreview(null);
                  setSample({ ...sample, firstFrame: event.target.checked, ...(funAiVideo && !event.target.checked ? { lastFrame: false } : {}) });
                }}/>样例首帧</label>}
                {draft.limits.lastFrame && <label><input type="checkbox" checked={sample.lastFrame??false} disabled={funAiVideo && !sample.firstFrame} onChange={event=>{setPreview(null);setSample({...sample,lastFrame:event.target.checked});}}/>样例尾帧</label>}
              </>}
              {(['ratio', 'resolution'] as const).map(key => <label key={key}>{key === 'ratio' ? '样例比例' : '样例分辨率'}
                <select className={field} value={sample[key] ?? ''} onChange={event => { setPreview(null); setSample({ ...sample, [key]: event.target.value || undefined }); }}>
                  <option value="">使用规格默认值</option>
                  {split(key === 'ratio' ? ratios : resolutions).map(value => <option key={value}>{value}</option>)}
                </select></label>)}
              {(['images', 'videos', 'audios'] as const).filter(key => key === 'images' || funAiVideo && (key === 'videos' ? draft.limits.maxVideos : draft.limits.maxAudios) > 0 || (draft.kind === 'video' && (muye || protocol?.multimedia) || huss || image2pro || apipath)).map(key =>
                <label key={key}>{{ images: '样例图片数', videos: '样例视频数', audios: '样例音频数' }[key]}
                  <input className={field} type="number" min="0" max="100" value={sample[key] ?? ''}
                    onChange={event => { setPreview(null); setSample({ ...sample, [key]: event.target.value ? Number(event.target.value) : undefined }); }} /></label>)}
            </div>}
            <button type="button" className={button} disabled={busy} onClick={() => void showPreview()}>生成请求体样例</button>
            {preview && <div className="v6k-code-panel"><div className="v6k-code-heading"><span>{preview.method}</span>{preview.path}</div>
              <pre>{preview.headers && JSON.stringify(preview.headers, null, 2) + '\n'}{JSON.stringify(preview.body, null, 2)}</pre></div>}
          </section>}
          {draft && tab === '线路配置 JSON' && <div className="v6k-code-panel"><pre>{JSON.stringify({ ...currentValues, channelId,
            specificationEnabled: draft.specificationEnabled ?? true, routeEnabled: draft.routeEnabled ?? true }, null, 2)}</pre></div>}
        </div>
        {data && <footer className="v6k-model-footer" style={{ flexWrap:'wrap', gap:8 }}>
          {selected?.custom && <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy || Boolean(dirty)} onClick={() => void removeModel('detach')}>解除关联</button>
            <button type="button" className={button} style={{color:'var(--v6k-danger, #c24135)'}} disabled={busy || Boolean(dirty)} onClick={() => void removeModel('delete')}>删除自定义模型</button>
          </div>}
          {draft && !selected && <p>{asyncVideo ? '新模型默认停用，添加后可设置售价并启用。' : '新模型默认停用。请按上游协议填写规格。'}</p>}
          {(!draft || selected) && <>
            <button type="button" className={button} disabled={busy || Boolean(dirty)} onClick={onManage}>关联模型与价格</button>
            {data.canSync && <button type="button" className={button + (draft ? '' : ' v6k-button-primary')} disabled={busy || Boolean(dirty)} onClick={() => void sync()}>
              {busy ? '正在同步…' : '同步已接入模型'}</button>}
          </>}
          {draft && <button type="submit" form="channel-model-form" className={button + ' v6k-button-primary'} disabled={busy || !dirty || tab !== '参数与媒体'}>
            {busy ? '正在处理…' : selected ? '保存配置' : manual ? '添加模型' : wanfeng ? '添加模型映射' : '校验授权并添加模型'}</button>}
        </footer>}
      </div>
    </div>
  </AdminDrawer>;
}
