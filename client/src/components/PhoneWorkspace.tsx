import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Home, Image, Video, ArrowUpRight, Library, UserRound, ChevronRight, PlaySquare, Clapperboard, LayoutGrid, Play, Music, FileText, History, ArrowLeft, Menu } from 'lucide-react';
import { contentApi } from '../api/content';
import { useAuthStore } from '../stores/authStore';
import BrandMark from './BrandMark';
import './PhoneWorkspace.css';

const nav = [
  ['/', '首页', Home], ['/app/image-gen', '图片', Image], ['/app/video', '视频', Video],
  ['/app/works', '作品', Library], ['/app/profile', '我的', UserRound],
] as const;
export function PhoneNav() {
  const { isAuthenticated, openLoginModal } = useAuthStore();
  return <nav className="ph-nav" aria-label="快捷导航">{nav.map(([to,label,Icon]) =>
    <NavLink key={to} end to={to==='/app/works'?to+'?page=1':to} onClick={event=>{
      if(!isAuthenticated && (to==='/app/works'||to==='/app/profile')) {event.preventDefault();openLoginModal();}
    }}><Icon size={21}/>{label}</NavLink>)}</nav>;
}

export function PhoneHeader({menu,section}:{menu:()=>void;section?:string}) {
  const {pathname} = useLocation();
  const {user,isAuthenticated,openLoginModal} = useAuthStore();
  const type = pathname==='/app/video' ? 'video' : pathname==='/app/image-gen' ? 'image' : '';
  const title = nav.find(([to])=>to===pathname)?.[1] || section;
  return <header className="ph-top">
    {title && pathname!=='/' ? <><Link to="/" aria-label="返回首页"><ArrowLeft size={21}/></Link><strong>{title}{type?'生成':''}</strong></>
      : <><button onClick={menu} aria-label="打开导航菜单">{pathname==='/'?<BrandMark/>:<Menu size={21}/>}</button><strong>灵序 AI</strong></>}
    <div className="ph-top-end">
      {type ? <Link to={'/app/works?type='+type} onClick={e=>{if(!isAuthenticated){e.preventDefault();openLoginModal()}}}><History size={21}/><span className="ph-sr">历史记录</span></Link>
        : pathname==='/' ? isAuthenticated ? <Link className="ph-avatar" to="/app/profile" aria-label="个人中心">{user?.username?.slice(0,1)||<UserRound size={18}/>}</Link> : <button onClick={()=>openLoginModal()}>登录</button>
        : title ? <button onClick={menu} aria-label="打开导航菜单"><Menu size={21}/></button> : !isAuthenticated && <button onClick={()=>openLoginModal()}>登录</button>}
    </div>
  </header>;
}

function videoPreview(url:string) {
  return (url.startsWith('/') ? url : '/api/video/play?url='+encodeURIComponent(url))+'#t=0.1';
}

type Recent = {id:number; type:string; title:string; resultUrl?:string; status:string};
export function PhoneHome({menu}:{menu:()=>void;key?:number}) {
  const {user,openLoginModal}=useAuthStore();
  const [recent,setRecent]=useState<Recent[]>([]);
  const [state,setState]=useState('正在读取作品…');
  useEffect(()=>{
    if(!user)return;
    const ctrl=new AbortController();
    contentApi.getMyContents({pageSize:3,source:'web'},ctrl.signal).then(res=>{
      if(!ctrl.signal.aborted){setRecent(res.items.slice(0,3));setState('还没有作品，从上方选择一种方式开始创作吧。');}
    }).catch(()=>{if(!ctrl.signal.aborted)setState('暂时无法读取作品，请进入作品页刷新。');});
    return ()=>ctrl.abort();
  },[user?.id]);
  return <div className="ph-home">
    <h1>今天想创作什么？</h1>
    <div className="ph-covers">
      <Link to="/app/video">视频生成<ArrowUpRight/></Link>
      <Link to="/app/image-gen">图片生成</Link>
      <Link to="/app/canvas">无限画布<svg viewBox="0 0 90 44" aria-hidden="true"><path d="M6 37L33 9L56 28L83 6" stroke="currentColor" fill="none"/>{[[6,37],[33,9],[56,28],[83,6]].map(([x,y])=><circle key={x} cx={x} cy={y} r="3" fill="currentColor"/>)}</svg></Link>
    </div>
    <div className="ph-tools">
      <Link to="/app"><PlaySquare/>视频分析</Link><Link to="/app/image"><Image/>图片反推</Link>
      <Link to="/app/video/studio"><Clapperboard/>分镜</Link><button onClick={menu}><LayoutGrid/>更多</button>
    </div>
    <div className="ph-heading"><h2>最近作品</h2><Link to="/app/works?page=1" onClick={e=>{if(!user){e.preventDefault();openLoginModal()}}}>全部<ChevronRight size={16}/></Link></div>
    {!user ? <button className="ph-empty" onClick={()=>openLoginModal()}>登录后查看你的作品</button> : recent.length===0 ? <p className="ph-empty">{state}</p> :
      <div className="ph-recent">{recent.map(item=><Link to={'/app/works?open='+item.id} key={item.id} aria-label={item.title||'查看作品'}>
        {item.type==='image'&&item.resultUrl?<img alt="" src={item.resultUrl}/>:item.type==='video'&&item.resultUrl?<><video preload="metadata" playsInline muted src={videoPreview(item.resultUrl)}/><Play size={20}/></>:<>
          {['audio','music','tts'].includes(item.type)?<Music/>:<FileText/>}<span>{['queued','processing'].includes(item.status)?'生成中':item.status==='failed'?'失败':item.title||'查看详情'}</span></>}
      </Link>)}</div>}
  </div>;
}
