import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowUp, Check, CircleCheck, History, Loader2, Plus, RefreshCw, Sparkles, SquarePen, Video, X } from 'lucide-react';
import type { ChatModel } from '../../../shared/websiteChat';
import { useAuthStore } from '../stores/authStore';
import { chatApi } from '../api/chat';
import type { CanvasDocument } from './model';
import { recoverStoryboard, requestStoryboard, type StoryboardAsset, type StoryboardRequest } from './storyboardAI';
import { storyboardSourceHashes, restoreStoryboardSources, storyboardContext, type StoryboardPlan } from './storyboardPlan';

export interface AssistantActions {
  close: () => void;
  batch: () => void;
  add: (plan: StoryboardPlan) => void;
}
type Props = {
  key?: string | number;
  visible: boolean;
  nodeCount: number;
  migration: RefObject<((changed: Map<string, string>) => void) | null>;
  documentRef: RefObject<CanvasDocument>;
  selection: string[];
  title?: string;
  actions: RefObject<AssistantActions>;
};
type Receipt = Pick<StoryboardRequest, 'requestId' | 'conversationId' | 'assets'> & { anchorId?: string; sourceHashes?: Record<string,string> };
type Review = { input: StoryboardRequest; context: StoryboardPlan['context'] };
const message = (error: unknown) => error instanceof Error ? error.message : '未收到分镜结果，请在对话历史核对原请求。';

function readReceipt(key: string): Receipt | undefined {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (data?.requestId && data.conversationId && Array.isArray(data.assets)) return data;
  } catch { /* Private browsing can disable session storage. */ }
}

function ShotList({plan, insert, added}: {plan: StoryboardPlan; insert: () => void; added: boolean}) {
  const byId = new Map(plan.context.assets.map(a => [a.id, a]));
  return <div className="story-list">
    <div className="story-row"><strong>分镜草稿</strong><small>{plan.shots.length} 个镜头 · 共 {plan.shots.reduce((n, s) => n + s.seconds, 0)} 秒</small></div>
    {plan.shots.map((shot, i) => {
      const assets = shot.assetIds.map(id => byId.get(id)).filter((a): a is StoryboardAsset => !!a);
      const image = assets.find(a => a.kind === 'image');
      return <details key={i}>
        <summary>
          {image ? <img src={plan.context.sources.get(image.id)} alt={image.title} loading="lazy" decoding="async"/> : <Video size={21}/>}
          <span><b>{String(i + 1).padStart(2, '0')}　{shot.title}</b><small>{shot.seconds} 秒 · {assets.length ? assets.map(a => a.title).join('、') : '文生视频'}</small></span>
        </summary>
        <p>{shot.prompt}</p>
      </details>;
    })}
    <button className="story-add" disabled={added} onClick={insert}>
      {added ? <><Check size={17}/>已添加到画布</> : <><Plus size={17}/>添加 {plan.shots.length} 个草稿到画布</>}
    </button>
    <small>只添加可编辑节点，不提交视频生成，不额外扣费。</small>
  </div>;
}

// Selection and explicit actions are the only bridge to the canvas. Streaming and typing
// never update document state or re-render the viewport.
export default memo(function StoryboardAssistant(props: Props) {
  const account = useAuthStore(s => s.user?.id);
  return <AssistantSession key={account ?? 'guest'} {...props}/>;
});

