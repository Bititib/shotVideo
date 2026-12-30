import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, CircleAlert, Film, History, Layers, Loader2, Play, Save, Sparkles, Undo2, X } from 'lucide-react';
import { rewriteBatchSize } from '../../../shared/screenplay.mjs';
import { banList, highlightedTerms, scan } from '../../../shared/storyTerms.mjs';
import { mainLine, setLineText, storyLanguages } from '../../../shared/storyLanguage.mjs';
import { cleanAction, narrativeFor, projectScenes } from '../../../shared/storyScenes.mjs';
import './story-studio.css';

type Shot = { id:string; title:string; scene:string; action:string; people:string[]; props:string[]; vehicles:string[]; products:string[]; start:number; end:number };
type Line = { id:string; shotIds:string[]; speaker:string; original?:string; zh?:string; en?:string; translations?:Record<string,string>; start:number; end:number };
type Settings = { brief:string; banned:string; language:string; showChinese?:boolean; product?:string; sellingPoints?:string; backstory?:string };
type Scene={index:number;start:number;end:number;title:string;location:string;narrative:string;shotIds:string[];dialogues:Line[]};
type Draft = { restoreVersion?:number; sourceDefault?:boolean; scenes:Scene[]; version:number; confirmed:boolean; settings:Settings; shots:Shot[]; lines:Line[] };
type Part = { first:number; last:number; title:string; start:number; end:number; sourceSummary?:string; summary?:string };
type Report = { synopsis?:string;cast?:string[];keyObjects?:string[];scenes?:Scene[];history?:{version:number;confirmed:boolean;created:string}[]; draft:Draft; source:Draft; reference?:{summary:string; people:string[]; objects:string[]; unverifiedProducts?:string[]; localOnly:boolean}; parts:Part[] };
type Props = {
  id:string; source?:string; initial:number; registerSave?:(save:(()=>Promise<void>)|null)=>void; api:<T>(endpoint:string,body?:object)=>Promise<T>;
  models:{id:string;name:string;real?:boolean;billingType?:string}[];
  selectPart?:(number:number)=>void; onDirtyChange:(dirty:boolean)=>void; refresh:(advance:boolean,part:number)=>Promise<void>;
};
const templates=[
  ['仅翻译为目标语言','保留原片剧情、人物关系、动作和道具。只将对白译成目标市场的自然口语，保持每句原有时长。'],
  ['剧情反转二创','保留开场冲突和关键伏笔。\n观众最初的判断：\n反转发生的时刻：\n结尾揭示的真相：'],
  ['商品带货改编','保留原片的人物动机与剧情节奏。\n新商品与目标受众：\n使用场景与真实卖点：\n需替换的旧情节或道具：\n表达限制：'],
];
const pad=(n:number)=>String(n).padStart(2,'0');
const clock=(t:number)=>pad(Math.floor(t/60))+':'+pad(Math.floor(t%60));
const range=(s:{start:number;end:number})=>clock(s.start)+' – '+clock(s.end);
const split=(s:string)=>s.split(/[，,、;；\n|]+/).map(v=>v.trim()).filter(Boolean);
const sourceText=(line:Line)=>line.original || line.zh || line.en || '';
const reviewZh=(s:Settings)=>s.language!=='zh' && s.language!=='original' && !!s.showChinese;
const languageName=(code:string)=>storyLanguages[code as keyof typeof storyLanguages]||'原片语言';
function normalize(report:Report) {
  const s=report.draft.settings;
  const old=[s.product,s.sellingPoints,s.backstory].filter(Boolean);
  // Read old settings into the single editable brief once. Never erase a
  // user's edited brief by appending the old form on every reload.
  const brief=[s.brief||'',...old.filter(v=>!s.brief?.includes(v!))].filter(Boolean).join('\n');
  const settings={brief,language:s.language||'en',banned:s.banned||'',showChinese:s.showChinese??(s.language!=='zh'&&report.draft.lines.some(l=>!!l.zh))};
  const materialize=(d:Draft):Scene[]=>d.scenes||report.parts.map((p,index)=>{
    const shots=d.shots.slice(p.first-1,p.last);
    const shotIds=shots.map(s=>s.id);
    return {index,start:p.start,end:p.end,shotIds,title:p.title,location:shots[0]?.scene||'',
      narrative:narrativeFor(shots),dialogues:d.lines.filter(l=>shotIds.includes(l.shotIds[0]))};
  });
  const source={...report.source,scenes:report.source.scenes||report.scenes||materialize(report.source)};
  return {...report,source,draft:{...report.draft,settings,scenes:materialize(report.draft)}};
}
function byShot(lines:Line[]) {
  const grouped=new Map<string,Line[]>();
  for (const line of lines) {
    const id=line.shotIds[0];
    if(!grouped.has(id))grouped.set(id,[]);
    grouped.get(id)!.push(line);
  }
  return grouped;
}
function mark(text:string, words:string[]) {
  if(!words.length||!text)return text;
  const pattern=new RegExp('('+words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')','gi');
  return text.split(pattern).map((v,i)=>i%2?<mark key={i}>{v}</mark>:v);
}
function listProps(s:Shot){return [...s.props,...s.products,...s.vehicles].filter(Boolean).join('、');}
function PropField({shot,onChange}:{shot:Shot;onChange:(values:string[])=>void}) {
  const [input,setInput]=useState(shot.props.join('、'));
  useEffect(()=>{if(JSON.stringify(split(input))!==JSON.stringify(shot.props))setInput(shot.props.join('、'));},[shot.props]);
  return <label>道具<input aria-label={'S'+shot.id+' 道具'} value={input} placeholder="选填，多个道具用顿号分隔"
    onChange={e=>{setInput(e.target.value);onChange(split(e.target.value));}}/></label>;
}

