import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import JSZip from 'jszip';
import { ensureClip, clipName } from './automatic.mjs';
import { pad, checkPart, draftPart } from './story.mjs';
import { readDirector } from './store.mjs';
import { scriptWithShotEdits } from '../../shared/segmentScript.mjs';
import { buildSourceQuality } from './source-quality.mjs';
import { sourceFrames } from './source-frames.mjs';

const active=new Set();
const bad=(message,status=422)=>Object.assign(Error(message),{status});
const current=(store,id,version)=>{
  const row=version ? store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=?').get(id,version)
    : store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version DESC LIMIT 1').get(id);
  if (!row) throw bad('分段交付尚未完成或版本不存在',404);
  return JSON.parse(row.body);
};

// Deduplicate before copying multi-GB files, including two uploads finishing at once.
const pendingUploads = new WeakMap();
export async function uploadOnce(store, owner, body, create) {
  const staged=body?.staged==='true' || body?.staged===true;
  const automatic=body?.automatic==='true' || body?.automatic===true;
  if (!staged && !automatic) return create();
  if (staged && automatic) throw bad('请先保存原片，再选择创作流程');
  const start=()=>{
    if (automatic && body.analysisModel!=='mock-local' && body.workflow!=='analysis') {
      body.director=readDirector(body);
      for (const key of Object.keys(body)) if (/^director\d+$/.test(key)) delete body[key];
    }
    return create();
  };
  if (typeof body.operationId !== 'string' || !/^[\w-]{16,90}$/.test(body.operationId)) {
    if (staged) throw bad('缺少有效的上传编号');
    return start();
  }
  // A staged upload creates an immutable source, never a task. The later
  // choice of workflow has its own queue key and may not reuse an old POST.
  const operation=staged?'source:'+body.operationId:body.operationId;
  const previous=store.sql.prepare('SELECT project FROM delivery_uploads WHERE owner=? AND operation=?').get(owner,operation);
  if (previous) return store.project(previous.project);
  if (!pendingUploads.has(store)) pendingUploads.set(store,new Map());
  const uploads=pendingUploads.get(store), key=owner+':'+operation;
  if (uploads.has(key)) return uploads.get(key);
  const result=Promise.resolve().then(start).then(state=>{
    if (!staged) return state;
    store.sql.prepare('INSERT OR IGNORE INTO delivery_uploads(owner,operation,project) VALUES(?,?,?)').run(owner,operation,state.id);
    const saved=store.sql.prepare('SELECT project FROM delivery_uploads WHERE owner=? AND operation=?').get(owner,operation);
    return store.project(saved.project);
  });
  uploads.set(key,result);
  try { return await result; } finally { uploads.delete(key); }
}

export function autoEnqueue(store, worker, state, body, authorize) {
  if (body?.automatic!=='true' && body?.automatic!==true) return state;
  const analysisModel=String(body.analysisModel||'').trim();
  if (analysisModel!=='mock-local') {
    if (!authorize) throw bad('本地预览没有接入付费渠道');
    authorize(analysisModel);
  }
  const operation=typeof body.operationId==='string' && /^[\w-]{16,90}$/.test(body.operationId) ? body.operationId : state.id;
  const id=store.sql.transaction(()=>{
    const existing=store.sql.prepare('SELECT project FROM delivery_uploads WHERE owner=? AND operation=?').get(state.userId,operation);
    if (existing) return existing.project;
    store.enqueueBatch(state.id,'analysis','main',{automatic:true,analysisModel,goal:body.goal,limit:body.limit,
      ...(body.workflow==='analysis' && (body.storyWorkflow===true || body.storyWorkflow==='true')
        ? {storyWorkflow:true,depth:body.depth} : {}),
      language:body.language,workflow:body.workflow,director:body.director,requestKey:'automatic-'+state.id});
    store.sql.prepare('INSERT INTO delivery_uploads(owner,operation,project) VALUES(?,?,?)').run(state.userId,operation,state.id);
    return state.id;
  }).immediate();
  void worker.tick().catch(console.error);
  return store.project(id);
}

function editable(value,limit) {
  if (typeof value!=='string' || value.length>limit) throw bad('编辑内容无效或过长');
  return value.trim();
}

