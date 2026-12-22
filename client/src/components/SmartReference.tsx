import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, LoaderCircle, Sparkles, X } from 'lucide-react';
import { MEDIA_REFERENCE_LABELS as labels } from '../../../shared/mediaReferences';
import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import type { CanvasDocument } from '../canvas/model';
import { useAuthStore } from '../stores/authStore';
import { useSmartReferenceAuto } from '../hooks/useSmartReferenceAuto';
import type { SmartLibrary } from '../utils/smartAssetLibrary';
import { matchAssets, prepareSelection, projectAssets, selectionError, type SmartAsset, type SmartLimits, type SmartPlan, type SmartReferenceResult } from '../utils/smartReferences';
import { mediaPreviewUrl } from '../utils/mediaPreview';
import { ImageThumbnail } from './MediaPreview';
import './SmartReference.css';

export type { SmartAsset, SmartLimits, SmartReferenceResult };
type Props = {
  prompt: string;
  current: SmartAsset[];
  limits: SmartLimits;
  modelId?: string;
  paused?: boolean;
  document?: CanvasDocument;
  projects?: CanvasDocument[];
  excludeNodeId?: string;
  accept?: (asset: SmartAsset) => boolean;
  disabled?: boolean;
  compact?: boolean;
  inlineNotice?: boolean;
  className?: string;
  draftKey?: string;
  /** Optional edit counter. A history restore is not a new edit. */
  autoEditKey?: string | number;
  fastEdit?: boolean;
  /** A user attached named files or connected an existing canvas node. */
  attachmentEditKey?: string | number;
  onPendingChange?: (pending:boolean) => void;
  /** Flush a pending scan on submit. Only a current, unchanged draft can continue. */
  beforeSubmitRef?: MutableRefObject<(() => Promise<boolean>) | null>;
  onApply: (result: SmartReferenceResult) => void | Promise<void>;
};
type Preview = {
  plan: SmartPlan;
  choices: (SmartAsset | null | undefined)[];
  isCurrent: () => boolean;
  warning: string;
};

type Session = ReturnType<typeof getAuthSession>;
type LibraryLoad = {owner?:number; session:Session; promise:Promise<SmartLibrary>};
let sharedLoad: LibraryLoad | undefined;

// The workspace request already times out after 8s. A blocked IndexedDB open
// also needs a bound, especially while a quick submit awaits the catalog.
async function withLibraryTimeout(load:Promise<SmartLibrary>):Promise<SmartLibrary> {
  let timer:ReturnType<typeof setTimeout> | undefined;
  const timeout=new Promise<SmartLibrary>(resolve=>{
    timer=setTimeout(()=>resolve({entries:[],warning:'素材库读取超时'}),9000);
  });
  try { return await Promise.race([load,timeout]); }
  finally { clearTimeout(timer); }
}

async function readLibrary(owner:number|undefined, session:Session, automatic:boolean) {
  // Simultaneous batch groups read the same library once. Never reuse data for
  // a different account or attach an explicit refresh to a background request.
  if (automatic && sharedLoad && sharedLoad.owner === owner && isCurrentAuthSession(sharedLoad.session)) return sharedLoad.promise;
  const promise = withLibraryTimeout(import('../utils/smartAssetLibrary').then(({ loadSmartLibrary }) => {
    if (!isCurrentAuthSession(session)) throw new Error('账号已切换，请重新匹配');
    return loadSmartLibrary(owner, !!session.token);
  }));
  if (automatic) sharedLoad = {owner,session,promise};
  try { return await promise; }
  finally { if (sharedLoad?.promise === promise) sharedLoad = undefined; }
}

function sameDraft(a: Props,b: Props) {
  return a.prompt===b.prompt && a.modelId===b.modelId && a.excludeNodeId===b.excludeNodeId && a.document?.id===b.document?.id
    && a.draftKey===b.draftKey && a.autoEditKey===b.autoEditKey && a.attachmentEditKey===b.attachmentEditKey
    && a.current.length===b.current.length && a.current.every((item,i)=>{
      const other = b.current[i];
      return item.id===other.id && item.src===other.src && item.kind===other.kind && item.title===other.title && item.label===other.label;
    }) && (['image','video','audio','total'] as const).every(key=>a.limits[key]===b.limits[key]);
}

