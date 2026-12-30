import React, {useEffect, useState} from 'react';
import {ArrowUpRight, Play} from 'lucide-react';
import type {Segment} from './SegmentStudio';

const clock=(n:number)=>[Math.floor(n/60),Math.floor(n%60)].map(x=>String(x).padStart(2,'0')).join(':');

export function FilmChapters({parts,player,project,onEdit}:{
  parts:Segment[];player:React.RefObject<HTMLVideoElement|null>;project:string;onEdit:(s:Segment)=>void
}){
  const [time,setTime]=useState(0);
  const [length,setLength]=useState(0);
  useEffect(()=>{
    const video=player.current;
    if(!video)return;
    const sync=()=>{setTime(video.currentTime);setLength(video.duration||0)};
    sync();
    video.addEventListener('timeupdate',sync);
    video.addEventListener('loadedmetadata',sync);
    return ()=>{video.removeEventListener('timeupdate',sync);video.removeEventListener('loadedmetadata',sync)};
  },[player]);
  let offset=0;
  const chapters=parts.map(part=>{
    const start=offset;
    offset+=part.target;
    return {part,start};
  });
  const active=chapters.reduce((selected,c,n)=>time>=c.start?n:selected,0);
  return <section className="film-chapters" aria-label="成片分段检查">
    <header><h3>分段检查</h3><small>{clock(time)} / {clock(length||offset)}</small></header>
    <div>{chapters.map(({part,start},idx)=>{
      const name=String((part.parentIndex??idx)+1).padStart(2,'0')+(part.piece?'.'+part.piece:'')+'　'+part.title;
      return <div className="film-chapter" key={part.id} data-playing={idx===active}>
        <button type="button" aria-label={'播放第 '+name} aria-current={idx===active?'true':undefined} onClick={()=>{
          if(!player.current)return;
          player.current.currentTime=start;
          void player.current.play().catch(()=>{/* Native controls remain available. */});
        }}>
          <img alt="" loading="lazy" src={'/demo/projects/'+project+'/original/'+part.shotIds[0]+'?frame=asset'}/>
          <Play/><span>{name}</span><small>{clock(start)} · {part.target} 秒</small>
        </button>
        <button aria-label={'调整第 '+name} onClick={()=>onEdit(part)}>调整<ArrowUpRight/></button>
      </div>;
    })}</div>
  </section>;
}
