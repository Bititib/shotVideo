import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { sqlite } from '../db/index.js';
import { reopenWebReservation } from './billingReservation.js';
import { hasDispatchEvidence } from './videoCancellationEligibility.js';
import { bindGenerationRequest, markWebsiteGeneration } from '../middleware/canvasRequest.js';

type Mode='video'|'image'|'spec';
type Hold={content_id:number;user_id:number;due:number;mode:Mode;prior:string;origin:string;body:string};
type WebRequest={seconds:number;body?:string;resume?:Hold};
const web=new WeakMap<Request,WebRequest>();
const tickets=new Map<string,Hold>();
const wake=new Map<number,()=>void>();
const conflict=(message:string)=>Object.assign(new Error(message),{status:409});

export function initGenerationUndo(){
  sqlite.exec(`CREATE TABLE IF NOT EXISTS generation_undo (
    content_id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,due INTEGER NOT NULL,mode TEXT NOT NULL,
    prior TEXT NOT NULL,origin TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS generation_undo_user ON generation_undo(user_id,due)`);
  sqlite.prepare("INSERT OR IGNORE INTO settings(key,value,label) VALUES('generation_undo_seconds','10','生成撤销等待时间（秒）')").run();
}
export function undoSeconds(){
  if(!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get())return 10;
  const value=(sqlite.prepare("SELECT value FROM settings WHERE key='generation_undo_seconds'").get() as any)?.value;
  return /^(0|[1-9]\d?)$/.test(value) && Number(value)<=60 ? Number(value) : 10;
}

// Only mounted on the authenticated website routes. An internal restart ticket
// is one-use, local to this process and never supplied by the browser.
export const webUndoMiddleware:RequestHandler=(req,res,next)=>{
  if(req.method!=='POST'||!/^\/generate\/?$/i.test(req.path))return next();
  const key=req.get('x-undo-recovery');
  if(key){
    const row=tickets.get(key);
    if(!row || !['127.0.0.1','::ffff:127.0.0.1','::1'].includes(req.socket.remoteAddress||'')){
      res.sendStatus(403);return;
    }
    tickets.delete(key);
    req.body=JSON.parse(row.body);
    delete req.body.canvasRequestId; // already bound to the original content
    web.set(req,{seconds:0,resume:row});
  }else{
    markWebsiteGeneration(req);
    const seconds=undoSeconds();
    web.set(req,{seconds,body:seconds?JSON.stringify(req.body):undefined});
  }
  next();
};
export function isUndoRecovery(req:Request){return !!web.get(req)?.resume}
export function recoveryTicket(row:Hold){
  const key=randomUUID();tickets.set(key,row);
  return {key,release:()=>tickets.delete(key)};
}

