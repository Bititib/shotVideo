import {createPortal} from 'react-dom'
import React,{useEffect,useRef,useState} from 'react'
import {Clapperboard, Film, Plus, UploadCloud, ArrowUpRight} from 'lucide-react'
import {api} from '../../api/client'
import {useAuthStore} from '../../stores/authStore'
import theater from './theater.html?raw'
import './prediction.css'

type Row={id:string,name:string,category:string,language:string,created:number,status:string,progress:number,error?:string,drop2?:number,stay5?:number}
type Observation={created:number,videoId:string,market:string,views:number,paid:boolean,published:string,stay2:number,stay5:number}
type Detail=Row&{result?:{curve?:{end:number,count:number}[],people:any[],drop2:number,stay5:number,tips:string[]},observations:Observation[],duration:number,finished:number,started:number}
const path='/predictions'
const pct=(x:number)=>(x*100).toFixed(2)+'%'
const status:Record<string,string>={queued:'排队中',running:'推理中',failed:'已暂停',done:'已完成'}
const date=(n:number)=>new Date(n).toLocaleString('zh-CN',{hour12:false})
const active=(j:Row)=>['queued','running'].includes(j.status)

function Room({job}:{job:Detail}){
  const frame=useRef<HTMLIFrameElement>(null)
  const [error,setError]=useState('')
  const [ready,setReady]=useState(false)
  useEffect(()=>{
    if(!ready)return
    const controller=new AbortController()
    let url='',release:(()=>void)|undefined
    Promise.all([import('./cinema.js'),api.get<Blob>(path+'/'+job.id+'/video',{responseType:'blob',signal:controller.signal,timeoutMs:180000})])
      .then(([engine,video])=>{
        if(controller.signal.aborted)return
        url=URL.createObjectURL(video)
        const people=[...job.result!.people]
        people[0]={...people[0],endpoints:job.result!.curve?.map(x=>x.end)}
        release=engine.mount(frame.current!.contentWindow,people,url)
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message)})
    return ()=>{controller.abort();release?.();if(url)URL.revokeObjectURL(url)}
  },[ready,job.id])
  return <>{error&&<p role="alert">{error}</p>}<iframe title="500 人 3D 试映厅" allowFullScreen ref={frame} srcDoc={theater} onLoad={()=>setReady(true)}/></>
}

function Actual({job,refresh}:{job:Detail,refresh:()=>void}){
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false)
  const last=job.observations[0]
  const result=job.result!
  async function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault()
    const f=Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>
    setBusy(true)
    try{
      await api.post(path+'/'+job.id+'/observations',{...f,videoId:f.videoId.trim(),published:new Date(f.published).toISOString(),views:Number(f.views),stay2:Number(f.stay2),stay5:Number(f.stay5),paid:f.paid==='yes'})
      setMessage('已保存独立快照，原预测保持不变')
      refresh()
    }catch(e:any){setMessage(e.message)}finally{setBusy(false)}
  }
  return <section><h2>真实数据核对</h2><p>录入 TikTok 留存曲线上的两个百分数。每次保存均保留历史快照。</p>
    <form className="pr-form" onSubmit={submit}>
      <label>视频 ID<input name="videoId" required pattern="[0-9]{10,24}" defaultValue={last?.videoId} placeholder="TikTok 作品编号"/></label>
      <label>发布时间（本地）<input name="published" type="datetime-local" required defaultValue={last?new Date(Date.parse(last.published)-new Date(last.published).getTimezoneOffset()*60000).toISOString().slice(0,16):undefined}/></label>
      <label>目标市场<input required name="market" defaultValue={last?.market} maxLength={60}/></label>
      <label>流量类型<select name="paid" defaultValue={last?.paid?'yes':'no'}><option value="no">自然流量</option><option value="yes">含付费投流</option></select></label>
      <label>播放量<input type="number" name="views" min="1" required/></label>
      {[2,5].map(t=><label key={t}>{t} 秒留存率 %<input type="number" required name={'stay'+t} min="0" max="100" step="0.01"/></label>)}
      <button disabled={busy}>保存数据</button>
    </form><p role="status">{message}</p>
    {job.observations.map(o=><article key={o.created}>
      <strong>{o.market} · {o.views.toLocaleString()} 次播放 · {o.paid?'含投流':'自然'} · {date(o.created)}</strong>
      <p>作品 {o.videoId}　实际 2 秒跳出 {(100-o.stay2).toFixed(2)}%　5 秒留存 {o.stay5}%</p>
      绝对误差　2 秒 {Math.abs(result.drop2*100-100+o.stay2).toFixed(2)} 个百分点　5 秒 {Math.abs(result.stay5*100-o.stay5).toFixed(2)} 个百分点
    </article>)}
  </section>
}