function Picker({preview, busy, dark, message, close, choose, confirm, confirmSelected}: {
  preview:Preview; busy:boolean; dark:boolean; message:string; close:()=>void;
  choose:(index:number,asset:SmartAsset|null)=>void; confirm:()=>void; confirmSelected:()=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(()=>{
    const el=dialog.current!;
    if (typeof el.showModal==='function') el.showModal(); else el.setAttribute('open','');
    return ()=>el.close?.();
  },[]);
  const {plan,choices} = preview;
  const unresolved=choices.filter(c=>c===undefined).length;
  const chosen=choices.filter(Boolean).length;
  return createPortal(<dialog ref={dialog} aria-labelledby={title} className={'smart-ref-overlay'+(dark?' is-dark':'')}
    data-canvas-ui onCancel={e=>{e.preventDefault();if(!busy)close();}}
    onKeyDown={e=>e.stopPropagation()} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();if(e.target===dialog.current&&!busy)close();}}>
    <section className="smart-ref-sheet">
      <header><div><h2 id={title}>确认引用素材</h2><p>已选 {chosen} 项{unresolved>0?' · '+unresolved+' 项重名待选择':''}</p></div>
        <button type="button" aria-label="关闭智能引用" onClick={close} disabled={busy}><X size={18}/></button></header>
      <div className="smart-ref-choices">
        {plan.groups.map((group,i)=><fieldset key={i} disabled={busy}>
          <legend>{group.title} <small>{labels[group.kind]}{group.candidates.length>1?' · 请选择一项':''}</small></legend>
          <div className="smart-ref-grid">{group.candidates.map((item,index)=><div key={index} className="smart-ref-item" data-selected={choices[i]===item}>
            {item.kind==='video' && <video controls playsInline preload="none" poster={mediaPreviewUrl(item.src,'poster')} src={item.src}/>}
            {item.kind==='audio' && <audio controls preload="none" src={item.src}/>}
            <button type="button" aria-pressed={choices[i]===item} onClick={()=>choose(i,choices[i]===item?null:item)}>
              {item.kind==='image' && <ImageThumbnail src={item.src} loading={i<2&&index<3?'eager':'lazy'} alt=""/>}
              <span>{item.title}<small>{plan.current.includes(item)?'已添加':item.projectTitle || '素材库'}</small></span>
              <i>{choices[i]===item && <Check size={14}/>}</i>
            </button>
          </div>)}</div>
          {group.candidates.length>1 && <button type="button" className="smart-ref-skip" aria-pressed={choices[i]===null} onClick={()=>choose(i,null)}>跳过此项</button>}
        </fieldset>)}
      </div>
      {preview.warning && <p className="smart-ref-hint">{preview.warning}</p>}
      {message && <p role="alert" className="smart-ref-warning">{message}</p>}
      <footer><button type="button" onClick={close} disabled={busy}>取消</button>
        {chosen > 0 && unresolved > 0 && !message && (
          <button type="button" onClick={confirmSelected} disabled={busy}>仅引用已选 ({chosen})</button>
        )}
        <button type="button" onClick={confirm} disabled={busy||!chosen||!!unresolved||!!message}>{busy?'引用中…':'确认引用'}</button></footer>
    </section>
  </dialog>, document.body);
}

