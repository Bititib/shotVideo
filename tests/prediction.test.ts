import {it,expect,vi} from 'vitest'
import express from 'express'
import jwt from 'jsonwebtoken'
import {once} from 'node:events'
import {rmSync} from 'node:fs'
import {sqlite} from '../server/db/index.js'
import {env} from '../server/config/env.js'
import * as engine from '../server/services/prediction.js'
import {predictionRouter,drain,startPredictions} from '../server/routes/prediction.js'
import {canPredict} from '../server/services/predictionAccess.js'

it('keeps prediction tables and permissions disabled by default',()=>{
  vi.stubEnv('PREDICTION_ENABLED','0')
  try {
    startPredictions()
    expect(canPredict(1,'super_admin')).toBe(false)
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'prediction_%'").all()).toEqual([])
  } finally {vi.unstubAllEnvs()}
})

it('isolates jobs, retries only unfinished votes, locks predictions and appends observations',async()=>{
  expect(process.env.NODE_ENV).toBe('test')
  vi.stubEnv('PREDICTION_ENABLED','1')
  vi.stubEnv('PREDICTION_USERS','1,2')
  startPredictions()
  expect(canPredict(3,'admin')).toBe(true)
  expect(canPredict(3,'user')).toBe(false)
  sqlite.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER); INSERT INTO users VALUES(1,'user',1),(2,'user',1),(3,'user',1)")
  const app=express()
  app.use(express.json(),predictionRouter)
  const server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+(server.address() as any).port
  const request=(path:string,user=1,body?:any)=>fetch(base+path,{headers:{
    Authorization:'Bearer '+jwt.sign({userId:user},env.JWT_SECRET),...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})
  },method:body?'POST':'GET',body:body instanceof FormData?body:JSON.stringify(body)})
  const upload=async()=>{
    const form=new FormData()
    form.append('video',new Blob(['movie']),'试映.mp4')
    form.append('category','测试')
    form.append('language','西班牙语')
    return (await request('/',1,form)).json()
  }
  let id=''
  try{
    expect((await fetch(base+'/')).status).toBe(401)
    expect((await request('/',3)).status).toBe(403)
    id=(await upload()).id
    expect(id).toBeTruthy()
    expect((await upload()).id).toBe(id)
    const path='/'+id
    expect((await request(path,2)).status).toBe(404)
    expect((await request(path+'/video',2)).status).toBe(404)
    expect(await (await request(path+'/video')).text()).toBe('movie')
    vi.spyOn(engine,'checkModel').mockResolvedValue({id:engine.model} as any)
    vi.spyOn(engine,'extract').mockResolvedValue({duration:12,stages:[{end:2},{end:5},{end:10},{end:12}]} as any)
    let fail=true,tailFailure=true
    const votes=vi.spyOn(engine,'infer').mockImplementation(async(i,w,l)=>{
      if(i===6&&fail){fail=false;throw Error('模型中断')}
      if(w.end===10&&i%2===1&&tailFailure){tailFailure=false;throw Error('后段中断')}
      const t=engine.prompt(i,true,l)
      if(w.end<=5)expect(t.end).toBe(w.end)
      const ratio=i<1000?3:1
      const [a,b]=t.stayKey==='A'?[Math.log(ratio/4),Math.log(.25)]:[Math.log(.25),Math.log(ratio/4)]
      return {...t,end:w.end,a,b,responseId:w.end+'id'+i} as any
    })
    await drain()
    expect(await (await request(path)).json()).toMatchObject({progress:6,status:'failed'})
    expect((await request(path+'/resume',1,{})).status).toBe(200)
    // A second process cannot take over until the interrupted worker's lease expires.
    sqlite.prepare("UPDATE prediction_jobs SET status='running',expires=? WHERE id=?").run(Date.now()+60000,id)
    await drain()
    expect(votes).toHaveBeenCalledTimes(7)
    sqlite.prepare('UPDATE prediction_jobs SET expires=0 WHERE id=?').run(id)
    await Promise.all([drain(),drain()])
    expect(await (await request(path)).json()).toMatchObject({progress:2001,status:'failed'})
    expect((await request(path+'/resume',1,{})).status).toBe(200)
    await drain()
    expect(votes).toHaveBeenCalledTimes(2002+188*2+94*2)
    const r=await (await request(path)).json()
    expect(r.result.people).toHaveLength(500)
    expect(r.result.curve.map((v:any)=>v.count)).toEqual([375,188,94,47])
    expect(r.result.people.filter((v:any)=>!v.until)).toHaveLength(47)
    expect(r.result.drop2).toBeCloseTo(.25)
    expect(r.result.stay5).toBeCloseTo(.375)
    expect((await request(path+'/resume',1,{})).status).toBe(409)
    const obs={videoId:'1000000000000000000',published:'2025-01-01',market:'MX',views:8000,paid:false,stay2:64,stay5:40}
    expect((await request(path+'/observations',2,obs)).status).toBe(404)
    expect((await request(path+'/observations',1,{...obs,stay5:80})).status).toBe(400)
    expect((await request(path+'/observations',1,obs)).status).toBe(201)
    expect((await request(path+'/observations',1,{...obs,views:9000})).status).toBe(201)
    const report=await (await request(path+'/calibration-input')).json()
    expect(report.simulatedCounts).toEqual(r.result.curve)
    expect(report.unit).toBe('percent')
    expect(report.drop2).toBeCloseTo(25)
    expect(report.observations).toHaveLength(2)
    expect((await (await request(path)).json()).result).toEqual(r.result)
  }finally{
    server.close()
    if(id)rmSync('data/prediction-private/'+id,{force:true})
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})
it('balances log odds before multiplying conditional retention',()=>{
  const rows=Array.from({length:2000},(_,i)=>({...engine.prompt(i,true,'西班牙语'),a:-.1,b:-2,responseId:'r'+i}))
  expect(engine.summarize(rows)).toMatchObject({drop2:.5,stay5:.25})
  expect(()=>engine.summarize(rows.slice(1))).toThrow()
  expect(new Set(engine.panel.map(x=>[x.interest,x.style,x.pace].join('|'))).size).toBe(500)
})

