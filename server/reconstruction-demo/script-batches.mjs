import {createHash} from 'node:crypto';

// The screenplay editor predates the director queue. Keep this endpoint's
// project transaction atomic even when the model needs multiple requests.
import {rewriteBatchSize as size} from '../../shared/screenplay.mjs';
const keyOf=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const summarize=s=>[s.id,s.title,s.action?.slice(0,180),s.caption?.slice(0,120)];
const conflict=message=>Object.assign(new Error(message),{status:409});

// Suggestions and rewrite batches share the same receipt rules but have
// distinct fingerprint namespaces. Never turn a suggestion into a draft.
function checkpoints(sql,id,key,verify,advice=false) {
  sql.exec(`CREATE TABLE IF NOT EXISTS screenplay_batches (
    project TEXT NOT NULL, fingerprint TEXT NOT NULL, ordinal INTEGER NOT NULL,
    status TEXT NOT NULL, result TEXT, PRIMARY KEY(project,fingerprint,ordinal)
  )`);
  const find=sql.prepare('SELECT * FROM screenplay_batches WHERE project=? AND fingerprint=? AND ordinal=?');
  const reserve=sql.prepare("INSERT INTO screenplay_batches VALUES (?,?,?,'sending',NULL)");
  const done=sql.prepare("UPDATE screenplay_batches SET status='complete',result=? WHERE project=? AND fingerprint=? AND ordinal=?");
  const release=sql.prepare("DELETE FROM screenplay_batches WHERE project=? AND fingerprint=? AND ordinal=? AND status='sending'");
  const mark=sql.prepare("UPDATE screenplay_batches SET status=? WHERE project=? AND fingerprint=? AND ordinal=?");
  const check=sql.prepare("SELECT ordinal FROM screenplay_batches WHERE project=? AND fingerprint=? AND status IN ('sending','review')");
  return async (i,execute,validate)=>{
    const slot=[id,key,i];
    const record=sql.transaction(()=>{
      verify();
      const prior=find.get(...slot);
      if(prior?.status==='complete')return JSON.parse(prior.result);
      if(prior?.status==='invalid')throw conflict(advice?'改编建议回执格式不符，请先核对原记录，未重复请求':'第 '+(i+1)+' 批回执格式或资产编号不符，请先核对本次改写记录或修改要求');
      const pending=check.get(id,key);
      if(pending)throw conflict((advice?'改编建议':'第 '+(pending.ordinal+1)+' 批')+'已提交或正在核实回执，未发起重复请求');
      reserve.run(...slot);
    }).immediate();
    if(record)return record;
    let sent=false,returned=false;
    try{
      const output=await execute(()=>{sent=true});
      returned=true;
      const result=validate(output);
      done.run(JSON.stringify(result),...slot);
      return result;
    }catch(error){
      // Keep uncertain paid submits blocked even across server restarts.
      if(!sent || error?.confirmedRejection)release.run(...slot);
      else mark.run(returned||error?.taskStatus==='result_error'?'invalid':'review',...slot);
      throw error;
    }
  };
}

export async function suggestOnce({sql,id,model,prompt,verify,execute,validate}) {
  const run=checkpoints(sql,id,keyOf(['story-suggestion-v1',model,prompt]),verify,true);
  const result=await run(0,execute,validate);
  verify();
  return result;
}

export async function rewriteInBatches({sql,id,plan,model,brief,execute,verify}) {
  if(!plan.shots.length) throw conflict('请先完成分镜分析');
  const run=checkpoints(sql,id,keyOf([model,brief,plan]),verify);
  const count=Math.ceil(plan.shots.length/size);
  const outline=plan.shots.map(s=>[s.id,s.title?.slice(0,36)]);
  const merged=[];
  let head;
  for(let i=0;i<count;i++){
    const from=i*size;
    const shots=plan.shots.slice(from,from+size);
    const output=await run(i,markSending=>{
        const context=count===1 ? '' : [
          '全片第 '+(i+1)+' / '+count+' 批。只返回本批指定镜号，沿用绝对时间，不得合并或补造镜头。',
          '原片顺序（仅用于保持伏笔和回收）'+JSON.stringify(outline),
          '上批收尾 '+JSON.stringify(merged.slice(-2).map(summarize)),
          '下批开头 '+JSON.stringify(plan.shots.slice(from+size,from+size+2).map(summarize)),
          head ? '已确定的全片设定 '+head.continuity+'。沿用已有资产名称与 ID。' :
            '若重构主体，请一次给出全片必需的资产，保留原始 ID 便于后续镜头关联。'
        ].join('\n');
        const input={...plan,shots,rewriteContext:context,characters:head?.characters||plan.characters};
        const spec=i===0 ? brief : {...brief,rebuildCharacters:false};
        // Screenplay adaptation also needs the cast, scene names and dialogue
        // from earlier batches, including those restored from checkpoints.
        return execute(input,spec,i,count,markSending,merged);
    },output=>{
        if(output.shots?.length!==shots.length || output.shots.some((s,n)=>s.id!==shots[n].id))
          throw conflict('第 '+(i+1)+' 批镜号不一致，未覆盖原稿');
        if(i===0 && count>1 && brief.rebuildCharacters){
          const retained=new Set(output.characters.map(c=>c.id));
          if(plan.shots.slice(size).some(s=>s.characters?.some(cid=>!retained.has(cid))))
            throw conflict('模型改变了后续分镜的资产编号，请保留主体并在资产制作中调整');
        }
        return {title:output.title,hook:output.hook,continuity:output.continuity,shots:output.shots,...(i===0?{characters:output.characters}:{})};
    });
    head??=output;
    merged.push(...output.shots);
  }
  return {...plan,title:head.title,hook:head.hook,continuity:head.continuity,characters:head.characters,shots:merged};
}