export default function SmartReference(props:Props) {
  const owner=useAuthStore(state=>state.user?.id);
  const [auto,setAuto]=useSmartReferenceAuto(owner);
  const [phase,setPhase]=useState<'auto'|'manual'|'apply'>();
  const busy=!!phase;
  const [notice,setNotice]=useState('');
  const [preview,setPreview]=useState<Preview>();
  const [pending,setPending]=useState(false);
  const root=useRef<HTMLSpanElement>(null);
  const live=useRef(true);
  const working=useRef(false);
  const latest=useRef(props);
  const last=useRef({owner,props,auto});
  const revision=useRef(0);
  const enableHere=useRef(false);
  const deferred=useRef(false);
  const attachmentsOnly=useRef(false);
  const scheduled=useRef<(() => void) | null>(null);
  const library=useRef<{owner?:number; board?:string; time:number; session:Session; data:SmartLibrary} | undefined>(undefined);
  const ownerRef=useRef(owner);
  const autoRef=useRef(auto);
  const appliedPrompt=useRef<string | undefined>(undefined);
  const unresolved=useRef(false);
  const restoreSelection=useRef<(() => void) | undefined>(undefined);
  const composing=useRef(false);
  useLayoutEffect(()=>{ownerRef.current=owner;autoRef.current=auto;},[owner,auto]);
  useLayoutEffect(()=>{
    if (appliedPrompt.current===props.prompt) restoreSelection.current?.();
    restoreSelection.current=undefined;
  },[props.prompt]);
  useEffect(()=>{
    if (!auto) return;
    const start=()=>{composing.current=true;};
    const end=()=>{composing.current=false;};
    document.addEventListener('compositionstart',start);
    document.addEventListener('compositionend',end);
    return ()=>{end();document.removeEventListener('compositionstart',start);document.removeEventListener('compositionend',end);};
  },[auto]);
  useLayoutEffect(()=>{latest.current=props;});
  useLayoutEffect(()=>{
    live.current=true;
    return ()=>{
      live.current=false;
      revision.current++;
      scheduled.current?.();
    };
  },[]);
  const needsConfirmation=!!preview || pending || phase==='manual' || phase==='apply';
  useLayoutEffect(()=>{
    if (!needsConfirmation) return;
    const notify=latest.current.onPendingChange;
    notify?.(true);
    return ()=>notify?.(false);
  },[needsConfirmation,props.draftKey]);
  useEffect(()=>{
    if (!notice) return;
    const timer=setTimeout(()=>setNotice(''),4200);
    return ()=>clearTimeout(timer);
  },[notice]);

  async function assets(snapshot:Props, automatic:boolean, session:Session) {
    const board=snapshot.document?.id;
    const canvas=!!(snapshot.document || snapshot.projects);
    const own=canvas ? projectAssets(snapshot.projects||[],snapshot.document,snapshot.excludeNodeId) : null;
    if (own && (!owner || typeof indexedDB==='undefined')) return {entries:own,warning:''};
    const cache=library.current;
    if (!owner && session.token) return {entries:[], warning:'请等待账号加载后再匹配画布素材'};
    const cached=automatic && cache && cache.owner===owner && cache.board===board &&
      isCurrentAuthSession(cache.session) && Date.now()-cache.time<30000;
    let data:SmartLibrary;
    try {
      data=cached ? cache.data : own && owner
        ? await withLibraryTimeout(import('../utils/smartAssetLibrary').then(({loadLocalSmartLibrary})=>loadLocalSmartLibrary(owner,board)))
        : await readLibrary(owner,session,automatic);
    } catch {
      // The local matching step must not make a text-only draft unusable offline.
      data={entries:[],warning:'素材库暂时无法读取'};
    }
    if (!cached && live.current && owner===ownerRef.current && isCurrentAuthSession(session)) {
      library.current=data.warning ? undefined : {owner,board,session,time:Date.now(),data};
    }
    return own ? {entries:[...own,...data.entries],warning:data.warning} : data;
  }

  async function apply(selection:Preview, submitted?: () => boolean, needsChoice=false) {
    if (!selection.isCurrent() || latest.current.disabled) throw new Error('提示词或素材已变化，请重新匹配');
    const attempt=revision.current;
    const result=prepareSelection(selection.plan,selection.choices,selection.isCurrent,(text,offset)=>{
      appliedPrompt.current=text;
      unresolved.current=needsChoice;
      const input=document.activeElement;
      if (!(input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) || input.value!==selection.plan.prompt) return;
      const {selectionStart,selectionEnd,selectionDirection,scrollTop,scrollLeft}=input;
      if (selectionStart==null || selectionEnd==null) return;
      restoreSelection.current=()=>{
        if (document.activeElement!==input || input.value!==text) return;
        input.setSelectionRange(offset(selectionStart),offset(selectionEnd),selectionDirection);
        input.scrollTop=scrollTop;
        input.scrollLeft=scrollLeft;
      };
    });
    const error=selectionError(selection.plan.current,result.additions,latest.current.limits,latest.current.modelId,result.matched);
    if (error) throw new Error(error);
    setPhase('apply');
    await latest.current.onApply(result);
    if (live.current && revision.current===attempt) {
      setPreview(undefined);
      const review = needsChoice ? '，重名素材请点击待确认' : submitted?.() ? '，请核对后再次点击' : '';
      setNotice('已引用 '+result.matched.length+' 项素材'+review+(selection.warning?' · '+selection.warning:''));
    }
  }

  const run = async (automatic=false, selection?:Preview, submitted?: () => boolean, attached=false):Promise<boolean> => {
    const snapshot=latest.current;
    if (working.current || snapshot.disabled || (automatic && (snapshot.paused || !autoRef.current || composing.current))) return false;
    if (!snapshot.prompt.trim()) { if(!automatic)setNotice('先输入提示词，使用素材名称即可匹配'); return false; }
    if (!automatic) scheduled.current?.();
    const attempt=revision.current;
    working.current=true;
    setPhase(automatic?'auto':'manual'); setNotice(''); setPending(false);
    try {
      if (selection) { await apply(selection);return false; }
      const session=getAuthSession();
      const isCurrent=()=>live.current && revision.current===attempt && owner===ownerRef.current && (!automatic || (autoRef.current && !latest.current.paused && !composing.current))
        && isCurrentAuthSession(session) && sameDraft(snapshot,latest.current);
      // Adding a file to an existing prompt should only name the connected
      // slots. Don't pull back removed assets or scan unrelated projects.
      const source: SmartLibrary = attached ? { entries:[], warning:'' } : await assets(snapshot,automatic,session);
      if (!isCurrent() || latest.current.disabled) return false;
      const available=snapshot.accept?source.entries.filter(snapshot.accept):source.entries;
      const plan=matchAssets(snapshot.prompt,snapshot.current,available,snapshot.limits);
      const warning=[source.warning,plan.unsupported.size?'当前模式不支持'+Array.from(plan.unsupported,k=>labels[k]).join('、')+'参考':''].filter(Boolean).join(' · ');
      if (!plan.groups.length) {
        if (!automatic || warning) setNotice(warning || (plan.already?'匹配的素材已引用':'未匹配到素材，请检查提示词与素材名称'));
        return !plan.unsupported.size;
      }
      const choices=plan.groups.map(group=>{
        if (group.candidates.length===1) return group.candidates[0];
        if (automatic && snapshot.document?.id) {
          const onCurrentBoard = group.candidates.filter(c => c.projectId === snapshot.document!.id);
          if (onCurrentBoard.length===1) return onCurrentBoard[0];
        }
        return undefined;
      });
      const next={plan,choices,isCurrent,warning};
      const selected=prepareSelection(plan,choices);
      const overflow=selectionError(plan.current,selected.additions,snapshot.limits,snapshot.modelId,selected.matched);
      const ambiguous=choices.includes(undefined);
      const allOnCurrentBoard = Boolean(snapshot.document?.id) && selected.matched.length > 0
        && selected.matched.every(asset => asset.projectId === snapshot.document!.id);
      if (automatic && !overflow && selected.matched.length && (!source.warning || allOnCurrentBoard)) {
        // Unclear names must not prevent binding the independent, unique ones.
        // Keep the draft blocked for review until the remaining names are resolved.
        await apply(next,submitted,ambiguous);
        return false;
      }
      if (ambiguous || overflow || warning) {
        if (automatic) setPending(true); else setPreview(next);
        return false;
      }
      await apply(next, submitted);
    } catch (e) {
      if (live.current && revision.current===attempt) {
        appliedPrompt.current=undefined;
        restoreSelection.current=undefined;
        setPreview(undefined);
        setNotice(e instanceof Error ? e.message : '读取素材失败，请重新匹配');
      }
    } finally {
      if (revision.current===attempt) {
        working.current=false;
        if(live.current)setPhase(undefined);
      }
    }
    return false;
  };
  const runRef=useRef(run);
  useLayoutEffect(()=>{runRef.current=run;});
  // Schedule only after an edit. Mounting a saved project, restoring another
  // draft or moving the canvas must not cause matching or change its contents.
  useLayoutEffect(()=>{
    const {props:prev,owner:previousOwner,auto:previousAuto}=last.current;
    last.current={props,owner,auto};
    const switched=owner!==previousOwner || prev.draftKey!==props.draftKey ||
      prev.document?.id!==props.document?.id || prev.excludeNodeId!==props.excludeNodeId;
    const edited=props.autoEditKey===undefined ? prev.prompt!==props.prompt : prev.autoEditKey!==props.autoEditKey;
    const attached=prev.attachmentEditKey!==props.attachmentEditKey;
    const applied=appliedPrompt.current===props.prompt;
    const enabled=enableHere.current;
    enableHere.current=false;
    const changed=switched || edited || attached || props.prompt!==prev.prompt || props.modelId!==prev.modelId ||
      prev.current.length!==props.current.length || auto!==previousAuto || props.paused!==prev.paused;
    // Importing the matched assets may temporarily disable the parent editor.
    if (!changed && phase==='apply') return;
    const waiting=deferred.current || !!scheduled.current;
    scheduled.current?.();
    if (switched || !auto) library.current=undefined;
    if (changed || (props.disabled && phase==='auto')) {
      appliedPrompt.current=undefined;
      revision.current++;
      working.current=false;
      setPhase(undefined);
      // Canvas connections can render before their user-action signal arrives.
      // A growing list alone does not resolve a pending duplicate.
      const keepConflict=pending && prev.prompt===props.prompt && prev.modelId===props.modelId
        && (attached || props.current.length>prev.current.length);
      setPending(!switched && auto && (applied ? unresolved.current : keepConflict));
      unresolved.current=false;
      setPreview(undefined);
      if (switched) setNotice('');
    }
    deferred.current=false;
    if (switched || !auto || applied || prev.current.length>props.current.length || !props.prompt.trim()) return;
    // A pending edit must never spill over into a programmatic history restore.
    const resumed=waiting && prev.paused && !props.paused;
    if (!edited && !enabled && !attached && !resumed && (!waiting || props.prompt!==prev.prompt)) return;
    // A new file cannot silently clear a previous name conflict. In that
    // case the whole plan needs rechecking, including candidates in the library.
    const onlyCurrent=!edited && !enabled && !pending && (waiting ? attachmentsOnly.current : attached);
    attachmentsOnly.current=onlyCurrent;
    if (props.paused || props.disabled) {
      deferred.current=true;
      return;
    }

    // A click during the debounce can flush the same scan. Let it continue
    // only when the draft is still identical and no match needs reviewing.
    const guard=props.beforeSubmitRef;
    const version=revision.current;
    let timer:ReturnType<typeof setTimeout>;
    let result:Promise<boolean> | undefined;
    let submitted=false;
    function close() {
      clearTimeout(timer);
      if (scheduled.current===close) scheduled.current=null;
      if (guard?.current===flush) guard.current=null;
    }
    function scan(){
      clearTimeout(timer);
      if (scheduled.current!==close) return Promise.resolve(false);
      if (composing.current) {
        timer=setTimeout(scan,250);
        return Promise.resolve(false);
      }
      result ??= runRef.current(true, undefined, () => submitted, onlyCurrent).finally(close);
      return result;
    }
    async function flush() {
      if (submitted || composing.current || scheduled.current!==close) return false;
      submitted=true;
      const draft=latest.current;
      return await scan() && live.current && revision.current===version && !latest.current.disabled && sameDraft(draft,latest.current);
    }
    scheduled.current=close;
    if (guard) guard.current=flush;
    timer=setTimeout(scan,props.fastEdit || onlyCurrent || enabled ? 0 : 350);
  },[props.prompt,props.current.length,props.paused,props.disabled,props.autoEditKey,props.attachmentEditKey,props.draftKey,
     props.excludeNodeId,props.document?.id,props.modelId,auto,owner]);
  const disabled=props.disabled || busy;
  const chosen=preview && prepareSelection(preview.plan,preview.choices);
  const limitError=preview && chosen && selectionError(preview.plan.current,chosen.additions,props.limits,props.modelId,chosen.matched);
  const dark=!!(preview || notice) && !!root.current?.closest('.studio-dark');
  return <><span ref={root} className={['smart-ref',props.compact?'is-compact':'',props.className].filter(Boolean).join(' ')} data-canvas-ui>
    <button type="button" className="smart-ref-trigger" onClick={()=>void run()} disabled={disabled}
      title="按提示词中的名称匹配素材，重名时手动选择" aria-label="智能引用">
      {busy?<LoaderCircle size={14} className="animate-spin"/>:<Sparkles size={14}/>}智能引用{pending&&<em>待确认</em>}
    </button>
    <button type="button" className="smart-ref-auto" role="switch" aria-label="自动匹配素材" aria-checked={auto}
      title="停止输入后自动匹配，重名或超限时需手动确认"
      onClick={()=>{enableHere.current=!auto;setAuto(!auto);}}>自动<i/></button>
    {!props.inlineNotice && notice && createPortal(<span className={'smart-ref-notice'+(dark?' is-dark':'')} role="status" data-canvas-ui>{notice}</span>,document.body)}
    {preview && <Picker preview={preview} dark={dark} busy={busy} message={limitError||''}
      close={()=>setPreview(undefined)} choose={(i,asset)=>setPreview({...preview,choices:preview.choices.map((c,x)=>i===x?asset:c)})}
      confirm={()=>void run(false,preview)}
      confirmSelected={()=>void run(false,{...preview,choices:preview.choices.map(c=>c??null)})}/>}
  </span>
  {props.inlineNotice && notice && <span role="status" className="smart-ref-inline-notice">{notice}</span>}</>;
}
