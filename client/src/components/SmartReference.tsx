import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, LoaderCircle, Sparkles, X } from 'lucide-react';
import { MEDIA_REFERENCE_LABELS as labels } from '../../../shared/mediaReferences';
import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import type { CanvasDocument } from '../canvas/model';
import { useAuthStore } from '../stores/authStore';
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
  className?: string;
  onApply: (result: SmartReferenceResult) => void | Promise<void>;
};
type Preview = {
  plan: SmartPlan;
  choices: (SmartAsset | null | undefined)[];
  isCurrent: () => boolean;
  warning: string;
};

function sameDraft(a: Props,b: Props) {
  return a.prompt===b.prompt && a.modelId===b.modelId && a.excludeNodeId===b.excludeNodeId && a.document?.id===b.document?.id
    && a.current.length===b.current.length && a.current.every((item,i)=>{
      const other = b.current[i];
      return item.id===other.id && item.src===other.src && item.kind===other.kind && item.title===other.title && item.label===other.label;
    }) && (['image','video','audio','total'] as const).every(key=>a.limits[key]===b.limits[key]);
}

function Picker({preview, busy, dark, message, close, choose, confirm}: {
  preview:Preview; busy:boolean; dark:boolean; message:string; close:()=>void;
  choose:(index:number,asset:SmartAsset|null)=>void; confirm:()=>void;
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
        <button type="button" onClick={confirm} disabled={busy||!chosen||!!unresolved||!!message}>{busy?'引用中…':'确认引用'}</button></footer>
    </section>
  </dialog>, document.body);
}

