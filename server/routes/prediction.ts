import { audience } from '../services/survival.js'
import { canPredict, predictionsEnabled as enabled } from '../services/predictionAccess.js'
import { Router } from 'express'
import multer from 'multer'
import { randomUUID, createHash } from 'node:crypto'
import { createReadStream, mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { sqlite } from '../db/index.js'
import { authMiddleware, type AuthRequest } from '../middleware/auth.js'
import { checkModel, extract, infer, model, panel, settings, summarize, version } from '../services/prediction.js'

const db=sqlite
function ensureTables(){
  db.exec(`
CREATE TABLE IF NOT EXISTS prediction_jobs(
 id TEXT PRIMARY KEY, owner INTEGER NOT NULL, name TEXT, language TEXT, category TEXT, sha TEXT,
 version TEXT, created INTEGER, started INTEGER, finished INTEGER, status TEXT, progress INTEGER DEFAULT 0,
 error TEXT, duration REAL, setup TEXT, result TEXT, lease TEXT, expires INTEGER,
 UNIQUE(owner,sha,language,version));
CREATE TABLE IF NOT EXISTS prediction_votes(
 job TEXT, seq INTEGER, response TEXT, raw TEXT, PRIMARY KEY(job,seq), UNIQUE(job,response));
CREATE TABLE IF NOT EXISTS prediction_observations(
 job TEXT, created INTEGER, payload TEXT, PRIMARY KEY(job,created));
CREATE TABLE IF NOT EXISTS prediction_calibrations(
 job TEXT, version TEXT, created INTEGER, payload TEXT, PRIMARY KEY(job,version));
`)
}
const directory=()=>resolve('data','prediction-private')
const media=(id:string)=>resolve(directory(),id)
const one=(sql:string,...args:any[])=>db.prepare(sql).get(...args) as any
const query=(sql:string,...args:any[])=>db.prepare(sql).all(...args) as any[]
const exec=(sql:string,...args:any[])=>db.prepare(sql).run(...args)
function allowed(req:AuthRequest){
  return canPredict(req.userId,req.userRole)
}
const nextJob=db.transaction(()=>{
  const now=Date.now()
  if(one("SELECT id FROM prediction_jobs WHERE status='running' AND expires>?",now))return
  const job=one("SELECT * FROM prediction_jobs WHERE status IN ('queued','running') ORDER BY created LIMIT 1")
  if(!job)return
  job.lease=randomUUID()
  exec("UPDATE prediction_jobs SET status='running',lease=?,expires=?,started=coalesce(started,?) WHERE id=?",job.lease,now+60000,now,job.id)
  return job
})
async function processJob(job:any){
  const {id,lease}=job
  const heartbeat=setInterval(()=>exec('UPDATE prediction_jobs SET expires=? WHERE id=? AND lease=?',Date.now()+60000,id,lease),15000)
  let stage='检查模型'
  try{
    const info=await checkModel()
    stage='解析视频'
    const checksum=createHash('sha256')
    for await(const chunk of createReadStream(media(id)))checksum.update(chunk)
    if(checksum.digest('hex')!==job.sha)throw Error('原片校验不一致，已停止推理')
    const {duration,stages}=await extract(media(id))
    const setup=JSON.stringify({model:info,settings,panel,version,windows:stages.map(({media,...s})=>s),cost:0})
    if(job.version!==version||job.setup&&job.setup!==setup)throw Error('模型、画像或视频版本变化，已停止合并')
    exec('UPDATE prediction_jobs SET setup=?,duration=? WHERE id=? AND lease=?',setup,duration,id,lease)
    const rows=query('SELECT raw FROM prediction_votes WHERE job=? ORDER BY seq',id).map(r=>JSON.parse(r.raw))
    let seq=0
    async function collect(index:number,window:typeof stages[number]){
      const i=seq++
      stage='第 '+window.end+' 秒 · 推理 '+(i+1)
      if(rows[i])return rows[i]
      const vote=await infer(index,window,job.language)
      db.transaction(()=>{
        if(!exec('UPDATE prediction_jobs SET progress=? WHERE id=? AND lease=?',i+1,id,lease).changes)throw Error('任务已转交')
        exec('INSERT INTO prediction_votes VALUES(?,?,?,?)',id,i,vote.responseId,JSON.stringify(vote))
      })()
      rows.push(vote)
      return vote
    }
    for(let i=0;i<2000;i++)await collect(i,stages[i<1000?0:1])
    const result=summarize(rows.slice(0,2000))
    const simulation=audience(result.people)
    for(const window of stages.slice(2)){
      const block=[]
      for(const v of simulation.current()){
        for(const k of [0,1])block.push(await collect(1000+2*(v.id-1)+k,window))
      }
      simulation.advance(window.end,block)
    }
    stage='汇总全片概率'
    if(seq!==rows.length)throw Error('回执数与计划不匹配')
    const final={...result,curve:simulation.curve}
    exec("UPDATE prediction_jobs SET result=?,status='done',finished=?,lease=NULL WHERE id=? AND lease=?",JSON.stringify(final),Date.now(),id,lease)
  }catch(e:any){
    exec("UPDATE prediction_jobs SET status='failed',error=?,finished=?,lease=NULL WHERE id=? AND lease=?",stage+' · '+e.message.slice(0,250),Date.now(),id,lease)
  }finally{clearInterval(heartbeat)}
}
let busy=false, timer:ReturnType<typeof setInterval>|undefined
export async function drain(){
  if(!enabled()||busy)return
  busy=true
  try{
    let job
    while((job=nextJob.immediate()))await processJob(job)
  }finally{busy=false}
}
export function startPredictions(){
  if(!enabled()||timer)return
  ensureTables()
  if(process.env.NODE_ENV!=='test'){
    const tick=()=>drain().catch(e=>console.error('prediction queue',e.message))
    timer=setInterval(tick,10000)
    timer.unref()
    tick()
  }
}

const router=Router()
export const predictionRouter=router
router.use(authMiddleware)
router.get('/access',(req:AuthRequest,res)=>res.json({allowed:allowed(req)}))
router.use((req:AuthRequest,res,next)=>{
  res.setHeader('Cache-Control','private, no-store')
  if(!allowed(req))return res.status(403).json({error:'仅已开通的内部账号可访问试映厅'})
  next()
})
router.get('/health',async(_req,res)=>{
  try{await checkModel();res.json({ready:true,model})}
  catch(e:any){res.json({ready:false,error:e.message})}
})
const columns='id,name,category,language,created,started,finished,status,progress,error,duration,version'
router.get('/',(req:AuthRequest,res)=>{
  res.json(query('SELECT '+columns+',json_extract(result,\'$.drop2\') drop2,json_extract(result,\'$.stay5\') stay5 FROM prediction_jobs WHERE owner=? ORDER BY created DESC',req.userId))
})
const upload=multer({storage:multer.diskStorage({
  destination(_req,_file,cb){mkdirSync(directory(),{recursive:true});cb(null,directory())},
  filename(_req,_file,cb){cb(null,randomUUID())}
}),limits:{fileSize:150*1024*1024,files:1,fields:2,fieldSize:256}}).single('video')
router.post('/',(req:AuthRequest,res)=>{
  upload(req,res,async err=>{
    if(err||!req.file)return res.status(400).json({error:err?.message||'请选择视频'})
    const {filename:id,path,originalname}=req.file
    let saved=false
    try{
      const {language,category}=req.body
      if(!originalname.toLowerCase().endsWith('.mp4'))return res.status(400).json({error:'仅支持 MP4 文件'})
      if(!['西班牙语','英语','中文','葡萄牙语','印尼语','泰语','越南语'].includes(language)||typeof category!=='string'||category.length>60)
        return res.status(400).json({error:'检查目标语言和商品类别'})
      const h=createHash('sha256')
      for await(const chunk of createReadStream(path))h.update(chunk)
      const sha=h.digest('hex')
      const existing=one('SELECT id FROM prediction_jobs WHERE owner=? AND sha=? AND language=? AND version=?',req.userId,sha,language,version)
      if(existing)return res.json(existing)
      if(one("SELECT id FROM prediction_jobs WHERE owner=? AND status IN ('queued','running')",req.userId))
        return res.status(409).json({error:'当前账号已有排队或推理中的视频'})
      const name=Buffer.from(originalname,'latin1').toString('utf8').slice(0,180)
      exec("INSERT INTO prediction_jobs(id,owner,name,language,category,sha,version,created,status) VALUES(?,?,?,?,?,?,?,?,'queued')",id,req.userId,name,language,category,sha,version,Date.now())
      saved=true
      res.status(202).json({id})
    }catch(e:any){res.status(500).json({error:'保存试映任务失败 '+(e.code||'')})}
    finally{if(!saved)rmSync(path,{force:true})}
  })
})
router.use('/:id',(req:AuthRequest,res,next)=>{
  const job=one('SELECT '+columns+',sha,result FROM prediction_jobs WHERE id=? AND owner=?',req.params.id,req.userId)
  if(!job)return res.status(404).json({error:'未找到试映记录'})
  res.locals.job=job
  next()
})
router.get('/:id',(_req,res)=>{
  const job=res.locals.job
  const history=(table:string)=>query('SELECT created,payload FROM '+table+' WHERE job=? ORDER BY created DESC',job.id).map(r=>({...JSON.parse(r.payload),created:r.created}))
  res.json({...job,result:JSON.parse(job.result),observations:history('prediction_observations'),calibrations:history('prediction_calibrations')})
})
router.get('/:id/video',(_req,res)=>{
  res.type('video/mp4').sendFile(media(res.locals.job.id),{cacheControl:false})
})
router.post('/:id/resume',(_req,res)=>{
  const {id}=res.locals.job
  if(!exec("UPDATE prediction_jobs SET status='queued',error=NULL,finished=NULL WHERE id=? AND status='failed' AND NOT EXISTS(SELECT 1 FROM prediction_jobs WHERE owner=? AND status IN ('queued','running'))",id,(_req as AuthRequest).userId).changes)
    return res.status(409).json({error:'仅允许在空闲时继续失败的任务'})
  res.json({id})
})
const percent=(n:any)=>typeof n==='number'&&n>=0&&n<=100
router.post('/:id/observations',(req,res)=>{
  const {id,status}=res.locals.job
  const {videoId,published,views,stay2,stay5,paid,market}=req.body||{}
  if(status!=='done'||typeof videoId!=='string'||!/^\d{10,24}$/.test(videoId)||!Number.isSafeInteger(views)||views<1||
    !percent(stay2)||!percent(stay5)||stay5>stay2||typeof paid!=='boolean'||typeof market!=='string'||!market.trim()||market.length>60||
    typeof published!=='string'||!Number.isFinite(Date.parse(published))||Date.parse(published)>Date.now())
    return res.status(400).json({error:'请核对视频 ID、发布时间、播放量和留存率，5 秒留存不得高于 2 秒'})
  const payload={source:'manual',videoId,published,market,views,paid,stay2,stay5}
  exec('INSERT INTO prediction_observations SELECT ?,max(?,coalesce(max(created)+1,0)),? FROM prediction_observations WHERE job=?',id,Date.now(),JSON.stringify(payload),id)
  res.status(201).json(payload)
})
// Future integrations are intentionally read-only until scoped writer permissions exist.
router.get('/:id/calibration-input',(_req,res)=>{
  const job=res.locals.job
  if(!job.result)return res.status(409).json({error:'预测尚未锁定'})
  const {drop2,stay5,curve}=JSON.parse(job.result)
  res.json({schema:2,simulatedCounts:curve,id:job.id,sha:job.sha,version:job.version,lockedAt:job.finished,drop2:drop2*100,stay5:stay5*100,
    language:job.language,category:job.category,duration:job.duration,unit:'percent',
    observations:query('SELECT created,payload FROM prediction_observations WHERE job=? ORDER BY created',job.id).map(r=>({...JSON.parse(r.payload),created:r.created}))})
})