async function revise(doc, change, file, dir) {
  const i=change.index, p=doc.parts[i];
  if (!Number.isInteger(i) || !p) throw bad('片段不存在');
  if (change.action==='shotPrompt') {
    if (p.locked) throw bad('第 '+(i+1)+' 段已锁定，请先解锁');
    // One prompt belongs to the source shot, even if its director timeline
    // has several generated takes. Do not rebuild the part or its media.
    const shot=doc.shots.slice(p.first-1,p.last).find(s=>s.id===change.id);
    if (!shot) throw bad('当前段没有这条原片镜头');
    const text=editable(change.text,20000);
    if (text) shot.manualPrompt=text;
    else delete shot.manualPrompt;
    return;
  }
  if (change.action==='text') {
    const text=editable(change.text,100000);
    if (!text) throw bad('请保留本段正文');
    const edited=doc.shots.slice(p.first-1,p.last).filter(s=>s.manualPrompt);
    if (edited.length && change.includeShotEdits!==true) throw bad('本段含逐镜手改，请确认合并到整段导演稿',409);
    if (p.text!==text || edited.length) {
      delete p.directorGuide;
      delete p.directorReview;
      p.writing={};
    }
    p.text=text;
    p.errors=checkPart(p,doc);
    if (p.errors.length) throw bad(p.errors.join(' · '));
    // The approved whole text now owns these cues. Leaving a hidden shot
    // override would silently replace a later edit in the video request.
    for (const shot of edited) delete shot.manualPrompt;
    p.locked=true;
    return;
  }
  const affected=new Set([i]);
  const right=doc.parts[i+1];
  if (change.action==='boundary') {
    const end=change.last;
    if (!right || !Number.isInteger(end) || end<p.first || end>=right.last) throw bad('切点必须位于相邻两段之间');
    p.last=end; right.first=end+1;
    affected.add(i+1);
  } else if (change.action==='split') {
    const end=change.last;
    if (!Number.isInteger(end) || end<p.first || end>=p.last) throw bad('请选择本段内的完整镜头');
    const shared=p.manualBindings==='' ? {bindings:p.bindings,manualBindings:''} : {};
    doc.parts.splice(i+1,0,{sourceOnly:p.sourceOnly,first:end+1,last:p.last,reason:'手动拆分',method:'人工',risks:[],...shared});
    p.last=end; affected.add(i+1);
  } else if (change.action==='merge') {
    const shared=right?.manualBindings==='' && right.bindings===p.bindings;
    if (!right || right.locked || (right.bindings && !shared) || right.product) throw bad('下一段含锁定内容或素材，请先保留原版本并解除锁定或绑定');
    p.last=right.last; doc.parts.splice(i+1,1);
  } else if (change.action==='line') {
    const line=doc.lines.find(l=>l.id===change.id && l.end>p.start && l.start<p.end);
    if (!line) throw bad('当前段没有这条对白');
    const speaker=editable(change.speaker,80), text=editable(change.text,4000);
    if (!speaker || !text || /[“”]/.test(text)) throw bad('请填写说话人及不带外层引号的原文');
    if (text!==line.text && change.approve!==true) throw bad('改写原文前请确认新文案');
    Object.assign(line,{text,speaker,review:false,approved:true,kind:change.kind==='旁白'?'旁白':'对白'});
    doc.parts.forEach((part,n)=>{if(line.end>part.start && line.start<part.end) affected.add(n);});
    for (const s of doc.shots.filter(s=>line.shotIds.includes(s.id))) {
      const own=doc.lines.filter(l=>l.shotIds[0]===s.id);
      s.caption=own.map(l=>l.text).join('\n'); s.speaker=own.map(l=>l.speaker).join('、');
    }
  } else if (change.action==='settings') {
    p.target=Number(change.target);
    p.bindings=editable(change.bindings,8000); p.product=editable(change.product,2000);
    if (/@视频/.test(p.bindings) || /@/.test(p.product)) throw bad('请只在绑定表填写图片、场景或网站标签');
    p.manualBindings=p.bindings;
  } else if (change.action==='unlock') {
    p.locked=false; return;
  } else throw bad('不支持的修订操作');
  const m=JSON.parse(await fs.readFile(path.join(dir,'media.json'),'utf8'));
  for (const n of affected) {
    const old=doc.parts[n];
    if (old.locked) throw bad('第 '+(n+1)+' 段已锁定，重新编排前请先解锁');
    const regroup=['boundary','split','merge'].includes(change.action);
    const first=doc.shots[old.first-1], last=doc.shots[old.last-1];
    const target=regroup ? Math.min(doc.settings.limit,Number((last.end-first.start).toFixed(3))) : old.target;
    const group={sourceOnly:old.sourceOnly,first:old.first,last:old.last,reason:regroup?'人工调整完整镜头边界':old.reason,
      title:regroup?first.title:old.title,method:regroup?'人工':old.method,
      previous:doc.shots[old.first-2]?.stateOut,next:doc.shots[old.last]?.stateIn,
      bindings:old.bindings,manualBindings:old.manualBindings,product:old.product,risks:[]};
    if (regroup && old.bindings) group.risks.push('切点变化，请复核本段素材');
    // A new cut, timing, binding or line invalidates the old blocking and beats.
    // Keep the original writing in the previous delivery version for restore.
    if (old.writing?.shots?.length || old.directorGuide) group.risks.push('分段、对白或素材已调整，请重新精修本段导演稿');
    const part=draftPart(doc,group,target,doc.settings);
    part.check=await ensureClip(file,m,part,dir);
    part.errors=checkPart(part,doc);
    doc.parts[n]=part;
  }
}

