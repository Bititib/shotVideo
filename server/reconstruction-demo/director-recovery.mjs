import { decodeReceipt } from './batch-result.mjs';

// A completed response can start its object again in the middle of an
// unterminated string. Only accept a complete standalone final envelope.
// Keep the original response for inspection and never join the two answers.
export function restartedDirectorEnvelope(text){
  if(typeof text!=='string'||text.length>4_000_000||!/^\s*\{\s*"visual"\s*:/.test(text))return null;
  const anchors=[...text.matchAll(/\{\s*"visual"\s*:/g)];
  if(anchors.length!==2)return null;
  const suffix=text.slice(anchors[1].index).trim();
  let parsed;
  try{parsed=JSON.parse(suffix);}catch{return null;}
  if(!Array.isArray(parsed.shots)||typeof parsed.visual!=='string'||typeof parsed.continuity!=='string'||
    decodeReceipt(text.slice(0,anchors[1].index)))return null;
  return parsed;
}

// Only the local preview supports independent concurrent requests. Website
// billing reserves at most one text order per project.
export function qualityPhase(input, request) {
  return (input.director?.quality===true || (input.reviewQuality && input.director?.strategy==='audit')) && !request.video &&
    /^(?:全片统筹|改编台词|导演编排|导演审校|导演补写|场记合稿)-/.test(request.phase);
}

export const emptyStop=()=>JSON.stringify({emptyResponse:true,finishReason:'STOP'});

// This is a terminal gateway timeout, NOT evidence of non-acceptance.
// Preserve the unresolved phase forever. Only unrelated local text tasks may
// continue. Website requests and account reservations never use this route.
export function gatewayTimeout(reason){
  const match=/^Generation timed out after (60|180)\.0s \(budget \1s\): Failed to perform, curl: \(28\) Operation timed out after (\d+) milliseconds with \d+ bytes received\.(?: See \*\*\* first for more details\.)?$/.exec(reason);
  return !!match && Math.abs(Number(match[2])-Number(match[1])*1000)<1000;
}

export function localTextTask(task,input,requestModel){
  return task.kind==='director' && requestModel?.localQualityParallel===true &&
    input.modelId===requestModel.localPreviewModel && input.model===requestModel.localPreviewName &&
    (input.director?.quality===true || (input.reviewQuality && input.director?.strategy==='audit')) && !input.director.images?.length && input.automatic===true &&
    input.mode==='website-text' && !input.dispatchStarted && !input.contentId;
}

// One-time migration for an interrupted initial dialogue pass. Keep both
// versions, the original task key, successful receipts and the exact error.
export function isolatePausedDialogue(sql,requestModel){
  if(!requestModel?.localQualityParallel)return;
  sql.transaction(()=>{
    const tasks=sql.prepare("SELECT * FROM tasks WHERE status='needs_review' AND kind='director' AND error LIKE '改编台词-%'").all();
    for(const task of tasks){
      const input=JSON.parse(task.input);
      if(!localTextTask(task,input,requestModel)||input.version!==1||input.recoveryVersion||
        input.index!==undefined||!input.director.adaptDialogue||input.director.strategy!=='compose')continue;
      if(sql.prepare("SELECT 1 FROM tasks WHERE project=? AND id!=? AND (kind!='analysis' OR status!='completed')").get(task.project,task.id) ||
         sql.prepare('SELECT 1 FROM analysis_attempts WHERE task_id=?').get(task.id))continue;
      const steps=sql.prepare('SELECT phase,status,result FROM precision_steps WHERE task=?').all(task.id);
      const pending=steps.filter(s=>s.status!=='received');
      if(pending.length!==1||pending[0].status!=='sending'||pending[0].result!==null||
        !/^改编台词-\d+-[12]$/.test(pending[0].phase)||
        steps.some(s=>!/^(?:全片统筹-\d+|改编台词-\d+-[12])$/.test(s.phase)))continue;
      const {phase}=pending[0], head=phase+' 受理或结算待核实，暂停后续付费请求 · Gemini2API HTTP 504 · ';
      if(!task.error.startsWith(head)||!gatewayTimeout(task.error.slice(head.length)))continue;
      const versions=sql.prepare('SELECT version,body FROM delivery_versions WHERE project=? ORDER BY version').all(task.project);
      if(versions.length!==2||versions[0].version!==1||versions[1].version!==2)continue;
      const [a,b]=versions.map(row=>JSON.parse(row.body));
      const source=v=>JSON.stringify([v.settings,v.characters,v.lines,v.shots,v.parts?.map(({risks,...p})=>p)]);
      if(a.workflow!=='analysis'||b.workflow!=='adapt'||!b.directorPlan||!b.parts?.length||
        b.parts.some(p=>!p.sourceOnly||Object.keys(p.writing||{}).length||p.locked)||source(a)!==source(b))continue;
      sql.prepare("UPDATE precision_steps SET status='isolated',result=? WHERE task=? AND phase=?").run(task.error,task.id,phase);
      sql.prepare("UPDATE tasks SET status='queued',error=NULL,input=json_set(input,'$.recoveryVersion',2,'$.progressMessage',?) WHERE id=?")
        .run(phase+' 待核实，跳过原请求并继续独立步骤',task.id);
    }
  }).immediate();
}

// The gateway explicitly had no account to dispatch to. Reject unknown
// shapes, receipts and generic 503/504 responses. No switch to another key.
const noAccount='No healthy account (session expired, cookie refresh required)';
const textRefusal='HTTP 503: Gemini rejected the request inside a 200 body (BardErrorInfo codes [8, 1095], category=unknown); usual causes: session expired, rate limit, context too long, or CAPTCHA';

// An older local runner saved a result_error version even when the very
// first request was explicitly rejected. Allow a NEW confirmed order only
// if there is no other work. Never rewrite that task or its receipt.
export function rejectedBeforePlanning(sql,id,models){
  const task=sql.prepare("SELECT project,input,error FROM tasks WHERE id=? AND kind='director' AND status='result_error'").get(id);
  if(!task)return false;
  const input=JSON.parse(task.input);
  if(!input.automatic || input.mode!=='website-text'||!input.director?.quality||input.director.integrityRevision!==4||
    input.director.images?.length||input.dispatchStarted||input.contentId||input.recoveryVersion||
    !models?.some(m=>m.id===input.modelId&&m.name===input.model&&m.real&&m.billingType==='local-provider'))return false;
  if(sql.prepare('SELECT 1 FROM analysis_attempts WHERE task_id=?').get(id))return false;
  const rows=sql.prepare("SELECT phase,status,result FROM precision_steps WHERE task=? LIMIT 2").all(id);
  return rows.length===1&&rows[0].phase==='全片统筹-01'&&rows[0].status==='rejected'&&rows[0].result===task.error&&
    [noAccount,textRefusal].some(reason=>task.error==='模型明确拒绝 全片统筹-01 HTTP 503 · Gemini2API HTTP 503 · '+reason);
}

export function unavailableAccount(status, data) {
  if(status!==503 || !data || typeof data!=='object')return false;
  const wrapper=data.detail??data, error=wrapper?.error;
  return (wrapper===data || Object.keys(data).every(k=>k==='detail')) &&
    Object.keys(wrapper||{}).every(k=>k==='error') &&
    error?.message===noAccount &&
    (error.status==null || ['503','UNAVAILABLE','SERVICE_UNAVAILABLE'].includes(String(error.status))) &&
    error.param==null &&
    Object.keys(error).every(k=>['message','type','code','param','status'].includes(k) &&
      (error[k]===null || ['string','number'].includes(typeof error[k])));
}

// This specific Gemini2API rejection has a top-level error and no receipt.
// A nested error, a different code list or any extra field remains ambiguous.
export function rejectedTextRequest(status, data) {
  const error=data?.error;
  return status===503 && Object.keys(data||{}).length===1 &&
    error?.message===textRefusal &&
    typeof error.type==='string' && /^[a-z][a-z0-9_]*_error$/.test(error.type) &&
    Object.keys(error).length===2;
}

// Never retry an accepted, unacknowledged or billed request. Local transient
// failures can resume the same task at its first unsent step.
export function scheduleLocalRecovery(sql,task,input,error) {
  if(input.director?.quality!==true || !input.automatic || !['analysis','director'].includes(task.kind) ||
      error.taskStatus || error.confirmedRejection || input.dispatchStarted || input.contentId ||
      !['EBUSY','EMFILE','ENFILE','SQLITE_BUSY','SQLITE_LOCKED'].includes(error.code))return false;
  return sql.prepare("UPDATE tasks SET status='queued',error=NULL,input=json_set(input," +
    "'$.recoveryCount',COALESCE(json_extract(input,'$.recoveryCount'),0)+1,"+
    "'$.progressMessage','正在从已保存的回执继续') WHERE id=? AND status='running' " +
    "AND COALESCE(json_extract(input,'$.recoveryCount'),0)<2 "+
    "AND NOT EXISTS (SELECT 1 FROM precision_steps WHERE task=? AND status!='received') "+
    "AND NOT EXISTS (SELECT 1 FROM analysis_attempts WHERE task_id=?)").run(task.id,task.id,task.id).changes===1;
}
