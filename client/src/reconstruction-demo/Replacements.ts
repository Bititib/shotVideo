import type { Director } from './AutoDelivery';

export const categories={person:'人物',product:'商品',scene:'场景',prop:'道具'} as const;
export type Category=keyof typeof categories;
export type Subject={id:string;kind?:Category;name:string;appearance:string;referenceShotId?:string;referenceShotIds?:string[]};
type Shot={id:string;characters:string[];title?:string;shotSize?:string;start?:number;end?:number};
export type AnalyzedProject={
  id:string;hasSource?:boolean;plan:{characters:Subject[];shots:Shot[]};
  assets?:{role:Record<string,{confirmed?:boolean;file?:string|null;outdated?:boolean}>};
};

export function sourceAssets(project:AnalyzedProject){
  const byRole=new Map<string,Shot[]>();
  for(const shot of project.plan.shots){
    for(const id of new Set(shot.characters||[])){
      if(!byRole.has(id))byRole.set(id,[]);
      byRole.get(id)!.push(shot);
    }
  }
  return project.plan.characters.map(role=>{
    const shots=byRole.get(role.id)??[];
    const kind=role.kind??'person';
    // A shot boundary can be a cutaway. Prefer a sustained close shot of the principal subject.
    const preferred=shots.filter(s=>kind==='person' ? s.characters[0]===role.id && /近景|特写/.test(s.shotSize||'')
      : kind==='product' && /包装展示|包装特写|产品特写/.test(s.title||''))
      .sort((a,b)=>((b.end??0)-(b.start??0))-((a.end??0)-(a.start??0)));
    const reference=[role.referenceShotId,preferred[0]?.id,...(role.referenceShotIds??[])].find(id=>id&&shots.some(s=>s.id===id))||shots[0]?.id;
    const chosen=project.assets?.role[role.id];
    const file=chosen?.confirmed&&!chosen.outdated&&chosen.file;
    const image=file || (project.hasSource!==false&&reference?'/demo/projects/'+encodeURIComponent(project.id)+'/original/'+encodeURIComponent(reference):'');
    return {...role,kind,count:shots.length,reference,image,adopted:!!file};
  });
}

export type Change = {sourceRoleId:string;kind:'person'|'product';from:string;to:string;image?:string};
export function bindChanges(rows:Change[], base:Director){
  const images=base.images.slice();
  const replacements:NonNullable<Director['replacements']>=[];
  const instructions:string[]=[];
  const counts={person:0,product:0};
  let issue='';
  for(const row of rows){
    const {kind,image}=row;
    const from=row.from.trim(), to=row.to.trim();
    const n=++counts[kind];
    const name=categories[kind];
    if(!to&&!image)issue||='请为「'+from+'」填写新设定或添加参考图。';
    if([from,to].some(v=>v.includes('@视频')))issue||='请勿在替换内容中使用原片保留标签。';
    const tag=image?'@'+name+n:'';
    if(image)images.push({tag,dataUrl:image,description:(to||'图中的'+name)+'，用于替换'+(from||'原片'+name)});
    replacements.push({kind,from,to,tag,sourceRoleId:row.sourceRoleId});
    instructions.push('将'+(from?'原片'+name+'「'+from+'」':'原片中的'+name)+'替换为'+
      (to?'「'+to+'」':'参考图中的'+name)+(tag?'，外观以 '+tag+' 为准':'')+'。');
  }
  if(images.length>8)issue='替换图和其他参考图合计最多 8 张。';
  const brief=[base.brief,...instructions].filter(Boolean).join('\n');
  if(brief.length>12000)issue='改编和替换要求合计不能超过 12000 字。';
  if(!replacements.length)return {director:base,issue,hasChanges:false};
  return {director:{...base,brief,images,replacements},issue,hasChanges:true};
}