type Panel = 'history'|'map'|'preview';
type Filter = 'current'|'changed'|'risk'|'missing'|'action'|'all';
const emptyStory='待补充本段剧情';

function Dialogue({line,original,settings,edit}:{line:Line;original?:Line;settings:Settings;edit:(value:Line)=>void}) {
  const {id,speaker}=line;
  const language=settings.language;
  const value=mainLine(line,settings);
  return <div className="st-dialogue">
    <div className="st-cue">
      <time>{clock(line.start)}</time>
      <input aria-label={id+' 说话人'} placeholder="说话人" value={speaker} data-diff={speaker!==original?.speaker}
        aria-invalid={!speaker.trim()} onChange={e=>edit({...line,speaker:e.target.value})}/>
    </div>
    <div>
      <textarea aria-label={id+' '+languageName(language)+'主台词'} rows={1} lang={language} placeholder="填写主台词"
        data-diff={!!value&&value!==(original?sourceText(original):'')} aria-invalid={!value.trim()} value={value}
        onChange={e=>edit(language==='original'?{...line,original:e.target.value}:setLineText(line,language,e.target.value))}/>
      {reviewZh(settings)&&<textarea aria-label={id+' 中文对照'} rows={1} lang="zh" placeholder="中文对照（选填）"
        value={mainLine(line,{language:'zh'})} onChange={e=>edit(setLineText(line,'zh',e.target.value))}/>}
    </div>
  </div>;
}

function WindowPanel({title,close,children,view}:{title:string;close:()=>void;children:React.ReactNode;view:Panel}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const el=ref.current!;
    if(el.showModal)el.showModal();
    else el.setAttribute('open','');
    return ()=>el.close?.();
  },[]);
  return <dialog ref={ref} className={'st-panel st-panel-'+view} aria-label={title} onCancel={close}
    onClick={e=>{if(e.target===e.currentTarget)close();}}>
    <div>
      <header><h2>{title}</h2><button aria-label="关闭" onClick={close}><X/></button></header>
      {children}
    </div>
  </dialog>;
}