function AssistantSession({visible, documentRef, selection, title, actions, migration}: Props) {
  const userId = useAuthStore(s => s.user?.id);
  const openLogin = useAuthStore(s => s.openLoginModal);
  const key = 'canvas-story:' + userId + ':' + documentRef.current.id;
  const [receipt, setReceipt] = useState<Receipt | undefined>(() => readReceipt(key));
  const [models, setModels] = useState<ChatModel[]>([]);
  const [model, setModel] = useState('');
  const [reload, setReload] = useState(0);
  const [modelError, setModelError] = useState('');
  const [idea, setIdea] = useState('');
  const [sent, setSent] = useState('');
  const [review, setReview] = useState<Review>();
  const [plan, setPlan] = useState<StoryboardPlan>();
  const [cost, setCost] = useState<number>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const added = !!plan && documentRef.current.nodes.some(n => n.storyboardId === plan.requestId);
  const inFlight = useRef<AbortController | null>(null);
  const receiptContext = useRef<StoryboardPlan['context'] | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => () => inFlight.current?.abort(), []);
  // Only follow storage migrations acknowledged by the workspace, not arbitrary replacements.
  useEffect(() => {
    migration.current = changes => {
      for (const context of new Set([review?.context, plan?.context, receiptContext.current])) {
        if (!context) continue;
        let changed = false;
        for (const [id, old] of context.sources) {
          const stored = changes.get(old);
          if (stored) { context.sources.set(id, stored); changed = true; }
        }
        if (changed && receipt && context === receiptContext.current) {
          void storyboardSourceHashes(context).then(sourceHashes => {
            if (readReceipt(key)?.requestId === receipt.requestId) {
              sessionStorage.setItem(key, JSON.stringify({...receipt, sourceHashes}));
            }
          }).catch(() => { /* Recovery still validates all persisted hashes. */ });
        }
      }
    };
    return () => { migration.current = null; };
  }, [migration, review, plan, receipt, key]);

  useEffect(() => {
    if (!userId || !visible || models.length) return;
    const c = new AbortController();
    setModelError('');
    const timer = setTimeout(() => { c.abort(); setModelError('对话模型加载超时'); }, 15000);
    void chatApi.models(c.signal).then(list => {
      if (c.signal.aborted) return;
      if (!list.length) setModelError('当前账号没有可用的对话模型。');
      setModels(list);
      setModel(list[0]?.id || '');
    }).catch(e => { if (!c.signal.aborted) setModelError(message(e)); }).finally(() => clearTimeout(timer));
    return () => { c.abort(); clearTimeout(timer); };
  }, [userId, visible, reload, models.length]);
  useEffect(() => {
    if (visible && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [working, visible, plan, error, review]);

  const prepare = () => {
    if (!userId) { openLogin(); return; }
    if (!model || !idea.trim() || inFlight.current) return;
    setError('');
    try {
      const context = storyboardContext(documentRef.current, selection);
      if (!crypto.randomUUID) throw new Error('请在 HTTPS 下使用 AI 分镜。');
      if ((context.current?.prompt.length || 0) > 20000) throw new Error('当前镜头的提示词超过 20000 字，请精简或取消选中。');
      const input = { model, idea: idea.trim(), conversationId: crypto.randomUUID(), requestId: crypto.randomUUID(),
        current: context.current, assets: context.assets };
      setReview({ input, context });
    } catch (e) { setError(message(e)); }
  };
  const run = async (pending?: Review) => {
    if (inFlight.current || (!pending && !receipt) || !userId) return;
    const c = new AbortController();
    inFlight.current = c;
    setError(''); setWorking(true); setReview(undefined);
    try {
      const original = pending?.input ?? receipt!;
      const { requestId, conversationId, assets } = original;
      const context = pending?.context ?? receiptContext.current ?? {
        projectId: documentRef.current.id, assets, anchorId: receipt?.anchorId,
        sources: await restoreStoryboardSources(documentRef.current, receipt!),
      };
      if (pending) {
        receiptContext.current = context;
        const sourceHashes = await storyboardSourceHashes(context);
        if (c.signal.aborted) return;
        const record: Receipt = { requestId, conversationId, assets, anchorId: context.anchorId, sourceHashes };
        try { sessionStorage.setItem(key, JSON.stringify(record)); }
        catch { throw new Error('无法保存分镜查询编号，请允许会话存储后再发送。'); }
        setReceipt(record);
        setSent(pending.input.idea); setIdea(''); setPlan(undefined);
      }
      if (c.signal.aborted) return;
      if (useAuthStore.getState().user?.id !== userId) return;
      const result = pending ? await requestStoryboard(pending.input, c.signal)
        : await recoverStoryboard({requestId, conversationId, assets}, c.signal);
      if (c.signal.aborted) return;
      setPlan({requestId, context, shots: result.shots});
      setCost(result.cost);

    } catch (e) {
      if (!c.signal.aborted) {
        setError(message(e));
        if (pending) setIdea(pending.input.idea);
      }
    } finally {
      if (!c.signal.aborted) { inFlight.current = null; setWorking(false); }
    }
  };

  if (!visible) return null;
  const currentLabel = title || (selection.length ? '已选 ' + selection.length + ' 个节点' : '当前画布');
  const selectIdea = (s: string) => { setIdea(s); input.current?.focus(); };
  return <aside className="story-panel" aria-label="AI 分镜助手" data-canvas-ui onKeyDown={e => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) review ? setReview(undefined) : actions.current.close();
    e.stopPropagation();
  }}>
    <header><Sparkles size={20}/><h2>AI 助手</h2>
      <a href="/app/chat" target="_blank" rel="noreferrer" title="打开对话历史" aria-label="打开对话历史"><History size={18}/></a>
      <button title="新分镜" aria-label="新分镜" disabled={working} onClick={() => {setReview(undefined); setPlan(undefined); setIdea(''); setSent(''); setError('');}}><SquarePen size={17}/></button>
      <button aria-label="关闭 AI 助手" onClick={actions.current.close}><X size={19}/></button>
    </header>
    <div className="story-feed" ref={feed}>
      {sent && <div className="story-sent">{sent}</div>}
      <strong className="story-agent"><Sparkles size={18}/>灵序助手</strong>
      {working ? <p role="status"><Loader2 className="studio-spin" size={17}/> 正在获取分镜草稿…</p> : plan ? <>
        <p><CircleCheck size={16}/>已整理 {plan.shots.length} 个镜头，点开可查看提示词。{cost != null && <>本次对话 ¥{cost}</>}</p>
        <ShotList plan={plan} added={added} insert={() => {
          try { actions.current.add(plan); setError(''); }
          catch (e) { setError(message(e)); }
        }}/>
      </> : <><p>描述一段故事，或选中镜头继续写。我会根据提示词和画布中的素材名称规划镜头、匹配参考素材。</p>
        <p>先检查每一镜的提示词、素材和时长，再把草稿添加到画布。</p></>}
      {error && <p role="alert">{error}</p>}
      {receipt && !working && (!plan || receipt.requestId !== plan.requestId || error) && !review &&
        <button className="story-recover" onClick={() => void run()}><RefreshCw size={14}/>读取上次分镜结果（不重发）</button>}
    </div>
    {review ? <section className="story-review" aria-label="确认分镜费用">
      <strong>确认使用 {review.input.model} 规划分镜？</strong>
      {review.input.current && <p>参考内容 · {review.input.current.title}</p>}
      <p>将发送需求、{review.input.current ? '选中的镜头及相关文字、' : ''}{review.context.assets.length} 项素材的名称和类型。优先选择已关联和选中的素材，最多 100 项。不会上传图片、视频或音频文件。</p>
      <p>按站内对话模型计费，回复将保存到对话历史。此操作不会生成视频。</p>
      <div className="story-row"><button onClick={() => setReview(undefined)}>返回编辑</button>
      <button className="story-primary" onClick={() => void run(review)}>确认发送并计费</button></div>
    </section> : <>
      {!working && <div className="story-ideas">
        <button onClick={() => selectIdea('延续当前镜头，再写两个分镜，保持人物和色调一致。')}>续写两镜</button>
        <button onClick={() => selectIdea('将下面的剧本拆成分镜，写出景别和运镜，匹配人物、场景和音频。\n')}>剧本拆镜</button>
        <button onClick={actions.current.batch}>按行建草稿</button>
      </div>}
      <div className="story-ask">
        <div className="story-context" title={currentLabel}><Video size={15}/><span>{currentLabel}</span></div>
        <textarea ref={input} maxLength={20000} value={idea} disabled={working} onChange={e => setIdea(e.target.value)}
          placeholder="描述分镜需求，或粘贴剧本…" aria-label="分镜需求"/>
        <div className="story-row">
        {userId ? <><select aria-label="分镜对话模型" value={model} disabled={working || !models.length} onChange={e => setModel(e.target.value)}>
          {!models.length && <option value="">{modelError ? '暂无模型' : '读取模型中…'}</option>}
          {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select><button className="story-send" aria-label="预览分镜请求" disabled={!idea.trim() || !model || working} onClick={prepare}><ArrowUp size={19}/></button></>
          : <button className="story-primary" onClick={prepare}>登录后使用 AI 分镜</button>}
        </div>
        {modelError && <div role="alert">{modelError} <button onClick={() => setReload(i => i + 1)}>重试</button></div>}
      </div>
      {userId && <small>AI 规划按对话模型计费，发送前需确认。</small>}
    </>}
  </aside>;
}