it('includes the last frame interval without creating a tiny extra round',()=>{
  expect(engine.timeline(5)).toEqual([2,5])
  expect(engine.timeline(5.4)).toEqual([2,5,5.4])
  expect(engine.timeline(10)).toEqual([2,5,10])
  expect(engine.timeline(10.2)).toEqual([2,5,10.2])
  expect(engine.timeline(34.3)).toEqual([2,5,10,15,20,25,30,34.3])
  expect(()=>engine.timeline(Infinity)).toThrow()
})
it('keeps a deterministic, non-increasing cohort through the final frame',async()=>{
  const {audience}=await import('../server/services/survival.js')
  const {plan}=await import('../client/src/pages/prediction/plan.js')
  const people=engine.panel.map(x=>({...x,p:.6,q:.8}))
  const sim=audience(people)
  const pair=(end:number)=>sim.current().flatMap(v=>['A','B'].map(stayKey=>({id:v.id,a:-1,b:-1,end,stayKey})))
  const block=pair(10)
  expect(()=>sim.advance(10,block.slice(1))).toThrow()
  sim.advance(10,block)
  sim.advance(14.2,pair(14.2))
  expect(sim.curve.map(x=>x.count)).toEqual([300,240,120,60])
  const times=()=>plan(people).seats.map((x:any)=>x.when)
  const t=times()
  expect(t).toEqual(times())
  for(const {end,count} of sim.curve)expect(t.filter((x:number)=>x>end)).toHaveLength(count)
  expect(new Set(t.filter((x:number)=>x>5&&x<10)).size).toBe(120)
})