// Called in the same transaction as the reservation. Non-runnable status
// keeps normal pollers, restart scanners and the HM queue out of this window.
export function holdGeneration(req:Request,id:number,mode:Mode){
  // Bind the request inside the same transaction as the content and wallet,
  // including installations where the configurable window is disabled.
  bindGenerationRequest(req,id);
  const config=web.get(req);
  if(!config?.seconds)return;
  const c=sqlite.prepare('SELECT user_id,status,metadata FROM contents WHERE id=?').get(id) as any;
  const meta=JSON.parse(c.metadata);
  if(!meta.billingReservationId||meta.tokenId!=null||meta.batchItemId||meta.source==='api')throw conflict('非网站预扣任务');
  const due=Date.now()+config.seconds*1000;
  const origin=new URL((req.protocol==='https'||req.get('x-forwarded-proto')==='https'?'https':'http')+'://'+req.get('host')).origin;
  sqlite.prepare('INSERT INTO generation_undo VALUES(?,?,?,?,?,?,?)').run(id,c.user_id,due,mode,c.status,origin,config.body);
  config.body=undefined;
  sqlite.prepare("UPDATE contents SET status='undo_wait' WHERE id=?").run(id);
}
function stillWaiting(id:number){
  return !!sqlite.prepare("SELECT 1 FROM contents WHERE id=? AND status='undo_wait'").get(id);
}
// Called only inside an immediate transaction. A stale waiting row must never
// authorize a refund or another POST after a durable upstream receipt.
function held(id:number){
  const c=sqlite.prepare("SELECT * FROM contents WHERE id=? AND status='undo_wait'").get(id) as any;
  if(!c)return;
  const meta=JSON.parse(c.metadata||'{}');
  const reservation=sqlite.prepare('SELECT state,amount,context FROM billing_reservations WHERE id=?').get(meta.billingReservationId) as any;
  const owner=JSON.parse(reservation?.context||'{}');
  if(!hasDispatchEvidence(id,meta,c.result_url) && meta.queueStatus!=='running' && !meta.cancelledBeforeSubmission
    && reservation?.state==='reserved' && reservation.amount===meta.reservedCost
    && owner.userId===c.user_id && owner.contentId===id && owner.tokenId==null
    && !meta.batchItemId && meta.tokenId==null && meta.source!=='api' && meta.billingStatus==='reserved')return c;
  const reason='撤销等待记录与提交或计费状态冲突，已停止发送和退款，请核对原任务';
  const patch={...meta,requiresReview:true,reviewKind:'undo_conflict',progressText:reason};
  sqlite.prepare("UPDATE contents SET status='review',metadata=? WHERE id=? AND status='undo_wait'").run(JSON.stringify(patch),id);
  sqlite.prepare('DELETE FROM generation_undo WHERE content_id=?').run(id);
  return;
}
function take(row:Hold){
  if(!sqlite.prepare('DELETE FROM generation_undo WHERE content_id=? AND due=? AND due<=?').run(row.content_id,row.due,Date.now()).changes)
    throw conflict('任务已撤销或已开始提交');
  if(!sqlite.prepare("UPDATE contents SET status=? WHERE id=? AND status='undo_wait'").run(row.prior,row.content_id).changes)
    throw conflict('任务状态已变化');
}
export function resumeHeld(req:Request,mode:Mode,userId:number,model:string,cost:number){
  const row=web.get(req)?.resume;
  if(!row)return;
  return sqlite.transaction(()=>{
    const c=held(row.content_id);
    if(!c||row.mode!==mode||c.user_id!==userId||c.model_id!==model)throw conflict('恢复时原任务或模型已变化');
    const metadata=JSON.parse(c.metadata);
    const charge=reopenWebReservation(metadata.billingReservationId,userId,c.id,cost);
    take(row);
    return {id:c.id,charge,metadata};
  }).immediate();
}
export function listUndo(userId:number){
  return sqlite.prepare(`SELECT u.content_id AS id,u.due,c.title,c.type,c.model_id AS model FROM generation_undo u
    JOIN contents c ON c.id=u.content_id WHERE u.user_id=? AND c.status='undo_wait' AND u.due>? ORDER BY u.due`).all(userId,Date.now());
}
export function cancelHeld(id:number,userId:number,recoveryError?:string){
  const result=sqlite.transaction(()=>{
    const c=sqlite.prepare('SELECT * FROM contents WHERE id=? AND user_id=?').get(id,userId) as any;
    if(!c)return false;
    const meta=JSON.parse(c.metadata||'{}');
    if(meta.cancelledBeforeSubmission && c.status==='failed')return true;
    if(c.status!=='undo_wait'||!held(id))return false;
    const row=sqlite.prepare('SELECT * FROM generation_undo WHERE content_id=? AND user_id=?').get(id,userId) as Hold;
    if(!row||(!recoveryError && row.due<=Date.now()))throw conflict('撤销时间已结束');
    const body=JSON.parse(row.body);
    const charge=reopenWebReservation(meta.billingReservationId,userId,id,meta.reservedCost);
    charge.cancel();
    const message=recoveryError || '已撤销，未提交上游，预扣费用已全额退回';
    const patch={...meta, billingStatus:'refunded',refundAmount:charge.amount,requiresReview:false,
      cancelledBeforeSubmission:true,cancelledAt:new Date().toISOString(),progressText:message,error:message,
      failureReason:message,queueStatus:'cancelled',videoSubmissionState:'cancelled'};
    if(c.type==='image')patch.reference_images=body.reference_images||meta.reference_images||[];
    sqlite.prepare("UPDATE contents SET status='failed',cost=0,input_text=?,metadata=? WHERE id=?").run(body.prompt||c.input_text,JSON.stringify(patch),id);
    sqlite.prepare('DELETE FROM generation_undo WHERE content_id=?').run(id);
    return true;
  }).immediate();
  if(result || !stillWaiting(id))wake.get(id)?.();
  return result;
}
export async function waitForUndo(req:Request,id:number,emit:(event:any)=>void){
  if(!web.get(req)?.seconds)return true;
  const row=sqlite.prepare('SELECT content_id,user_id,due,mode,prior FROM generation_undo WHERE content_id=?').get(id) as Hold;
  if(!row)throw conflict('撤销等待记录丢失，已阻止发送');
  emit({type:'status',contentId:id,undoUntil:row.due,serverNow:Date.now(),message:'等待发送，可撤销并全额退款'});
  try{
    while(Date.now()<row.due && stillWaiting(id))await new Promise<void>(resolve=>{
      const timer=setTimeout(resolve,Math.max(1,row.due-Date.now()));
      wake.set(id,()=>{clearTimeout(timer);resolve()});
    });
    const ok=sqlite.transaction(()=>{
      const original=held(id);
      if(!original)return false;
      const meta=JSON.parse(original.metadata);
      reopenWebReservation(meta.billingReservationId,original.user_id,id,meta.reservedCost);
      take(row);
      return true;
    }).immediate();
    if(!ok){
      const current=sqlite.prepare('SELECT status,metadata FROM contents WHERE id=?').get(id) as any;
      const meta=JSON.parse(current?.metadata||'{}');
      if(current?.status==='failed'&&meta.cancelledBeforeSubmission)emit({type:'error',contentId:id,undone:true,message:'已撤销，预扣费用已全额退回'});
      else if(meta.reviewKind==='undo_conflict')emit({type:'status',contentId:id,message:meta.progressText});
    }
    return ok;
  }finally{wake.delete(id)}
}
export function pendingAtStartup(){
  return sqlite.prepare('SELECT content_id FROM generation_undo').all() as {content_id:number}[];
}
export function recoveryRow(id:number){
  return sqlite.transaction(()=>{
    if(!held(id))return;
    return sqlite.prepare(`SELECT u.*,c.type FROM generation_undo u JOIN contents c ON c.id=u.content_id AND c.user_id=u.user_id
      WHERE c.status='undo_wait' AND u.content_id=?`).get(id) as (Hold & {type:string})|undefined;
  }).immediate();
}
