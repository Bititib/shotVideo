import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, Download, FileArchive, Loader2, RefreshCw, SlidersHorizontal, Upload } from 'lucide-react';
import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import { compose, importWork, inspect, instruction, lock, mergePlans, numberLabel, split,
  type Input, type Part, type Work } from './deliveryEngine';
import './delivery.css';

type Props = { projectId: string; source: string; duration: number; input: Input };
type Draft = { work: Work; snapshot: string; index: number; max: string; cuts: string };
const seconds = (n: number) => Number(n.toFixed(3));
const time = (n: number) => numberLabel(Math.floor(n / 60)) + ':' + (n % 60).toFixed(3).padStart(6, '0').replace(/\.?0+$/, '');
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const filename = (i: number) => 'Part' + numberLabel(i + 1);
const progress = (work: Work) => JSON.stringify({ format: 'segment-project-v1', ...work });

function download(file: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function initialDraft(key: string): Draft | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!data) return null;
    const work = importWork([data.progress]);
    if (!work.parts[data.index]) return null;
    return { work, snapshot: data.snapshot, index: data.index, max: data.max, cuts: data.cuts };
  } catch { return null; }
}

function Reference({ source, part }: { source: string; part: Part }) {
  const [failed, setFailed] = useState(false);
  const { start, end } = part;
  return <>
    <video controls playsInline preload="metadata" aria-label="本段原片预览" src={source + '#t=' + start + ',' + end}
      onError={() => setFailed(true)}
      onLoadedMetadata={e => { e.currentTarget.currentTime = start; }}
      onPlay={e => {
        const video = e.currentTarget;
        if (video.currentTime < start || video.currentTime >= end - 0.01) video.currentTime = start;
      }}
      onSeeking={e => {
        const video = e.currentTarget;
        if (video.currentTime < start - 0.01 || video.currentTime > end + 0.01) video.currentTime = start;
      }}
      onTimeUpdate={e => {
        const video = e.currentTarget;
        if (!video.paused && video.currentTime >= end) video.pause();
      }}
    />
    {failed && <span role="alert">预览不可用，请检查原片或登录状态</span>}
  </>;
}