import { installStory } from './story-api.mjs';

export function installDelivery(router, prefix, store, wrap, authorize, {worker, authorizeModel, runStoryModel} = {}) {
  installStory(router, prefix, store, wrap, authorize, runStoryModel, active);
  const endpoint=prefix+'/projects/:id/delivery';
  function open(req) {
    const project=store.project(req.params.id);
    authorize?.(project,req);
    const folder=path.join(store.root,project.id);
    return {id:project.id,file:path.join(folder,'source.mp4'),dir:path.join(folder,'delivery')};
  }
  router.get(endpoint,wrap((req,res)=>{
    const {id}=open(req);
    const first = req.query.source==='1' ? store.sql.prepare('SELECT min(version) AS v FROM delivery_versions WHERE project=?').get(id)?.v : undefined;
    const version = req.query.version === undefined ? first : Number(req.query.version);
    if (version!==undefined && (!Number.isSafeInteger(version)||version<1)) throw bad('无效的历史版本');
    const doc=current(store,id,version);
    // Recompute on read for historical films too. Never rewrite the original delivery.
    if (req.query.source==='1') doc.sourceQuality=buildSourceQuality(doc);
    res.json(doc);
  }));
  router.get(endpoint+'/director',wrap((req,res)=>{
    const {id}=open(req);
    res.json(store.directorStatus(id));
  }));
  router.get(endpoint+'/source-frames/:shot',wrap(async(req,res)=>{
    const {id,file,dir}=open(req);
    const doc=current(store,id,1);
    const shot=doc.shots?.find(s=>String(s.id)===req.params.shot);
    if(!shot)throw bad('找不到对应的原片镜头',404);
    res.setHeader('Cache-Control','private, no-store');
    res.json(await sourceFrames(file,dir,shot,doc.media));
  }));
  router.post(endpoint+'/video-fit',wrap((req,res)=>{
    const {id}=open(req);
    if(active.has(id))throw bad('正在修订片段，请稍后再试',409);
    res.json(store.fitSegments(id,req.body,model=>authorizeModel?.(model,req)));
  }));
  router.post(endpoint+'/director',wrap((req,res)=>{
    const {id}=open(req);
    if (active.has(id)) throw bad('正在修订片段，请稍后再试',409);
    if (!worker || !authorizeModel) throw bad('本地预览没有接入付费渠道');
    const status=store.enqueueDirector(id,req.body,model=>authorizeModel(model,req));
    res.json(status);
    if (status.status==='queued') void worker.tick().catch(console.error);
  }));
  router.post(endpoint,wrap(async(req,res)=>{
    const {id,file,dir}=open(req);
    const plan=store.project(id).plan;
    if (plan?.screenplay || plan?.storyWorkflow) throw bad('原片记录已归档，请在剧情改编中修改剧本',409);
    if (store.directorBusy(id)) throw bad('导演稿正在生成，完成后再编辑',409);
    store.assertRenderIdle(id);
    if (active.has(id) || active.size>=2) throw bad('正在处理片段，请稍后再试',409);
    const before=current(store,id);
    const originalVersion=before.version;
    if (req.body?.version!==originalVersion) throw bad('进度已更新，请重新载入后再编辑',409);
    active.add(id);
    try {
      if (req.body.action==='restore' && (!Number.isSafeInteger(req.body.restoreVersion) || req.body.restoreVersion<1)) throw bad('无效的版本');
      const doc=req.body.action==='restore' ? current(store,id,Number(req.body.restoreVersion)) : before;
      if (req.body.action!=='restore') await revise(doc,req.body,file,dir);
      doc.version=originalVersion+1;
      if (doc.audit && req.body.action!=='shotPrompt' && req.body.action!=='restore') {
        doc.audit.clips=doc.parts.filter(p=>p.check).length;
        doc.audit.review=doc.parts.filter(p=>p.risks.length||p.errors.length).length;
      }
      store.sql.transaction(()=>{
        if (store.project(id).plan?.screenplay || store.directorBusy(id) || current(store,id).version!==originalVersion) throw bad('进度冲突，请重新载入',409);
        store.assertRenderIdle(id);
        store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)').run(id,doc.version,JSON.stringify(doc));
      }).immediate();
      res.json(doc);
    } catch(e) {
      if (e.code || /Command failed/.test(e.message)) throw bad('无法完成本次修订，请检查原片、转码和存储空间');
      throw e;
    } finally {active.delete(id);}
  }));
  router.get(endpoint+'/clip/:number',wrap(async(req,res)=>{
    const {id,dir}=open(req);
    const doc=current(store,id,Number(req.query.version));
    const part=doc.parts[Number(req.params.number)-1];
    if (!part) throw bad('片段不存在',404);
    const file=path.join(dir,clipName(part));
    if (!(await fs.stat(file).catch(()=>null))?.size) throw bad('原速片段缺失',404);
    if (req.query.download==='1') res.attachment('Part'+pad(Number(req.params.number))+'.mp4');
    res.type('video/mp4').sendFile(file,{cacheControl:false});
  }));
  router.get(endpoint+'/archive',wrap(async(req,res)=>{
    const {id,dir}=open(req);
    const doc=current(store,id,Number(req.query.version));
    const zip=new JSZip(), index=[];
    // Existing integrations consume a fixed list of files. The source study
    // explicitly opts in when exporting an older analysis with its report.
    if (doc.settings?.depth || req.query.quality==='1') {
      zip.file('source-quality.json',JSON.stringify(buildSourceQuality(doc),null,2));
    }
    for (const [i,p] of doc.parts.entries()) {
      const file=path.join(dir,clipName(p));
      if (!p.text || !p.check || checkPart(p,doc).length || !(await fs.stat(file).catch(()=>null))?.size) {
        throw bad('第 '+(i+1)+' 段缺少有效文件或校验未通过');
      }
      const name='Part'+pad(i+1);
      index.push({name,mp4:name+'.mp4',txt:name+'.txt',start:p.start,end:p.end,target:p.target,
        firstFrame:p.firstFrame,endFrame:p.endFrame,check:p.check,risks:p.risks,reason:p.reason,timeline:p.timeline});
    }
    for (const [i,p] of doc.parts.entries()) {
      const name=index[i].name;
      zip.file(name+'.mp4',createReadStream(path.join(dir,clipName(p))));
      zip.file(name+'.txt','\uFEFF'+p.text);
      const effective=scriptWithShotEdits(p,doc.shots.slice(p.first-1,p.last));
      if (!p.sourceOnly && effective!==p.text) zip.file('effective-prompts/'+name+'.txt','\uFEFF'+effective);
    }
    for (const [i,shot] of doc.shots.entries()) {
      if (!shot.manualPrompt) continue;
      const id=/^\d+[a-z]?$/.test(shot.id) ? shot.id : pad(i+1);
      zip.file('manual-prompts/S'+id+'.txt','\uFEFF'+shot.manualPrompt);
    }
    for (const [name,data] of Object.entries({index,shots:doc.shots,dialogue:doc.lines,segments:{format:'automatic-delivery-v1',project:id,...doc}})) {
      zip.file(name+'.json',JSON.stringify(data,null,2));
    }
    res.attachment('delivery-v'+doc.version+'.zip');
    await pipeline(zip.generateNodeStream({type:'nodebuffer',streamFiles:true,compression:'STORE'}),res);
  }));
}