function Workspace(){
  const initial=useRef(true)
  const report=useRef<HTMLDialogElement>(null)
  const [rows,list]=useState<Row[]>([]),[id,choose]=useState(''),[job,show]=useState<Detail>()
  const [file,setFile]=useState<File>(),[busy,setBusy]=useState(false),[error,fail]=useState('')
  const [health,setHealth]=useState<{ready:boolean,error?:string}>(),[tick,reload]=useState(0)
  const refresh=()=>reload(v=>v+1)
  useEffect(()=>{
    let live=true
    const poll=async()=>{
      try{
        const [r,d]=await Promise.all([api.get<Row[]>(path),id?api.get<Detail>(path+'/'+id):undefined])
        if(live){
          list(r);show(d)
          if(initial.current){
            initial.current=false
            const recent=r.find(x=>x.status==='done'||active(x))
            if(recent)choose(recent.id)
          }
        }
      }catch(e:any){if(live)fail(e.message)}
    }
    poll()
    api.get<{ready:boolean,error?:string}>(path+'/health').then(h=>{if(live)setHealth(h)}).catch(e=>{if(live)fail(e.message)})
    const timer=setInterval(()=>{if(!document.hidden)poll()},rows.some(active)?4000:30000)
    return ()=>{live=false;clearInterval(timer)}
  },[id,tick,rows.some(active)])
  function select(key:string){initial.current=false;choose(key);fail('');setFile(undefined)}
  async function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(!file||file.size>150*1024*1024)return fail('请选择 150 MB 以内的 MP4')
    const body=new FormData(e.currentTarget)
    body.set('video',file)
    setBusy(true);fail('')
    try{const r=await api.post<{id:string}>(path,body);select(r.id);refresh()}
    catch(e:any){fail(e.message)}finally{setBusy(false)}
  }
  const detail=job?.id===id?job:undefined
  const result=detail?.result
  const [compare,setCompare]=useState('')
  const other=rows.find(x=>x.id===compare&&x.id!==id)
  if(detail && result)return createPortal(
    <div className="pr pr-cinema">
      <div className="pr-toolbar">
        <button onClick={()=>select('')} aria-label="返回试映记录">‹　试映记录</button>
        <strong>{detail.name}</strong>
        <button onClick={()=>report.current?.showModal()}>分析与录入</button>
        <button onClick={()=>select('')}><Plus size={16}/>新建预测</button>
      </div>
      <Room job={detail}/>
      <dialog ref={report} aria-label="试映报告" onClick={e=>{if(e.target===e.currentTarget)report.current?.close()}}>
        <div className="pr-body">
          <div className="pr-toolbar"><h2>试映报告</h2><button onClick={()=>report.current?.close()}>返回影院</button></div>
          <section><h2>{detail.name}</h2><p>{detail.language} · {detail.category||'未分类'} · {detail.progress.toLocaleString()} 次推理 · 未经真实数据校准</p>
            <div className="pr-metrics">{[['2 秒跳出率',result.drop2],['2 秒留存率',1-result.drop2],['5 秒留存率',result.stay5]].map(([name,n])=><div key={name}>{name}<b>{pct(Number(n))}</b></div>)}</div>

            {result.curve&&<div className="pr-curve"><h2>分段模拟留存</h2>{result.curve.map(x=><div key={x.end}><span>{+x.end.toFixed(2)} 秒</span><progress max={500} value={x.count}/><b>{x.count} 人 · {(x.count/5).toFixed(1)}%</b></div>)}</div>}
            <p>{result.curve?'离场人数按模型概率取整抽样，节点之间的具体离场时间为动画模拟。':'旧记录仅覆盖前 5 秒，重新提交可预测全片。'}推理用时约 {Math.ceil((detail.finished-detail.started)/60000)} 分钟（含中断）。</p>
</section><section><h2>剪辑对照建议</h2>{result.tips.map(t=><p key={t}>{t}</p>)}
          <label>与另一条已完成的视频比较<select value={other?.id||''} onChange={e=>setCompare(e.target.value)}><option value="">选择记录</option>{rows.filter(r=>r.status==='done'&&r.id!==id).map(r=><option key={r.id} value={r.id}>{r.name} · {r.language}</option>)}</select></label>
          {other&&<p>当前视频相对所选记录　2 秒跳出 {((result.drop2-other.drop2!)*100).toFixed(2)} 个百分点　5 秒留存 {((result.stay5-other.stay5!)*100).toFixed(2)} 个百分点</p>}</section>
          <Actual job={detail} refresh={refresh}/>
        </div>
      </dialog>
    </div>,document.body)
  return <div className="pr">
    <header><div><small>AI SCREENING　 /　内部试映</small><h1>AI 视频预测</h1><p>500 个模拟画像 · 全片分段双向推理 · 未经真实数据校准</p></div>
    <button onClick={()=>select('')}><Plus size={17}/>新建预测</button></header>
    {error&&<p role="alert">{error}</p>}
    <div className="pr-body"><aside><h2>试映记录 <small>{rows.length}</small></h2>
      {rows.length===0&&<p>上传第一条视频后，可在这里查看任务和回放。</p>}
      {rows.map(r=><button className={id===r.id?'selected':''} key={r.id} onClick={()=>select(r.id)}>
        <strong>{r.name}</strong><span>{date(r.created)}</span><span>{r.status==='done'?'2s 跳出 '+pct(r.drop2!)+' · 5s 留存 '+pct(r.stay5!):status[r.status]+' · '+r.progress+' 次推理'}</span></button>)}</aside>
      <div className="pr-main">
      {!id?<section><h2><Film size={20}/> 新建试映</h2>
        <form onSubmit={submit}>
          <label className="pr-upload" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();setFile(e.dataTransfer.files[0])}}>
            <UploadCloud size={38}/><strong>{file?.name||'拖入视频，或点击选择文件'}</strong>
            <span>MP4 · H.264 · 5–180 秒 · 最大 150 MB</span>
            <input type="file" accept="video/mp4" onChange={e=>setFile(e.target.files?.[0])}/>
          </label>
          <div className="pr-form"><label>观众语言<select name="language">{['西班牙语','英语','中文','葡萄牙语','印尼语','泰语','越南语'].map(s=><option key={s}>{s}</option>)}</select></label>
          <label>商品类别（选填）<input name="category" maxLength={60} placeholder="例如 日用清洁"/></label></div>
          <p>前 2 秒和前 5 秒各做双向推理，再对在场观众分段预测至片尾。提交后可关闭页面，视频与结果将保存在内部服务器。</p>
          <p>{health?.ready?'● Gemma 4 E4B 已连接':health?.error||'正在检查本地模型…'} <button type="button" className="pr-link" onClick={refresh}>重新检测</button></p>
          <button disabled={busy||!file||!health?.ready||rows.some(active)}>{busy?'上传中…':rows.some(active)?'上一场仍在进行':'开始预测'}<ArrowUpRight size={17}/></button>
        </form></section>:!detail?<section>正在读取试映记录…</section>:<>
          <section><h2><Clapperboard size={20}/>{detail.name}</h2>
          <p>{detail.language} · {detail.category||'未分类'} · Gemma 4 E4B · {detail.duration?detail.duration.toFixed(1)+' 秒 · ':''}{status[detail.status]} · 已保存 {detail.progress.toLocaleString()} 次推理</p>
          <>{detail.progress<2000?<progress max={2000} value={detail.progress}/>:<p>正在分析后续片段，推理总数随在场人数变化。</p>}{detail.error&&<><p role="alert">{detail.error}</p><button onClick={()=>api.post(path+'/'+id+'/resume').then(refresh).catch(e=>fail(e.message))}>从已保存进度继续</button></>}</></section>
        </>}
      </div>
    </div>
  </div>
}
export default function PredictionPage(){
  const user=useAuthStore(s=>s.user)
  if(!user)return <p className="pr">请先登录内部账号查看试映记录。</p>
  return user.predictionAccess ? <Workspace key={user.id}/> : <p className="pr">仅已开通的内部账号可访问试映厅。</p>
}
