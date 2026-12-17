import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Undo2, X } from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { api } from '../api/client';
import { undoEvent } from '../api/generationUndo';
import './GenerationUndo.css';

type Pending={id:number;due:number;title?:string;type?:string};
export default function GenerationUndo(){
  const userId=useAuthStore(s=>s.user?.id);
  return userId ? <Windows key={userId}/> : null;
}

function Windows(){
  const [items,setItems]=useState<Pending[]>([]);
  const [now,setNow]=useState(Date.now);
  const [busy,setBusy]=useState<number[]>([]);
  const [message,setMessage]=useState('');
  const [last,setLast]=useState<Pending>();
  const navigate=useNavigate();
  const {pathname}=useLocation();
  useEffect(()=>{
    let version=0;
    const refresh=()=>{
      const request=++version;
      const start=Date.now();
      api.get<{items:Pending[];serverNow:number}>('/contents/undo-window').then(data=>{
        if(version!==request || !Array.isArray(data.items))return;
        setNow(Date.now());
        setItems(data.items.map(item=>({...item,due:start+item.due-data.serverNow})));
      }).catch(()=>{ /* live SSE countdown remains available */ });
    };
    const receive=(e:Event)=>{
      const {contentId,undoUntil,serverNow}=(e as CustomEvent).detail;
      setNow(Date.now());
      setItems(rows=>[...rows.filter(i=>i.id!==contentId),{id:contentId,due:Date.now()+undoUntil-serverNow}]);
      refresh();
    };
    refresh();
    window.addEventListener(undoEvent,receive);
    window.addEventListener('focus',refresh);
    return ()=>{version++;window.removeEventListener(undoEvent,receive);window.removeEventListener('focus',refresh)};
  },[]);
  useEffect(()=>{
    if(!items.length)return;
    const timer=setInterval(()=>{const t=Date.now();setNow(t);setItems(rows=>rows.some(i=>i.due<=t)?rows.filter(i=>i.due>t):rows)},200);
    return ()=>clearInterval(timer);
  },[items.length]);
  useEffect(()=>{
    if(!message)return;
    const timer=setTimeout(()=>setMessage(''),7000);
    return ()=>clearTimeout(timer);
  },[message,last]);
  async function undo(item:Pending){
    setBusy(ids=>[...ids,item.id]);
    try{
      await api.post('/contents/'+item.id+'/undo');
      setItems(rows=>rows.filter(i=>i.id!==item.id));
      setLast(item);setMessage('已撤销 #'+item.id+'，预扣已全额退回');
      void useAuthStore.getState().fetchProfile().catch(()=>{});

    }catch(e:any){
      setLast(undefined);setMessage(e.message||'未能确认撤销结果，请查看生成记录');
    }
    finally{setBusy(ids=>ids.filter(id=>id!==item.id))}
  }
  if(!items.length&&!message)return null;
  return <aside className={'undo-tray'+(pathname==='/app/canvas'?' on-canvas':'')} aria-label="发送撤销">
    {items.map(i=><div key={i.id}>
      <span><strong>{Math.max(1,Math.ceil((i.due-now)/1000))} 秒后发送 · #{i.id}</strong>
      <small>{i.title||'尚未提交上游，撤销全额退款'}</small></span>
      <button disabled={busy.includes(i.id)} onClick={()=>undo(i)}><Undo2 size={16}/>撤销</button>
    </div>)}
    {message && <div role="status"><span>{message}</span>
      {last && pathname!=='/app/canvas' && <button onClick={()=>{setMessage('');navigate('/app/works?open='+last.id+'&page=1')}}>查看原稿</button>}
      <button aria-label="关闭通知" onClick={()=>setMessage('')}><X size={16}/></button></div>}
  </aside>
}