export function Delivery({ projectId, input, source, duration }: Props) {
  const key = 'reconstruction:delivery:v1:' + projectId;
  const snapshot = JSON.stringify(input);
  const current = useMemo(() => {
    try { return { work: split(mergePlans([JSON.parse(snapshot)])) }; }
    catch (e) { return { error: message(e) }; }
  }, [snapshot]);
  const [draft, setDraft] = useState<Draft | null>(() => initialDraft(key));
  const [settings, setSettings] = useState(false);
  const [max, setMax] = useState(draft?.max ?? '30');
  const [cuts, setCuts] = useState(draft?.cuts ?? '');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const list = useRef<HTMLElement>(null);
  const json = useRef<HTMLInputElement>(null);
  const txt = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const work = draft?.work ?? current.work;
  const parts = work?.parts;
  const index = draft?.index ?? 0;
  const part = parts?.[index];
  const checks = useMemo(() => parts?.map(inspect) ?? [], [parts]);
  const stale = draft && draft.snapshot !== snapshot;
  const mismatched = !!source && !!parts && Math.abs(parts.at(-1)!.end - duration) > 0.2;

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    const nav = list.current;
    const selected = nav?.querySelector('[aria-current]');
    if (!nav || !selected) return;
    const box = nav.getBoundingClientRect(), row = selected.getBoundingClientRect();
    if (row.left < box.left || row.right > box.right) nav.scrollLeft += row.left - box.left - 10;
    if (row.top < box.top || row.bottom > box.bottom) nav.scrollTop += row.top - box.top - 10;
  }, [index, parts?.length]);
  useEffect(() => {
    if (!draft) return;
    try {
      const { work, ...rest } = draft;
      sessionStorage.setItem(key, JSON.stringify({ ...rest, progress: { format: 'segment-project-v1', ...work } }));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }, [key, draft]);

  function update(next: Work, i = 0, replace = false, limit = '30', boundaries = '') {
    setDraft({
      work: next, index: i, snapshot: replace ? snapshot : draft?.snapshot ?? snapshot,
      max: replace ? limit : draft?.max ?? '30', cuts: replace ? boundaries : draft?.cuts ?? '',
    });
    if (replace) { setMax(limit); setCuts(boundaries); setSettings(false); }
    setNotice(''); setFailure(''); setTarget(null);
  }

  function change(p: Part) {
    update({ ...work!, parts: parts!.map((s, i) => i === index ? p : s) }, index);
    if (p.target === part?.target) setTarget(target);
  }

  async function run(label: string, action: () => Promise<void> | void) {
    setNotice(''); setFailure(''); setBusy(label);
    try { await action(); }
    catch (e) { setFailure(message(e)); }
    finally { setBusy(''); }
  }

  function replaceWork(next: Work, limit = '30', boundaries = '') {
    if (draft && !window.confirm('这会替换全部分段和手动修改。建议先下载进度，确定继续？')) return;
    update(next, 0, true, limit, boundaries);
  }

  async function load(files: File[], single = false) {
    if (!files.length) return;
    if (files.reduce((n, f) => n + f.size, 0) > 12 * 1024 * 1024) throw Error('导入文件合计不能超过 12 MB');
    if (single && part) {
      const text = await files[0].text();
      if (!text.trim()) throw Error('TXT 没有正文');
      if (window.confirm('用导入的 TXT 替换本段提示词？原锁定文案将保留。')) change({ ...part, text });
    } else {
      files.sort((a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true }));
      const data = await Promise.all(files.map(async f => JSON.parse((await f.text()).replace(/^\uFEFF/, ''))));
      replaceWork(importWork(data, source ? duration : undefined));
    }
  }

  const picker = <input hidden ref={json} multiple type="file" accept=".json" aria-label="选择分镜或进度文件"
    onChange={e => {
      const files = Array.from<File>(e.currentTarget.files || []); e.target.value = '';
      void run('导入', () => load(files));
    }} />;
  if (!work || !part || !parts) return <div className="delivery">
    {picker}<p role="alert">{failure || current.error}</p>
    <button type="button" onClick={() => json.current?.click()}>导入 JSON</button>
  </div>;

  const check = checks[index];
  const invalid = checks.findIndex(c => c.errors.length);
  const flagged = checks.filter(c => c.errors.length || c.warnings.length).length;
  const total = seconds(parts.reduce((n, p) => n + p.target, 0));
  const name = filename(index);
  const reflow = () => {
    if (!work.plan) return;
    const next = compose(work.plan, { ...part, target: seconds(Number(target || part.target)) }, index);
    const original = compose(work.plan, part, index).text;
    if ((original !== part.text || original !== part.baseline) &&
        !window.confirm('重排将按分镜重建本段，覆盖手动修改和已锁定文案。确定继续？')) return;
    change(next);
  };
  async function clip() {
    const session = getAuthSession();
    controller.current = new AbortController();
    const url = '/demo/projects/' + encodeURIComponent(projectId) + '/reference-part?start=' + part!.start.toFixed(6) + '&end=' + part!.end.toFixed(6);
    const response = await fetch(url, {
      signal: controller.current.signal,
      headers: session.token ? { Authorization: 'Bearer ' + session.token } : {},
    });
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '原片下载失败，请检查登录状态');
    if (!response.headers.get('content-type')?.startsWith('video/mp4')) throw Error('未收到 MP4，请重新登录后再试');
    const blob = await response.blob();
    if (isCurrentAuthSession(session) && !controller.current.signal.aborted) download(blob, name + '.mp4');
  }
  async function archive() {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    parts!.forEach((p, i) => zip.file(filename(i) + '.txt', '\uFEFF' + p.text));
    zip.file('segments.json', progress(work!));
    download(await zip.generateAsync({ type: 'blob' }), '分段提示词.zip');
  }
  async function copy(text: string) {
    if (!navigator.clipboard) throw Error('浏览器不支持复制，请在 HTTPS 页面使用或手动复制正文');
    await navigator.clipboard.writeText(text);
    setNotice('已复制到剪贴板');
  }

  return <div className="delivery">
    {picker}
    <input hidden ref={txt} type="file" accept=".txt" aria-label="选择本段 TXT"
      onChange={e => {
        const files = Array.from<File>(e.currentTarget.files || []); e.target.value = '';
        void run('导入', () => load(files, true));
      }} />
    <div className="dl-row dl-head">
      <div className="dl-grow">
        <strong>{parts.length} 段 · 目标 {total} 秒</strong>
        <span className="dl-meta">{flagged ? flagged + ' 段待核' : '全部校验通过'} · {saveFailed ? '未暂存' : draft ? '本标签页暂存' : '按完整镜头分段'}</span>
      </div>
      <button type="button" aria-expanded={settings} onClick={() => setSettings(!settings)}><SlidersHorizontal />分段设置</button>
      <button type="button" disabled={!!busy} onClick={() => json.current?.click()}><Upload />导入 JSON</button>
      <button type="button" onClick={() => download(new Blob([progress(work)], { type: 'application/json' }), 'segments.json')}>下载进度</button>
      <button type="button" disabled={!!busy || invalid >= 0} onClick={() => void run('打包', archive)}><FileArchive />全部 TXT 打包</button>
    </div>
    {failure && <p role="alert">{failure}</p>}
    {settings && <div className="dl-settings">
      <div className="dl-row">
        <label>每段参考秒数 <input type="number" min="0.1" max="600" step="0.1" disabled={!!cuts.trim()}
          value={max} onChange={e => setMax(e.target.value)} /></label>
        <label>指定结束镜序 <input type="text" placeholder="如 16,27,36" value={cuts} onChange={e => setCuts(e.target.value)} /></label>
        <button type="button" disabled={!!busy || !work.plan} onClick={() => void run('', () => {
          if (!work.plan) return;
          const limit = cuts.trim() ? '30' : max;
          const next = split(work.plan, Number(limit), cuts);
          if (!draft || window.confirm('重新分段将覆盖当前编辑，确定继续？')) {
            update(next, 0, false); setDraft(d => d && { ...d, max: limit, cuts }); setSettings(false);
          }
        })}>重新分段</button>
        <button type="button" disabled={!!busy || !current.work} onClick={() => replaceWork(current.work!)}><RefreshCw />读取当前分镜表</button>
      </div>
      <p>填写结束镜序后按指定位置分段，末段自动补齐。可导入进度，或按文件名顺序合并连续的拉片 JSON。分段编辑不改动剧本。</p>
    </div>}
    {stale && <div className="dl-row dl-warn">当前分镜已变化，已保留暂存稿。
      <button type="button" disabled={!current.work || !!busy} onClick={() => replaceWork(current.work!)}>按最新分镜重建</button></div>}
    {mismatched && <p role="alert">时长与原片不符，已暂停原片预览和截取。</p>}
    {saveFailed && <p role="alert">暂存空间不足或不可用，离开前请下载进度。</p>}
    <div className={'dl-grid' + (!source || mismatched ? ' dl-text-only' : '')}>
      <nav ref={list} aria-label="交付片段">
        {parts.map((p, i) => {
          const review = checks[i].errors.length || checks[i].warnings.length;
          return <button type="button" key={i} disabled={!!busy} aria-current={i === index ? 'true' : undefined}
            onClick={() => update(work, i)}>
            <span className="dl-number">{numberLabel(i + 1)}</span>
            <span className="dl-item"><b>{p.title}</b><small>{p.last ? 'S' + numberLabel(p.first) + (p.first === p.last ? '' : '–S' + numberLabel(p.last)) + ' · ' : ''}{p.target} 秒</small></span>
            {!!review && <AlertCircle aria-label="待核" />}
          </button>;
        })}
      </nav>
      {source && !mismatched && <div className="dl-source">
        <b>原片 · {seconds(part.end - part.start)} 秒</b>
        <React.Fragment key={source + part.start + '-' + part.end}><Reference source={source} part={part} /></React.Fragment>
        <span>{time(part.start)} – {time(part.end)}</span>
        <button type="button" disabled={!!busy} onClick={() => void run('截取', clip)}>
          {busy === '截取' ? <><Loader2 className="spin" />正在截取</> : <><Download />下载原片 MP4</>}
        </button>
      </div>}
      <div className="dl-editor">
        <div className="dl-row">
          <strong className="dl-grow">第 {numberLabel(index + 1)} 段 · {check.count} 镜</strong>
          {work.plan && <>
            <label>生成秒数 <input type="number" min="0.034" max="600" step="0.1" value={target ?? part.target}
              onChange={e => setTarget(e.target.value)} /></label>
            <button type="button" disabled={!!busy || !target || Number(target) === part.target} onClick={() => void run('', reflow)}>按秒数重排</button>
          </>}
        </div>
        <textarea key={index} aria-label="本段提示词" spellCheck={false} value={part.text} readOnly={!!busy}
          onChange={e => change({ ...part, text: e.target.value })} />
        <div className="dl-row">
          <span role="status" className={check.errors.length || check.warnings.length ? 'dl-warn' : 'dl-ok'}>
            {check.errors.length || check.warnings.length ? <><AlertCircle />{[...check.errors, ...check.warnings].join(' · ')}</>
              : <><CheckCircle2 />时间码与锁定文案一致</>}
          </span>
          {invalid >= 0 && invalid !== index && <button type="button" disabled={!!busy} onClick={() => update(work, invalid)}>检查第 {invalid + 1} 段</button>}
        </div>
        <details key={'lines' + index}>
          <summary>核对锁定文案（{part.lines.length}）与恢复原稿</summary>
          <p>{part.lines.join('\n') || '未提取到中文双引号内的文案。'}</p>
          <div className="dl-row">
            <button type="button" disabled={!!busy || part.text === part.baseline}
              onClick={() => { if (window.confirm('恢复到上次锁定的正文？')) change({ ...part, text: part.baseline }); }}>恢复本段原稿</button>
            <button type="button" disabled={!!busy || !part.text.trim() || part.text === part.baseline}
              onClick={() => { if (window.confirm('将当前正文和中文双引号内的文案锁定为新原稿？')) change(lock(part)); }}>确认新文案</button>
          </div>
        </details>
        <div className="dl-row">
          <button type="button" disabled={!!busy} onClick={() => txt.current?.click()}>导入本段 TXT</button>
          <button type="button" disabled={!!busy} onClick={() => void run('', () => copy(instruction(part, parts[index + 1])))}>复制精修指令</button>
          <button type="button" disabled={!!busy} onClick={() => void run('', () => copy(part.text))}><Copy />复制提示词</button>
          <button type="button" className="dl-primary" disabled={!!check.errors.length || !!busy}
            onClick={() => download(new Blob(['\uFEFF', part.text], { type: 'text/plain;charset=utf-8' }), name + '.txt')}><Download />导出 TXT</button>
        </div>
        <span role="status">{busy ? '正在' + busy + '…' : notice}</span>
      </div>
    </div>
  </div>;
}