export default function SmartReference(props:Props) {
  const [auto,setAuto]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [preview,setPreview]=useState<Preview>();
  const [pending,setPending]=useState(false);
  const root=useRef<HTMLSpanElement>(null);
  const live=useRef(true);
  const working=useRef(false);
  const latest=useRef(props);
  const lastCount=useRef(props.current.length);
  const owner=useAuthStore(state=>state.user?.id);
  const library=useRef<{owner?:number; time:number; session:ReturnType<typeof getAuthSession>; data:SmartLibrary} | undefined>(undefined);
  const ownerRef=useRef(owner);
  const autoRef=useRef(auto);
  const appliedPrompt=useRef<string | undefined>(undefined);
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
    return ()=>{live.current=false;};
  },[]);
  useEffect(()=>{library.current=undefined;setPreview(undefined);setPending(false);},[owner]);
  useEffect(()=>{
    if (!notice) return;
    const timer=setTimeout(()=>setNotice(''),4200);
    return ()=>clearTimeout(timer);
  },[notice]);

  async function assets(snapshot:Props, automatic:boolean, session:ReturnType<typeof getAuthSession>) {
    if (snapshot.document || snapshot.projects) {
      return {entries:projectAssets(snapshot.projects||[],snapshot.document,snapshot.excludeNodeId),warning:''};
    }
    const cache=library.current;
    if (automatic && cache && cache.owner===owner && isCurrentAuthSession(cache.session) && Date.now()-cache.time<30000) return cache.data;
    if (!owner && session.token) return {entries:[], warning:'请等待账号加载后再匹配画布素材'};
    const {loadSmartLibrary}=await import('../utils/smartAssetLibrary');
    const data=await loadSmartLibrary(owner,!!session.token);
    if (live.current && automatic && isCurrentAuthSession(session)) library.current={owner,session,time:Date.now(),data};
    return data;
  }

  async function apply(selection:Preview) {
    if (!selection.isCurrent() || latest.current.disabled) throw new Error('提示词或素材已变化，请重新匹配');
    const result=prepareSelection(selection.plan,selection.choices,selection.isCurrent,(text,offset)=>{
      appliedPrompt.current=text;
      const input=document.activeElement;
      if (!(input instanceof HTMLTextAreaElement) || input.value!==selection.plan.prompt) return;
      const {selectionStart,selectionEnd,selectionDirection,scrollTop}=input;
      restoreSelection.current=()=>{
        if (document.activeElement!==input || input.value!==text) return;
        input.setSelectionRange(offset(selectionStart),offset(selectionEnd),selectionDirection);
        input.scrollTop=scrollTop;
      };
    });
    const error=selectionError(selection.plan.current,result.additions,latest.current.limits,latest.current.modelId,result.matched);
    if (error) throw new Error(error);
    await latest.current.onApply(result);
    if (live.current) {
      setPreview(undefined);
      setNotice('已引用 '+result.matched.length+' 项素材'+(selection.warning?' · '+selection.warning:''));
    }
  }

  const run = async (automatic=false, selection?:Preview) => {
    const snapshot=latest.current;
    if (working.current || snapshot.disabled || (automatic && snapshot.paused)) return;
    if (!snapshot.prompt.trim()) { if(!automatic)setNotice('先输入提示词，使用素材名称即可匹配'); return; }
    working.current=true;
    setBusy(true); setNotice(''); setPending(false);
    try {
      if (selection) { await apply(selection);return; }
      const session=getAuthSession();
      const isCurrent=()=>live.current && owner===ownerRef.current && (!automatic || (autoRef.current && !latest.current.paused && !composing.current))
        && isCurrentAuthSession(session) && sameDraft(snapshot,latest.current);
      const source=await assets(snapshot,automatic,session);
      if (!isCurrent() || latest.current.disabled) return;
      const available=snapshot.accept?source.entries.filter(snapshot.accept):source.entries;
      const plan=matchAssets(snapshot.prompt,snapshot.current,available,snapshot.limits);
      const warning=[source.warning,plan.unsupported.size?'当前模式不支持'+Array.from(plan.unsupported,k=>labels[k]).join('、')+'参考':''].filter(Boolean).join(' · ');
      if (!plan.groups.length) {
        if (!automatic) setNotice(warning || (plan.already?'匹配的素材已引用':'未匹配到素材，请检查提示词与素材名称'));
        return;
      }
      const choices=plan.groups.map(group=>group.candidates.length===1?group.candidates[0]:undefined);
      const next={plan,choices,isCurrent,warning};
      const selected=prepareSelection(plan,choices);
      const overflow=selectionError(plan.current,selected.additions,snapshot.limits,snapshot.modelId,selected.matched);
      if (choices.includes(undefined) || overflow || warning) {
        if (automatic) setPending(true); else setPreview(next);
        return;
      }
      await apply(next);
    } catch (e) {
      appliedPrompt.current=undefined;
      restoreSelection.current=undefined;
      if (live.current) {
        setPreview(undefined);
        setNotice(e instanceof Error ? e.message : '读取素材失败，请重新匹配');
      }
    } finally {
      working.current=false;
      if(live.current)setBusy(false);
    }
  };
  const runRef=useRef(run);
  useLayoutEffect(()=>{runRef.current=run;});
  // Deliberately depend on text edits and media count only. Dragging, zooming and rerenders
  // with a new array of nodes must never trigger a catalogue scan.
  useEffect(()=>{
    const removed=lastCount.current>props.current.length;
    lastCount.current=props.current.length;
    const applied=appliedPrompt.current===props.prompt;
    appliedPrompt.current=undefined;
    setPending(false);
    if(!auto||removed||applied||props.paused||!props.prompt.trim()||preview) return;
    let timer:ReturnType<typeof setTimeout>;
    function scan(){
      if (working.current||composing.current) timer=setTimeout(scan,250);
      else void runRef.current(true);
    }
    timer=setTimeout(scan,900);
    return ()=>clearTimeout(timer);
  },[props.prompt,props.current.length,props.paused,auto,owner]);
  const disabled=props.disabled || busy;
  const chosen=preview && prepareSelection(preview.plan,preview.choices);
  const limitError=preview && chosen && selectionError(preview.plan.current,chosen.additions,props.limits,props.modelId,chosen.matched);
  const dark=!!(preview || notice) && !!root.current?.closest('.studio-dark');
  return <span ref={root} className={['smart-ref',props.compact?'is-compact':'',props.className].filter(Boolean).join(' ')} data-canvas-ui>
    <button type="button" className="smart-ref-trigger" onClick={()=>void run()} disabled={disabled}
      title="按提示词中的名称匹配素材，重名时手动选择" aria-label="智能引用">
      {busy?<LoaderCircle size={14} className="animate-spin"/>:<Sparkles size={14}/>}智能引用{pending&&<em>待确认</em>}
    </button>
    <button type="button" className="smart-ref-auto" role="switch" aria-label="自动匹配素材" aria-checked={auto}
      title="停止输入后自动匹配，重名或超限时需手动确认" disabled={!!props.disabled&&!auto}
      onClick={()=>{if(auto){library.current=undefined;setPending(false);}setAuto(!auto);}}>自动<i/></button>
    {notice && createPortal(<span className={'smart-ref-notice'+(dark?' is-dark':'')} role="status" data-canvas-ui>{notice}</span>,document.body)}
    {preview && <Picker preview={preview} dark={dark} busy={busy} message={limitError||''}
      close={()=>setPreview(undefined)} choose={(i,asset)=>setPreview({...preview,choices:preview.choices.map((c,x)=>i===x?asset:c)})}
      confirm={()=>void run(false,preview)}/>}
  </span>;
}