function reviewScenes(data:Report,draft:Draft) {
  const {source}=data;
  const {settings}=draft;
  const terms=banList(settings.banned);
  const highlights=highlightedTerms(terms);
  const rawLines=byShot(source.lines),localized=byShot(draft.lines);
  const originals=new Map(source.lines.map(l=>[l.id,l]));
  const caption=(l:Line)=>[l.speaker,mainLine(l,settings),reviewZh(settings)?mainLine(l,{language:'zh'}):''];
  const projection:Shot[]=projectScenes(draft.shots,draft.scenes,data.draft.scenes);
  const membersById=new Map(draft.scenes.flatMap((s,i)=>s.shotIds.map(id=>[id,i] as const)));
  const rows=projection.map((s,i)=>{
    const original=source.shots[i],lines=localized.get(s.id)||[],raw=rawLines.get(s.id)||[];
    const missing=lines.some(l=>!mainLine(l,settings).trim()||!l.speaker.trim());
    const before=[original.title,cleanAction(original.action),...original.props,...raw.flatMap(l=>[l.speaker,sourceText(l)])];
    const after=[s.title,cleanAction(s.action),...s.props,...lines.flatMap(l=>[l.speaker,mainLine(l,settings)])];
    const sourceHits=scan(terms,before.join('｜'));
    const hits=scan(terms,[s.title,cleanAction(s.action),...s.props,...lines.flatMap(caption)].join('｜'));
    const visual=scan(terms,[s.scene,...s.people,...s.vehicles,...s.products].join('｜'));
    return {s,i,original,raw,lines,hits,sourceHits,missing,visual,noAction:!cleanAction(s.action),changed:before.join('｜')!==after.join('｜'),sceneIndex:membersById.get(s.id)!};
  });
  const lookup=new Map(rows.map(r=>[r.s.id,r]));
  const scenes=draft.scenes.map((scene,i)=>{
    const original=source.scenes[i];
    const members=scene.shotIds.map(id=>lookup.get(id)!);
    const baseline=data.draft.scenes[i];
    const lowerEdit=members.some(r=>draft.shots[r.i].action!==data.draft.shots[r.i].action);
    const fromScene=scene.narrative!==baseline.narrative;
    const narrative=lowerEdit&&!fromScene?narrativeFor(members.map(r=>r.s)):scene.narrative;
    const hits=scan(terms,[scene.title,narrative].join('｜'));
    // A scene title can be distinct from the first shot title. Link flags
    // in that title to the scene's first shot, just as the backend does.
    for(const word of hits){
      if(members.length&&!members.some(r=>r.hits.includes(word)))members[0].hits.push(word);
    }
    for(const word of scan(terms,[original.title,original.narrative].join('｜'))){
      if(members.length&&!members.some(r=>r.sourceHits.includes(word)))members[0].sourceHits.push(word);
    }
    const changed=scene.title!==original.title||scene.location!==original.location||
      narrative!==original.narrative||members.some(r=>r.changed);
    const lines=members.flatMap(r=>r.lines).sort((a,b)=>a.start-b.start);
    return {scene,original,members,narrative,fromScene,changed,lines,hits,
      issues:members.filter(r=>r.hits.length||r.missing).length||Number(!!hits.length)};
  });
  return {scenes,rows,highlights,originals,terms};
}

