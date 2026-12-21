import { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../stores/authStore';
import { loadWorkspace, saveWorkspace } from '../canvas/storage';
import { uid, type CanvasDocument, type Workspace } from '../canvas/model';
import CanvasStudio from '../canvas/CanvasStudio';
import { fetchCloudWorkspace, mergeUploadedMedia, reconcileWorkspace, saveCloudWorkspace } from '../canvas/sync';
import './CanvasPage.css';
import '../canvas/StudioDesign.css';
import '../canvas/WelcomeDesign.css';
import '../canvas/NodeDesign.css';
import '../canvas/EditorDesign.css';
import '../canvas/Storyboard.css';

export default function CanvasPage() {
  const user = useAuthStore(state => state.user);
  const isLoading = useAuthStore(state => state.isLoading);
  const isDark = typeof localStorage !== 'undefined' && localStorage.getItem('canvas-theme') !== 'light';
  if (isLoading) return <div className={`studio-loading ${isDark ? 'studio-dark' : ''}`} role="status">正在打开创作空间…</div>;
  const owner = user ? `user-${user.id}` : 'guest';
  return <CanvasWorkspace key={owner} owner={owner} />;
}
function CanvasWorkspace({ owner }: { owner: string; key?: string }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('已保存到此浏览器');
  const latest = useRef<Workspace | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const version = useRef(0);
  const [retry, setRetry] = useState(0);
  const syncing = useRef(false);
  const cloudController = useRef<AbortController | null>(null);
  const signedIn = owner !== 'guest';
  const flush = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    if (maxWaitTimer.current !== null) clearTimeout(maxWaitTimer.current);
    timer.current = null; maxWaitTimer.current = null;
    const viewPending = viewTimer.current !== null;
    if (viewTimer.current !== null) clearTimeout(viewTimer.current);
    viewTimer.current = null;
    if (!latest.current) return;
    if (!dirty.current && !latest.current.cloudPending) {
      // Saving only the viewport must not replace a cloud error with a synced status.
      if (viewPending) saveView(latest.current);
      return;
    }
    const savingVersion = version.current;
    const snapshot = latest.current;
    void saveWorkspace(owner, snapshot).then(async () => {
      if (version.current === savingVersion) {
        dirty.current = false;
        if (mounted.current) setStatus(signedIn ? latest.current?.cloudPending ? '本地已保存 · 正在同步…' : '已同步到账户' : '已保存到此浏览器');
      }
      if (!mounted.current || !signedIn || syncing.current || !latest.current?.cloudPending) return;
      syncing.current = true;
      const controller = new AbortController();
      cloudController.current = controller;
      const cloudSnapshot = latest.current;
      const cloudVersion = version.current;
      let acknowledged = false;
      let cloudSaved = false;
      try {
        const result = await saveCloudWorkspace(cloudSnapshot, controller.signal);
        const current = mergeUploadedMedia(latest.current!, cloudSnapshot, result.workspace);
        const pending = version.current !== cloudVersion;
        latest.current = { ...current, cloudRevision: result.revision, cloudPending: pending };
        cloudSaved = true;
        // Publish substitutions before waiting for disk, so further edits use durable URLs.
        if (mounted.current) setWorkspace(latest.current);
        const acknowledgementVersion = version.current;
        await saveWorkspace(owner, latest.current);
        if (version.current === acknowledgementVersion) dirty.current = false;
        acknowledged = true;
        if (mounted.current) setStatus(dirty.current ? '正在保存…' : latest.current.cloudPending ? '本地已保存 · 正在同步…' : '已同步到账户');
      } catch (error: any) {
        if (cloudSaved) {
          // The new revision/media references still need a durable local copy.
          dirty.current = true;
          if (mounted.current) setStatus(`本地保存失败 · ${error.message || '请重试或导出备份'}`);
        } else if (mounted.current) setStatus(`本地已保存 · ${error.message || '同步失败，请重试'}`);
      } finally {
        syncing.current = false;
        if (cloudController.current === controller) cloudController.current = null;
        // New edits can also arrive during the acknowledgement's local write.
        if (acknowledged && mounted.current && latest.current?.cloudPending) scheduleFlush();
      }
    }).catch(() => { if (mounted.current) setStatus('保存失败 · 请导出备份'); });
  };
  function scheduleFlush() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
    // Keep the trailing save while bounding how long uninterrupted edits stay only in memory.
    if (maxWaitTimer.current === null) maxWaitTimer.current = setTimeout(flush, 5000);
  }
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    setError('');
    loadWorkspace(owner).then(async data => {
      if (cancelled) return;
      let message = '已保存到此浏览器';
      if (signedIn) {
        try {
          data = reconcileWorkspace(data, await fetchCloudWorkspace());
          if (cancelled) return;
          await saveWorkspace(owner, data);
          message = data.cloudPending ? '本地已保存 · 等待同步' : '已同步到账户';
        } catch { message = '本地已保存 · 云端暂不可用，点击重试'; }
      }
      if (!cancelled) { latest.current = data; setWorkspace(data); setStatus(message); if (signedIn && data.cloudPending) flush(); }
    })
      .catch(() => { if (!cancelled) setError('暂时无法读取本地画布。请允许浏览器存储后重试，原有内容不会被覆盖。'); });
    const pagehide = () => flush();
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    const beforeunload = (event: BeforeUnloadEvent) => {
      if (dirty.current || viewTimer.current !== null) flush();
      if (dirty.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('pagehide', pagehide);
    window.addEventListener('online', pagehide);
    window.addEventListener('beforeunload', beforeunload);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      cancelled = true; mounted.current = false; cloudController.current?.abort(); flush();
      window.removeEventListener('online', pagehide); window.removeEventListener('pagehide', pagehide); window.removeEventListener('beforeunload', beforeunload); document.removeEventListener('visibilitychange', hidden);
    };
  }, [owner, retry]);
  const change = (next: Workspace) => {
    next = { ...next, cloudPending: signedIn };
    latest.current = next; dirty.current = true; version.current++;
    // Child cleanup can deliver a final animation-frame update after our cleanup.
    // Persist it now; a new debounce may never run after navigation.
    if (!mounted.current) { flush(); return; }
    setWorkspace(next); setStatus('正在保存…');
    scheduleFlush();
  };
  function saveView(snapshot: Workspace) {
    void saveWorkspace(owner, snapshot).catch(() => {
      if (mounted.current && latest.current === snapshot) setStatus('视角保存失败 · 请重试');
    });
  }
  const update = (doc: CanvasDocument) => {
    const current = latest.current;
    if (!current) return;
    const prev = current.projects.find(p => p.id === doc.id);
    const contentChanged = !prev || prev.nodes !== doc.nodes || prev.edges !== doc.edges || prev.sections !== doc.sections || prev.title !== doc.title || prev.drafts !== doc.drafts || prev.assetFolders !== doc.assetFolders;
    const next: Workspace = { ...current, projects: current.projects.map(p => p.id === doc.id ? doc : p) };
    if (!contentChanged) {
      latest.current = next;
      if (!mounted.current) { saveView(next); return; }
      if (viewTimer.current !== null) clearTimeout(viewTimer.current);
      viewTimer.current = setTimeout(() => { viewTimer.current = null; if (latest.current) saveView(latest.current); }, 800);
      return;
    }
    if (viewTimer.current !== null) { clearTimeout(viewTimer.current); viewTimer.current = null; }
    change(next);
  };
  const retrySave = () => {
    if (!latest.current) return;
    // A failed local acknowledgement needs only a local retry. New unsynced
    // edits already carry cloudPending; an explicit idle sync still contacts the cloud.
    if (signedIn && !dirty.current) latest.current = {...latest.current, cloudPending:true};
    dirty.current = true;
    flush();
  };
  const isDark = typeof localStorage !== 'undefined' && localStorage.getItem('canvas-theme') !== 'light';
  if (!workspace) return <main className={`studio-loading ${isDark ? 'studio-dark' : ''}`}><p role="status">{error || '正在打开创作空间…'}</p>{error && <button onClick={() => setRetry(n => n + 1)}>重新读取</button>}<a href="/">返回首页</a></main>;
  const doc = workspace.projects.find(p => p.id === workspace.activeId) ?? workspace.projects[0];
  return <CanvasStudio signedIn={signedIn} key={doc.id} initial={doc} projects={workspace.projects} status={status} onChange={update} onPersist={() => saveWorkspace(owner, latest.current!)} onSync={retrySave}
    onImportGuest={signedIn ? async () => {
      try {
        const guest = await loadWorkspace('guest');
        const projects = guest.projects.filter(p => p.nodes.length).map(p => ({ ...p, id: uid(), title: `${p.title}（访客导入）`, nodes: p.nodes.map(n => ({ ...n, job: undefined })) }));
        if (projects.length) change({ ...latest.current!, activeId: projects[0].id, projects: [...latest.current!.projects, ...projects] });
        else setStatus('此浏览器没有待导入的访客作品');
      } catch { setStatus('访客作品读取失败，请重试'); }
    } : undefined}
    onSwitch={id => { flush(); change({ ...latest.current!, activeId: id }); }}
    onCreate={project => { flush(); change({ ...latest.current!, activeId: project.id, projects: [...latest.current!.projects, project] }); }} />;
}