export function StoryStudio({id,source:media,initial,api,models,onDirtyChange,refresh,selectPart,registerSave}:Props) {
  const url='/projects/'+id+'/story';
  const path=media?.replace(/\/source(?:\?.*)?$/,'')||'/demo/projects/'+encodeURIComponent(id);
  const image=(shotId:string)=>path+'/original/'+encodeURIComponent(shotId);
  const [data,setData]=useState<Report>();
  const [draft,setDraft]=useState<Draft>();
  const [previous,setPrevious]=useState<{draft:Draft;baseline:Draft}>();
  const [restored,setRestored]=useState<Draft>();
  const [part,setPart]=useState(Math.max(0,initial||0));
  const anchor=useRef(part);
  const measuredWidth=useRef(0);
  const [scope,setScope]=useState<'film'|'scene'>('film');
  const [panel,setPanel]=useState<Panel>();
  const [word,setWord]=useState('');
  const [filter,setFilter]=useState<Filter>('current');
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [chosen,setChosen]=useState('');
  const [editing,setEditing]=useState('');
  const body=useRef<HTMLDivElement>(null);
  const rail=useRef<HTMLElement>(null);
  const active=useRef(true);
  const pending=useRef(false);
  const saveCurrent=useRef<()=>Promise<void>>(async()=>{});
  const dirty=!!data&&data.draft!==draft;
  const enabled=models.filter(m=>m.real);
  const model=enabled.find(m=>m.id===chosen)||enabled.find(m=>/gemini/i.test(m.id))||enabled[0];
  const sample=model?.billingType==='preview-only';

  const select=(i:number)=>{anchor.current=i;setPart(i);};
  const jump=(i:number)=>{
    const el=body.current;
    const card=el?.querySelector<HTMLElement>('[data-scene="'+i+'"]');
    if(el&&card){
      measuredWidth.current=el.clientWidth;
      el.scrollTop=i===0?0:el.scrollTop+card.getBoundingClientRect().top-el.getBoundingClientRect().top;
    }
  };
  useEffect(()=>{
    active.current=true;
    let live=true;
    api<Report>(url).then(raw=>{
      if(!live)return;
      const r=normalize(raw);
      setData(r);setDraft(r.draft);
      if(anchor.current>=r.source.scenes.length)select(0);
    }).catch(e=>{if(live)setError(e.message);});
    return ()=>{live=false;active.current=false;onDirtyChange(false);};
  },[url]);
  useEffect(()=>{onDirtyChange(dirty||!!busy);},[dirty,busy]);
  useEffect(()=>{
    registerSave?.(()=>saveCurrent.current());
    return ()=>registerSave?.(null);
  },[registerSave]);
  useEffect(()=>{
    if(!dirty&&!busy)return;
    const warn=(ev:BeforeUnloadEvent)=>{ev.preventDefault();ev.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,busy]);
  // Text wraps differently in a split pane and when translation rows appear.
  // Re-anchor on layout changes, never on a keystroke in the selected scene.
  useLayoutEffect(()=>{
    const el=body.current;
    if(!data||!el)return;
    const recover=()=>jump(anchor.current);
    recover();
    let live=true;
    document.fonts?.ready.then(()=>{if(live&&!el.contains(document.activeElement))recover();});
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>{
      if(el.clientWidth!==measuredWidth.current)recover();
    });
    observer?.observe(el);
    return ()=>{live=false;observer?.disconnect();};
  },[!!data,draft?.version,draft?.settings.language,draft?.settings.showChinese]);
  useEffect(()=>{
    const container=rail.current;
    const item=container?.querySelector<HTMLElement>('[aria-current]');
    if(container&&item){
      const box=container.getBoundingClientRect(),rect=item.getBoundingClientRect();
      if(rect.top<box.top+47||rect.bottom>box.bottom)container.scrollTop+=rect.top-box.top-(box.height-rect.height)/2;
    }
  },[!!data,part]);

  if(!data||!draft)return <div className="st" role="status">{error||'正在读取原片剧本…'}</div>;
  const d=draft, settings=d.settings, language=settings.language;
  const {source,reference:ref}=data;
  const {rows,scenes,highlights,originals,terms}=reviewScenes(restored?{...data,draft:restored}:data,d);
  const current=scenes[part]||scenes[0];
  if(!current)return <p role="status">暂未识别到剧情段，请先检查原片拉片记录。</p>;
  const final=d.confirmed&&!d.sourceDefault&&!dirty;
  const changed=scenes.filter(s=>s.changed).length;
  const canAdapt=model&&(!sample||language==='en');
  const cast=data.cast||ref?.people||[];
  const objects=data.keyObjects||ref?.objects||[];
  const synopsis=cleanAction(data.synopsis||ref?.summary);
  const currentNumber=pad(part+1);
  const issues=rows.filter(r=>r.hits.length||r.missing);
  const filters:Record<Filter,string>={current:'当前场',changed:'全片改动',risk:'禁词残留',missing:'待补对白',action:'待补动作',all:'全部'};
  const matches=(r:typeof rows[number],f:Filter)=>f==='current'?r.sceneIndex===part:f==='changed'?r.changed:f==='risk'?!!r.hits.length:
    f==='missing'?r.missing:f==='action'?r.noAction:true;
  const selected=panel==='map'?rows.filter(r=>r.s.id===editing||(word?r.hits.includes(word)||r.sourceHits.includes(word):matches(r,filter))):[];
  function choose(i:number) {
    select(i);jump(i);selectPart?.(i+1);
  }
  function modify(patch:Partial<Draft>) {
    setDraft({...d,...patch,confirmed:false});setError('');
  }
  function configure(patch:Partial<Settings>){modify({settings:{...settings,...patch}});}
  function editScene(i:number,patch:Partial<Scene>){
    modify({scenes:d.scenes.map((s,n)=>n===i?{...s,...patch}:s)});
  }
  function editShot(i:number,patch:Partial<Shot>){
    modify({shots:d.shots.map((s,n)=>n===i?{...s,...patch}:s)});
  }
  const editLine=(line:Line)=>modify({lines:d.lines.map(item=>item.id===line.id?line:item)});
  function showMap(f:Filter) {setWord('');setEditing('');setFilter(f);setPanel('map');}

  // Submit editable scene fields once; cue text lives only in draft.lines.
  async function storeDraft(action:'save'|'adapt'|'confirm') {
    const sent={...d,scenes:d.scenes.map(({dialogues,...scene})=>scene)};
    const response=normalize(await api<Report>(url,{action,draft:sent,...(action==='adapt'?
      {modelId:model?.id,...(scope==='scene'?{index:part}:{})}:{})}));
    if(!active.current)return;
    setData(response);setDraft(response.draft);
    setPrevious(action==='adapt'?{draft:d,baseline:restored||data!.draft}:undefined);setRestored(undefined);
  }
  async function run(action:string,task:()=>Promise<void>){
    if(pending.current)throw new Error('正在保存剧本，请稍候');
    pending.current=true;setBusy(action);setError('');
    try{await task();}
    catch(e){setError((e as Error).message);throw e;}
    finally{pending.current=false;setBusy('');}
  }
  saveCurrent.current=async()=>{
    if(dirty)await run('save',()=>storeDraft('save'));
  };
  function submit(action:'save'|'adapt'|'confirm'|'initialize'){
    if(busy||pending.current)return;
    if(action==='adapt'){
      if(!canAdapt)return;
      const count=Math.ceil((scope==='film'?rows:current.members).length/rewriteBatchSize);
      const prompt=sample?'载入本机示例，不调用模型。':'使用 '+model.name+' 改写，预计 '+count+' 批，按实际请求计费。';
      if(!window.confirm(prompt+'将更新'+(scope==='film'?'全片':'第 '+currentNumber+' 场')+'，可从历史版本恢复。继续吗？'))return;
    }
    if(action==='confirm'&&!final){
      const issue=rows.find(r=>r.hits.length||r.missing||r.noAction);
      if(issue){
        choose(issue.sceneIndex);
        showMap(issue.hits.length?'risk':issue.missing?'missing':'action');
        setError('请先处理标记的禁词或缺失内容，也可跳过改编直接制作资产。');
        return;
      }
    }
    void run(action,async()=>{
      if(action==='initialize'){
        if(dirty)await storeDraft('save');
        await api(url,{action});
      }else if(!(action==='confirm'&&final))await storeDraft(action);
      if(active.current)await refresh(action==='confirm'||action==='initialize',part+1);
    }).catch(()=>{});
  }
  function undo(){
    if(dirty){setDraft(data!.draft);setRestored(undefined);}
    else if(previous){
      setRestored(previous.baseline);
      setDraft({...previous.draft,restoreVersion:previous.baseline.version,version:d.version,confirmed:false});
      setPrevious(undefined);
    }
    setError('');
  }
  function restore(version:number){
    if(dirty&&!window.confirm('载入历史版本会替换右栏未保存的内容，继续吗？'))return;
    void run('history',async()=>{
      const old=normalize(await api<Report>(url+'/versions/'+version)).draft;
      if(!active.current)return;
      setRestored(old);setDraft({...old,restoreVersion:version,version:d.version,confirmed:false});setPanel(undefined);
    }).catch(()=>setPanel(undefined));
  }
  const errorBar=error&&<div className="st-error" role="alert"><CircleAlert/>{error}</div>;
  const status=busy==='adapt'?'正在改稿…':dirty?'未保存':final?'已定稿':d.version?'草稿已保存':'原片初稿';

  return <section className="st" aria-label="剧情改编">
    <fieldset className="st-work" disabled={!!busy}>
      <header className="st-head">
        <h1>剧情改编</h1>
        <label className="st-language"><span>投放语言</span>
          <select aria-label="目标投放市场语言" value={language} onChange={e=>configure({language:e.target.value})}>
            <option value="original">沿用原片语言</option>
            {Object.entries(storyLanguages).map(([key,value])=><option key={key} value={key}>{value}</option>)}
          </select>
        </label>
        {language!=='zh'&&language!=='original'&&<label className="st-toggle" title="仅用于审稿参考，非必填">
          <input type="checkbox" checked={reviewZh(settings)} onChange={e=>configure({showChinese:e.target.checked})}/>
          显示中文对照翻译
        </label>}
        <div className="st-actions">
          <button disabled={!dirty} onClick={()=>submit('save')}><Save/>保存草稿</button>
          <button onClick={()=>submit('initialize')} aria-label="跳过改编，直接制作资产" title="保留改编草稿，沿用已确认剧本或原片制作资产">跳过改编<span>，直接制作资产</span></button>
          <button className="st-primary" aria-label="确认剧本，进入资产制作" onClick={()=>submit('confirm')}>
            {busy&&<Loader2 className="spin"/>}确认剧本<span>，进入资产制作</span><ArrowRight/></button>
        </div>
      </header>
      {panel!=='map'&&errorBar}
      <div className="st-prompt">
        <div className="st-instruction">
          <textarea aria-label="改编指令" rows={2} placeholder="写下改编指令，例如将重逢改成意外相遇，保留原片的对白节奏"
            value={settings.brief} onChange={e=>configure({brief:e.target.value})}/>
          <div className="st-chips">
            {templates.map(([name,text])=><button key={name} onClick={()=>configure({brief:[settings.brief,text].filter(Boolean).join('\n')})}>{name}</button>)}
          </div>
        </div>
        <div className="st-tools">
          <input aria-label="避坑 / 禁词（选填）" placeholder="避坑 / 禁词（选填，用顿号隔开）" value={settings.banned}
            onChange={e=>configure({banned:e.target.value})}/>
          <select aria-label="改编模型" title={model?.name} value={model?.id||''} onChange={e=>setChosen(e.target.value)} disabled={!enabled.length}>
            {!enabled.length&&<option value="">暂无模型，可手动审改</option>}
            {enabled.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select>
          <div className="st-scope" role="group" aria-label="改编范围">
            <button aria-pressed={scope==='film'} onClick={()=>setScope('film')}>改全片</button>
            <button aria-label="只改当前场次" aria-pressed={scope==='scene'} onClick={()=>setScope('scene')}>只改当前场次 · {currentNumber}</button>
          </div>
          <button className="st-adapt" disabled={!canAdapt} title={sample?'仅支持本机英文样例，其他语种可手动编辑':undefined}
            onClick={()=>submit('adapt')}><Sparkles/>{sample?language==='en'?'载入示例改编':'仅英文样例':'AI 改稿'}</button>
        </div>
      </div>
      {ref?.localOnly&&<p className="st-notice">本机检测仅提取了切点与原声对白，无画面剧情摘要，可直接手写或改用视觉模型拉片。</p>}
      <div className="st-desk">
        <nav ref={rail} aria-label="剧本场次">
          <h2>场次 <small>{scenes.length}</small></h2>
          {scenes.map(({original,scene,changed,issues},i)=>
            <button key={i} aria-current={part===i?'true':undefined} onClick={()=>choose(i)} title={scene.title||original.title}>
              <b>{pad(i+1)}</b><span>{scene.title||original.title||'未命名场次'}</span>
              {issues?<em>{issues}</em>:changed?<i aria-label="已改动"/>:null}
              <time>{range(original)}</time>
            </button>)}
        </nav>
        <section className="st-sheet">
          <header>
            <div>
              <h2><Film/>原片分场剧本</h2><small>只读</small>
              <select aria-label="跳转场次" value={part} onChange={e=>choose(Number(e.target.value))}>
                {scenes.map(({scene},i)=><option key={i} value={i}>{pad(i+1)} {scene.title} · {range(scene)}</option>)}
              </select>
            </div>
            <div>
              <h2>改编剧本</h2><small role="status">{status}</small>
              <button aria-label="撤销修改" title="撤销修改" disabled={!previous&&!dirty} onClick={undo}><Undo2/></button>
              <button aria-label="历史版本" title="历史版本" onClick={()=>setPanel('history')}><History/><span>历史版本</span></button>
            </div>
          </header>
          <div className="st-scroll" ref={body} onScroll={e=>{
            const scroll=e.currentTarget as HTMLDivElement;
            if(scroll.clientWidth!==measuredWidth.current)return;
            const cards=scroll.querySelectorAll<HTMLElement>('[data-scene]');
            let n=0;
            while(n+1<cards.length&&cards[n+1].offsetTop<=scroll.scrollTop+24)n++;
            const bottom=scroll.scrollTop+scroll.clientHeight>=scroll.scrollHeight-2;
            if(n!==part&&!(bottom&&part>n))select(n);
          }}>
            {!ref?.localOnly&&<div className="st-overview">
              <div>
                <h3>全片梗概</h3>
                <p>{synopsis||'暂无全片梗概'}</p>
              </div>
              <div>
                <p><b>出场人物</b>{cast.join('、')||'暂未识别'}</p>
                <p><b>关键物件</b>{objects.map(name=>ref?.unverifiedProducts?.includes(name)?name+'（标签待核）':name).join('、')||'暂未识别'}</p>
              </div>
            </div>}
            {scenes.map(({scene,original,narrative,changed,lines,hits},i)=>{
              const label='第 '+pad(i+1)+' 场';
              return <article key={i} data-scene={i} data-changed={changed} onFocusCapture={()=>select(i)} onClick={()=>select(i)}>
                <div className="st-pair">
                  <section className="st-original">
                    <button className="st-preview" aria-label={'预览原片'+label} onClick={()=>{select(i);setPanel('preview');}}>
                      <div><img alt={'S'+original.shotIds[0]+' 原片缩略图'} src={image(original.shotIds[0])} loading="lazy"/><Play/></div>
                      <span><time>{label}　{range(original)}</time>
                        <strong>{original.title||'未命名场次'}</strong>
                        {original.location&&<small>{original.location}</small>}</span>
                    </button>
                    <p>{cleanAction(original.narrative)||emptyStory}</p>
                  </section>
                  <section className="st-scene-edit">
                    <div><b>{label}</b>{changed&&<small>已修改</small>}{!!hits.length&&<small className="st-risk">禁词 · {hits.join('、')}</small>}</div>
                    <input aria-label={label+' 场次标题'} value={scene.title} placeholder="场次标题" data-diff={scene.title!==original.title}
                      onChange={e=>editScene(i,{title:e.target.value})}/>
                    <input aria-label={label+' 场景氛围'} value={scene.location} placeholder="场景与氛围" data-diff={scene.location!==original.location}
                      onChange={e=>editScene(i,{location:e.target.value})}/>
                    <textarea aria-label={label+' 剧情叙述'} rows={3} placeholder={emptyStory} value={narrative}
                      data-diff={narrative!==original.narrative} onChange={e=>editScene(i,{narrative:e.target.value})}/>
                  </section>
                </div>
                {lines.map(l=>{
                  const raw=originals.get(l.id);
                  return <div className="st-pair st-line" key={l.id}>
                    <blockquote><time>【{clock(l.start)}】</time>{raw?.speaker&&<b>{raw.speaker}：</b>}{raw?sourceText(raw):''}</blockquote>
                    <Dialogue line={l} original={raw} settings={settings} edit={editLine}/>
                  </div>;
                })}
              </article>;
            })}
          </div>
          <footer>
            <span>已修改 {changed} / {scenes.length} 场</span>
            {!!issues.length&&<button className="st-risk" onClick={()=>showMap(issues.some(r=>r.hits.length)?'risk':'missing')}>
              <CircleAlert/>{issues.length} 镜待核对</button>}
            <button onClick={()=>showMap('current')}><Layers/>查看底层分镜映射 <small>{rows.length} 镜</small></button>
          </footer>
        </section>
      </div>
    </fieldset>

    {panel==='preview'&&<WindowPanel view={panel} title={'第 '+currentNumber+' 场 · '+current.original.title} close={()=>setPanel(undefined)}>
      <video key={part} src={path+'/delivery/clip/'+(part+1)+'?version=1'} controls playsInline autoPlay poster={image(current.original.shotIds[0])}/>
    </WindowPanel>}
    {panel==='history'&&<WindowPanel view={panel} title="历史版本" close={()=>setPanel(undefined)}>
      <p>载入后可继续编辑或撤销，保存后生成新版本。</p>
      <div className="st-history">
        {!data.history?.length&&<p>尚无历史版本</p>}
        {data.history?.map(entry=><button key={entry.version} onClick={()=>restore(entry.version)} disabled={!!busy}>
          <b>V{entry.version}</b><span>{entry.confirmed?'已定稿':'草稿'}</span>
          <small>{entry.created}</small>{entry.version===d.version?'当前版':'载入'}
        </button>)}
      </div>
    </WindowPanel>}
    {panel==='map'&&<WindowPanel view={panel} title="底层分镜映射" close={()=>setPanel(undefined)}>
      {errorBar}
      <div className="st-filters">
        {(Object.keys(filters) as Filter[]).map(f=><button key={f} aria-pressed={!word&&filter===f} onClick={()=>showMap(f)}>
          {filters[f]} {rows.filter(r=>matches(r,f)).length} 镜
        </button>)}
        {!!terms.length&&<select aria-label="按禁词定位" value={word} onChange={e=>{setWord(e.target.value);setEditing('');}}>
          <option value="">按禁词定位 · 原片 → 改编</option>
          {terms.map(({term}:{term:string})=><option value={term} key={term}>
            {term}　{rows.filter(r=>r.sourceHits.includes(term)).length} → {rows.filter(r=>r.hits.includes(term)).length} 镜
          </option>)}
        </select>}
      </div>
      <div className="st-detail" key={filter+word}>
        {!selected.length&&<p>没有匹配的分镜。</p>}
        {selected.map(({s,i,original,raw,lines,hits,visual,missing,noAction,sceneIndex})=>{
          const parent=scenes[sceneIndex];
          const lockedTitle=parent.scene.shotIds[0]===s.id&&parent.scene.title!==(restored||data.draft).scenes[sceneIndex].title;
          return <article key={s.id} className="st-pair" onFocusCapture={()=>setEditing(s.id)}>
            <section>
              <img loading="lazy" alt={'分镜 S'+s.id} src={image(s.id)}/>
              <time>第 {pad(sceneIndex+1)} 场　S{s.id}　{range(s)}</time>
              <h3>{mark(original.title,highlights)}</h3>
              <p>{mark(cleanAction(original.action),highlights)}</p>
              {raw.map(l=><blockquote key={l.id}><b>{l.speaker}　</b>{mark(sourceText(l),highlights)}</blockquote>)}
              {listProps(original)&&<small>物件　{mark(listProps(original),highlights)}</small>}
            </section>
            <section>
              <label>标题<input aria-label={'S'+s.id+' 标题'} value={s.title} readOnly={lockedTitle} placeholder="分镜标题"
                onChange={e=>editShot(i,{title:e.target.value})}/></label>
              <label>动作<textarea rows={2} aria-label={'S'+s.id+' 核心动作'} value={s.action} readOnly={parent.fromScene}
                placeholder="核心动作" onChange={e=>editShot(i,{action:e.target.value})}/></label>
              {(lockedTitle||parent.fromScene)&&<small>场次改动已回映，保存草稿后可单独微调相应字段。</small>}
              <PropField shot={s} onChange={props=>editShot(i,{props})}/>
              {lines.map(l=><div key={l.id}><Dialogue line={l} original={originals.get(l.id)} settings={settings} edit={editLine}/></div>)}
              {(!!hits.length||missing||noAction)&&<small className="st-risk">{[hits.length?'禁词残留 · '+hits.join('、'):'',missing?'请补全说话人和主台词':'',noAction?'待补动作':''].filter(Boolean).join(' · ')}</small>}
              {!!visual.length&&<small>视觉资产涉及「{visual.join('、')}」，可到资产制作替换。</small>}
            </section>
          </article>;
        })}
      </div>
    </WindowPanel>}
  </section>;
}
