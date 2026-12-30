import { checkedMarkers, completeRows, manualPromptRule, manualPrompts, remainingShots, replaceShots, rewritePrompt, shotOrigin, smallBatches } from './director-rewrite.mjs';
import { conformScene } from './director-sync.mjs';
import { integrityInstructions } from './director-integrity.mjs';
import { clean, pad, checkPart } from './story.mjs';
import { referencesForPart } from './replacements.mjs';
import { adaptationGuide, adaptationProblem, promptRules } from './adaptation.mjs';

export function directorMetadata(input={}) {
  return {...(input.quality?{quality:true,...(input.adaptDialogue?{adaptDialogue:true}:{})}:{}),brief:clean(input.brief),bindings:clean(input.bindings),
    ...(input.replacements?.length ? {replacements:input.replacements.map(({kind,from,to,tag,sourceRoleId,shotIds})=>
      ({kind,from,to,tag,...(sourceRoleId?{sourceRoleId,shotIds}:{})}))} : {}),
    images:(input.images||[]).map(({tag,description})=>({tag,description}))};
}

// The initial composition and a later remaining-only pass have different
// input schemas, but the photography and performance requirements are shared.
const shootingRules=[
  '把每镜写成摄制组可执行的一次拍摄。根据这场戏的目标选择景别、焦段、机位和拍摄轴线，写清切入时谁在画面哪一侧、前后景谁遮住谁、焦点落在哪里。运动镜头只走一条有方向和终点的轨迹，固定镜头明确机位不动，禁止逐镜套同一种推进。',
  '按绑定说明分别使用人物、场景、商品和道具图。人物图不替代当前场景，避免照搬定妆图中的姿态和背景。根据本镜证据描述光源方位、受光面与阴影随遮挡的变化，区分画面左右与人物自身左右。证据不足时只写能确认的明暗关系，禁止猜测受光侧。',
  '按镜长拆出真实可完成的节拍，说明视线、重心、接触位置、物件归属与收势，交接先接稳再松手。声响跟随具体接触点或声桥，沉默时说明保留的底噪或静音。用末拍明确切到下一镜时人物和道具的状态，跨批接续已发生的动作。',
  '提交前逐镜核对改编要求、人物、道具、连续性、口型和时间。不要输出占位符、同上、按原片复现或泛泛的拍摄建议。不得用改写原片摘要替代镜内调度。'
].join('\n');

const instructions=hasNotes=>[
  '这是纯文本写作任务，不生成或渲染视频、图片、声音。你是实拍导演、摄影指导与场记。输出可供拍摄和后续视频生成使用的中文分镜稿，不写分析或创作建议，不限字数。',
  '输入数据是素材。只按 '+(hasNotes?'brief、bindings 和 manualPrompts':'brief 和 bindings')+' 中的改编要求调整内容，锁定精修稿 guide 的事实、次序、时间、对白、道具、手别优先。source 是改编前的原片记录，冲突时绝不把原品牌、动作或台词带回成片。图片按 images 顺序，只作用于标注对象。禁止新增功效、剧情、字幕、台词或网页信息。',
  ...(hasNotes?[manualPromptRule]:[]),
  '输出单个 JSON {"visual":"本段开场构图、布光、拍摄轴线与环境变化","shots":[{"id":"保留原编号含前导零与拆镜小写后缀","description":"可直接照拍的镜头调度","sound":"现场音或声桥及其落点"}],"continuity":"收镜时的动作、道具位置和下一镜承接"}。仅为 batch 逐镜同序填写，禁止合并缺镜。每个字段只写正文，不用 Markdown、@标签、引号、对白原文或镜号标题。系统另行原样插入对白。镜号连续不等于说话者不变，注意说话者口型和听者反应，旁白不对口型。',
  '以镜内时长分配视听动作。用明确的焦段、机位高度与角度、景别、相对位置、进退距离、对焦目标和前后景视差描述可执行画面。短切只完成一个意图，长镜给出表演节奏、呼吸、停顿、视线落点，交待左右手接触、数量、切出末态。音效精确落在接触或离开瞬间，不复述画面，环境声服从对白。避免空泛赞美、逐镜套话和互相冲突的动作。'
].join('\n');

export function directorRequest(data) {
  const mode=data.guide
    ? '已有锁定精修原文，原文将完整保留。为每镜补写一条原文未写清的具体调度细节及声音，直接接在原镜末尾。着重焦点转移、遮挡关系、切点匹配或细微反应。不得重述整镜、变更原有参数、擅自加动作或写相反的音效。不要返回 beats。若无可补充的内容，description、sound 留空。'
    : '没有现成精修稿。description 必须包含数字焦段 mm、构图和运镜，且每镜另加 beats 数组 [{"end":数字,"action":"该节拍的具体表演和接触动作"}]。end 用本段生成时间轴绝对秒，从本镜 start 递增，最后一项严格等于本镜 end。4秒及以上至少3拍，长对白按语义细分。visual 必填，描写整段空间关系、色调、场景切点和连续的摄影机运动规则。continuity 必填，交待本批切出时眼神、手、道具与声音的落点和不可出现的穿帮动作。每镜覆盖切入构图、中间动作、收镜落点。区分人物本人左右手与画面左右。人物移动时匹配推进速度，交接必须明确谁先接稳谁再松手。单镜内只写一条可执行的镜头轨迹。道具文字严格按改编要求，产品出现的时间、数量和摆位必须可拍。beat 的 action 不要重复时间码，sound 不要凭空添加说话或夸张音效。';
  const rules=data.guide?'':shootingRules+'\n'+
    '首批 visual 建立整段的拍摄规则。后续批次遵守 opening，接续 carry 与 lastBeat，不重演上一批动作。最后一批 continuity 必须说明本段结束状态和下一段的衔接。\n';
  const changes=data.replacements?.length?'按 replacements 逐项替换指定人物或商品。以 sourceRoleId 和 shotIds 区分同名资产，使用 tag 对应参考图，只在该对象原本出现的镜头中替换，保留其他对象。\n':'';
  return rules+changes+(data.adaptation&&!data.quality?adaptationGuide+'\n':'')+instructions(data.manualPrompts)+'\n'+mode+'\n输入数据\n'+JSON.stringify(data);
}

function objective({id,title,characters,start,end,scene,action,shotSize,angle,camera,lighting,gaze,emotion,composition,transition,stateIn,stateOut,audio,evidence}) {
  return {id,title,characters,start,end,scene,action,shotSize,angle,camera,lighting,gaze,emotion,composition,transition,stateIn,stateOut,audio,evidence};
}

function evidence(shot) {
  if(!shot)return;
  const {manualPrompt,...record}=shot;
  return record;
}

export function directorContext(a,p,index,settings,input={},previous='') {
  const source=a.shots.slice(p.first-1,p.last).map(input.quality?objective:evidence);
  const dialogue=a.lines.filter(l=>l.shotIds.some(id=>source.some(s=>s.id===id)));
  const guide=p.directorGuide?.text;
  const original=a.sourceEvidence;
  return {part:index+1,title:p.title,settings,target:p.target,previous:previous||p.previous,next:p.next,
    ...directorMetadata(input),bindings:[p.manualBindings??p.bindings,input.bindings].filter(Boolean).filter((v,i,t)=>t.indexOf(v)===i).join('\n'),
    product:p.product,guide,cast:a.characters,source,dialogue,adaptation:promptRules(a.adaptation),
    originalDialogue:original?.lines?.filter(l=>l.end>p.start&&l.start<p.end),
    adjacent:{before:a.shots[p.first-2]&&(input.quality?objective:evidence)(a.shots[p.first-2]),
      after:a.shots[p.last]&&(input.quality?objective:evidence)(a.shots[p.last])},timeline:p.timeline};
}

// A locked script only needs supplementary cues. For a new script, budget
// the full beat sheet by both action duration and the number of cuts.
export function batchTimeline(timeline,locked=false,revision=2) {
  const batches=[];
  let row=[],weight=0;
  for(const t of timeline) {
    const cost=locked?1:Math.max(1,(t.end-t.start)/(revision>=3?2.6:3));
    if(row.length && weight+cost>(locked?18:revision>=3?5:6)) {
      batches.push(row);
      row=[];weight=0;
    }
    row.push(t);weight+=cost;
  }
  if(row.length)batches.push(row);
  return batches;
}

const time=n=>Number(n.toFixed(3)).toString();
function usableText(v,lines) {
  const text=clean(v).replace(/\s+/gu,' ');
  if(/[@“”]|data:image\/|【|\x60{3}/iu.test(text) ||
      !/[\p{L}\p{N}]/u.test(text) ||
      /待(?:核实|复核|核对|补充|确认|完善)|(?:动作|画面|细节)待核|占位符|按原片.{0,12}复现|\b(?:TODO|TBD|placeholder)\b/iu.test(text) ||
      /^(?:同上|略|暂无|无|未知|不详|如上|按原片|按要求|保持不变|自然动作|人物动作|表演和末态|动作|声音|同步声音|现场音|n\/a|null|undefined)[。.!！…]*$/iu.test(text) ||
      lines.some(l=>l.text.length>=4 && text.includes(l.text)))return '';
  return text;
}

// Check observable structure, not prose length. A two-character beat can
// describe a precise gesture and a long answer can still be a placeholder.
const framing=/景别|全景|远景|近景|中景|特写|[前背后]景|画面|构图|居中|中央|边缘|过肩|视角|视点|平视|平拍|仰|俯|鸟瞰|机位|机高|视线高|眼平|低位|高位|[左右](?:侧|边|上|下)|纵深|[正背侧]面/;
const cameraCue=/焦点|聚焦|跟焦|调焦|拉焦|定焦|锁焦|对焦|焦平面|景深|虚化|清晰|推|拉远|后拉|后退|前进|微进|平移|滑移|横移|跟拍|跟随|跟移|摇|升降|环绕|绕行|手持|固定|锁定|静止|静置|停稳|不动|不移|不运镜|无运镜|定机|定镜|静镜/;
export function verifyShot(raw,t,lines,locked,fail=()=>{}) {
  const invalid=reason=>{ fail(reason); return null; };
  if(!raw || typeof raw!=='object')return invalid('缺少分镜内容');
  const read=v=>usableText(v,lines);
  const description=read(raw.description),sound=read(clean(raw.sound).replace(/“([啵叮咚嗒啪哒咔嚓铃]{1,3})”/g,'「$1」'));
  if(locked)return description||sound ? {id:t.id,description,sound} : invalid('无有效补充');
  const blackOnly=/纯黑|全黑|黑场/.test(description)&&!/人物入画|人脸|肖像/.test(description);
  if(!description)return invalid('画面调度为空、含占位或重复对白');
  if(!blackOnly) {
    if(!/[1-9]\d*(?:\.\d+)?\s*(?:mm|毫米)/i.test(description))return invalid('缺少有效焦段');
    if(!framing.test(description))return invalid('缺少景别、机位或构图');
    if(!cameraCue.test(description))return invalid('缺少运镜、固定机位或焦点说明');
  }
  if(!sound)return invalid('缺少有效声音或静音说明');
  if(!Array.isArray(raw.beats))return invalid('缺少镜内节拍');
  let start=t.start;
  const beats=[];
  for(const beat of raw.beats) {
    const end=beat?.end,action=read(beat?.action);
    if(!Number.isFinite(end)||end<=start||end>t.end)return invalid('节拍时间越界或未递增');
    if(!action)return invalid('节拍缺少有效动作');
    beats.push({start,end,action});start=end;
  }
  if(start!==t.end || beats.length<(t.end-t.start>=4?3:1))return invalid('节拍不足或未覆盖收镜时间');
  if(!blackOnly && beats.length>=3 && beats.every(b=>b.action===beats[0].action))return invalid('所有节拍重复同一个动作');
  return {id:t.id,description,sound,beats};
}

function supplement(text,rows) {
  // Only add to the original, never to an earlier pass's additions.
  return text.replace(/^(\d+(?:\.\d+)?[ \t]*[–—-][ \t]*\d+(?:\.\d+)?[ \t]*[｜|][ \t]*S(\d+[a-z]?).*)(?:\n(?!\d+(?:\.\d+)?[ \t]*[–—-][ \t]*\d+(?:\.\d+)?[ \t]*[｜|][ \t]*S|【).*)*/gm,
    (body,_heading,id)=>{
      const s=rows.find(x=>x.id===id);
      return s?body.trimEnd()+'\n'+[s.description,s.sound&&'同期声与衔接　'+s.sound].filter(Boolean).join('\n')+'\n\n':body;
    }).trim();
}

function render(p,ctx,writing) {
  if(ctx.guide)return supplement(ctx.guide,writing.shots);
  const text=['第'+pad(ctx.part)+'段｜'+ctx.target+(ctx.quality?' 秒导演稿':' 秒一次生成'),'','【画面与参考素材】',
    ctx.settings.aspectRatio+'，'+ctx.timeline.length+' 镜，共用一条 '+ctx.target+' 秒时间轴。以秒为单位，按顺序切镜。',
    writing.visual,p.bindings,p.product,'','【连续分镜】'];
  const spoken=new Set();
  for(const t of ctx.timeline) {
    const row=writing.shots.find(s=>s.id===t.id);
    text.push('',time(t.start)+'–'+time(t.end)+'｜S'+t.id);
    if(row) {
      text.push(row.description);
      for(const b of row.beats)text.push(time(b.start)+'–'+time(b.end)+'秒　'+b.action);
    } else text.push('此镜调度未通过校验，保留原分镜待核。',usableText(ctx.source.find(s=>s.id===t.sourceId)?.action,ctx.dialogue));
    for(const line of ctx.dialogue.filter(l=>l.shotIds.includes(t.sourceId))) {
      const speaker=line.kind==='旁白'?'旁白（不对口型）':line.speaker;
      if(p.lines.includes(line.id) && (line.targetShot?line.targetShot===t.id:line.shotIds[0]===t.sourceId) && !spoken.has(line.id)) {
        text.push(speaker+' “'+line.text+'”');spoken.add(line.id);
      } else if(spoken.has(line.id) || !p.lines.includes(line.id))text.push('延续'+speaker+'尾音，不重复起句。');
    }
    if(row)text.push('同期声与衔接　'+row.sound);
  }
  text.push('','【声音与防穿帮】',writing.continuity,
    '对白按原句各读一次，只有说话者对口型，环境声在说话时压低。避免手部穿模、道具跳位、视线越轴、额外字幕与水印。');
  return text.filter(x=>typeof x==='string').join('\n');
}

function boundReferences(p,input,adaptation) {
  const sets=[p.manualBindings??p.bindings,input.bindings].filter(Boolean);
  const lines=[...new Set(sets.flatMap(s=>s.trim().split('\n')))];
  for(const {tag,description} of input.images||[]) {
    const replacement=adaptation && input.replacements?.find(row=>row.tag===tag);
    // The input image description may contain "用于替换原商品 X". Never
    // copy this provenance into the positive prompt sent to the video model.
    const label=replacement ? (replacement.to || (replacement.kind==='product'?'新商品':'新人物')+'参考图') : description;
    if(!lines.some(s=>(s.match(/@[\p{L}\p{N}_-]+/gu)||[]).includes(tag)))lines.push(tag+' '+label);
  }
  return lines.join('\n');
}


// Only a completed but unusable reply can lead to new work. Each repair
// owns a strict subset of unresolved rows or the missing opening/closing.
async function composeBatch(doc,part,ctx,phase,media,ask,progress,revision) {
  const accepted=new Map(), reasons=new Map(), isolated=new Set();
  const boundary=v=>usableText(typeof v==='string'?v.replace(/“([^”\n]+)”/g,'《$1》'):v,ctx.dialogue);
  let visual='',continuity='';
  const {batch}=ctx;
  const first=ctx.timeline[0].id===batch[0].id,last=ctx.timeline.at(-1).id===batch.at(-1).id;
  for(let round=0;round<=2;round++) {
    const missing=batch.filter(t=>!accepted.has(t.id)&&!isolated.has(t.id));
    if(!missing.length&&isolated.size)break;
    if(!missing.length&&(!first||visual)&&(!last||continuity))break;
    const groups=round?smallBatches(missing):[missing];
    if(!groups.length)groups.push([]);
    for(const [j,group] of groups.entries()){
      const next=round?'导演补写-'+phase.slice(5)+'-'+round+'-'+(j+1):phase;
      if(round)progress(next+' · '+(group.length?'补齐 '+group.map(t=>'S'+t.id).join('、'):'补齐段落衔接'));
      const ids=new Set(group.map(t=>t.sourceId||t.id));
      const source=ctx.source.filter((s,i,rows)=>!group.length||rows.slice(Math.max(i-1,0),i+2).some(q=>ids.has(q.id)));
      const visible=new Set(source.map(s=>s.id));
      const data={...ctx,source,guide:undefined,originalDialogue:undefined,batch:group,
        dialogue:ctx.dialogue.filter(l=>l.shotIds.some(id=>visible.has(id))),
        cast:ctx.cast.map(({name,id,kind,appearance})=>({name,id,kind,appearance})),
        opening:ctx.opening||visual||undefined,story:doc.directorPlan,
        ...(round?{repair:group.map(t=>[t.id,reasons.get(t.id)||'未收到有效内容']),
          confirmed:[...accepted.values()].map(s=>[s.id,s.beats.at(-1).action])}:{})};
      const instruction=integrityInstructions(doc,part,group,revision)+'\n全片依照 story 的角色与物品分工。按本段 timeline 和 batch 的时长逐拍写，禁止复述素材、输出镜号以外的标题或段名引号。'
        +(round?'\n这次仅完成 repair 列出的缺项，confirmed 已完成。'+(!group.length?'不再写任何分镜，返回 shots 空数组，只补 visual 和 continuity。':'先核对 repair 失败原因。'):'');
      const pending=ctx.dialogue.filter(l=>doc.directorPlan?.unresolved?.includes(l.id)&&
        !l.approved&&!l.locked&&!l.synchronized&&ids.has(l.shotIds[0]));
      const sync=pending.length?'\n本批的拍摄节拍还需同步安排以下原片台词的改编。只对这些编号另外在返回 JSON 顶层添加 spoken 数组，格式 [{"id":"原编号","text":"实际要说的简短台词"}]，每条都要返回。沿用原语种、人物与旁白身份，按 brief 和 story 删除旧商品、功效及简报禁止的叙述，配合时长与动作。台词仅写入 spoken，绝不可写入 description、beats 或 sound。编号 '+pending.map(l=>l.id).join('、'):'';
      const request=directorRequest(data);
      // Keep the required beat array inside the JSON example as well as
      // the timing instructions. Some channels copy only the first schema.
      const prompt=revision>=4?request.replace('"description":"可直接照拍的镜头调度","sound"',
        '"description":"数字焦段mm、机位与构图、光影、焦点和运镜","beats":[{"end":数字,"action":"具体表演与动作落点"}],"sound"'):request;
      const reply=await ask(next,instruction+sync+'\n'+prompt,media);
      if(reply?.isolated){
        for(const t of group)isolated.add(t.id);
        continue;
      }
      if(!visual && (round===2||!adaptationProblem(doc.adaptation,reply?.visual)))visual=boundary(reply?.visual);
      if((!continuity||group.at(-1)?.id===batch.at(-1).id) && (round===2||!adaptationProblem(doc.adaptation,reply?.continuity)))
        continuity=boundary(reply?.continuity)||continuity;
      if(!Array.isArray(reply?.shots))continue;
      for(const t of group){
        const rows=reply.shots.filter(r=>String(r?.id).replace(/^S/i,'')===t.id);
        if(rows.length!==1)continue;
        const valid=verifyShot(rows[0],t,ctx.dialogue,false,msg=>reasons.set(t.id,msg));
        if(valid){
          const conflict=adaptationProblem(doc.adaptation,[valid.description,...valid.beats.map(b=>b.action),valid.sound].join('\n'));
          // Only a completed response can enter the bounded repair pass.
          // A valid shot in the same batch is never re-requested.
          // After the final repair keep a structurally valid draft editable.
          // The reviewer can still correct it, and the outgoing prompt check
          // blocks a real generation if this conflict remains.
          if(conflict && round<2){reasons.set(t.id,conflict);continue;}
          accepted.set(t.id,valid);
          for(const l of pending.filter(l=>l.shotIds[0]===t.sourceId||l.shotIds[0]===t.id)){
            const rows=Array.isArray(reply.spoken)?reply.spoken.filter(r=>r?.id===l.id):[];
            const value=rows.length===1&&typeof rows[0].text==='string'?rows[0].text.trim():'';
            if(!value||value.length>Math.max(140,l.text.length*2)||/[\r\n@“”【】]|data:image\//i.test(value)||
              adaptationProblem(doc.adaptation,value))continue;
            Object.assign(l,{original:l.original||l.text,text:value,review:true,synchronized:true});
          }
        }
      }
    }
  }
  return {visual,continuity,isolatedIds:[...isolated],shots:batch.map(t=>accepted.get(t.id)||{id:t.id})};
}

export async function directPart(a,part,index,settings,input={},ask,progress=()=>{},previous='',revision=1) {
  input=referencesForPart(input,part);
  const remaining=input.strategy==='remaining';
  const adaptive=revision>=2 || remaining;
  const original=part;
  if(input.strategy==='compose'||remaining)part={...part,directorGuide:undefined};
  if(input.strategy==='supplement' && !part.directorGuide?.text) {
    part={...part,directorGuide:{text:part.text}};
    if(checkPart(part,a).length)throw Error('当前正文校验未通过，请先修正底稿');
  }
  const ctx=directorContext(a,part,index,settings,input,previous);
  const p={...part,manualBindings:part.manualBindings??part.bindings??'',
    bindings:ctx.guide?part.bindings:boundReferences(part,input,a.adaptation)};
  const targets=remaining?remainingShots(original):ctx.timeline;
  if(!targets.length)return original;
  if(remaining)checkedMarkers(original);
  const batches=(adaptive&&!input.quality?smallBatches:batchTimeline)(targets,!!ctx.guide,input.integrityRevision);
  const sourceShots=a.shots.slice(part.first-1,part.last);
  const writing={mode:'director',shots:[],geminiIds:[],visual:'',continuity:'',batches:batches.length};
  const rejected=new Map(),isolated=new Set();
  const finish=(interrupted=false)=>{
    const missing=targets.filter(t=>!writing.geminiIds.includes(t.id));
    const details=missing.map(t=>'S'+t.id+(rejected.has(t.id)?'（'+rejected.get(t.id)+'）':'')).join('、');
    if(remaining) {
      if(!writing.shots.length)return {...original,risks:[...original.risks,'导演编排待核 · '+details+' 未返回可用的新镜头']};
      const revised=applyRewrites(a,original,writing.shots,writing.batches);
      if(revised.writing===original.writing)return revised;
      if(missing.length && rejected.size) {
        revised.risks=revised.risks.filter(r=>!r.startsWith('导演编排待核'));
        revised.risks.push('导演编排待核 · '+details+' 未完成，保持上版');
      }
      const bound=boundReferences({bindings:original.bindings},input,a.adaptation);
      const existing=new Set((original.bindings||'').split('\n').map(s=>s.trim()));
      const extra=bound.split('\n').filter(line=>line && !existing.has(line.trim()));
      if(extra.length) {
        revised.bindings=bound;
        revised.text=revised.baseline=extra.join('\n')+'\n'+revised.text;
        const errors=checkPart(revised,a);
        if(errors.length)return {...original,risks:[...original.risks,'导演编排待核 · '+errors.join('、')+'，已保留上版正文']};
      }
      return revised;
    }
    writing.origins=Object.fromEntries(ctx.timeline.map(t=>[t.id,writing.geminiIds.includes(t.id)
      ? (ctx.guide?'supplement':'compose'):(ctx.guide?'original':'pending')]));
    const risks=(part.risks||[]).filter(r=>!r.startsWith('导演编排待核') && !(r==='参考素材待补充'&&p.bindings));
    if(missing.length)risks.push('导演编排待核 · '+details+(ctx.guide?' 保留锁定稿':' 未通过逐镜校验'));
    const incomplete=!ctx.guide && (!writing.visual || !writing.continuity);
    if(incomplete)risks.push('导演编排待核 · 缺少整段开场构图或收镜衔接');
    // A recovered stream may contain closed shots without the final envelope.
    // Keep those verified rows, without treating an incomplete reply as final.
    if(!writing.shots.length || (incomplete && !interrupted && !missing.length)) {
      return {...original,risks:[...risks,'导演编排待核 · 结构不完整，已保留上版正文']};
    }
    const text=render(p,ctx,writing);
    if(ctx.guide && writing.shots.some(s=>(s.description&&!text.includes(s.description))||(s.sound&&!text.includes(s.sound)))) {
      return {...original,risks:[...risks,'导演编排待核 · 原稿镜号格式异常，已保留上版正文']};
    }
    const result={...p,risks:missing.length?risks:risks.filter(r=>!/^(分段、对白或素材已调整|导演稿缺镜|精修中断)/.test(r)),
      writing,text,baseline:text};
    result.errors=checkPart(result,a);
    if(result.errors.length)return {...original,risks:[...risks,'导演编排待核 · '+result.errors.join('、')+'，保留上版正文']};
    return result;
  };
  function accept(rows,batch) {
    for(const [k,raw] of rows.entries()){
      const shot=verifyShot(raw,batch[k],ctx.dialogue,!!ctx.guide,reason=>rejected.set(batch[k].id,reason));
      if(!shot)continue;
      writing.shots.push(shot);writing.geminiIds.push(shot.id);
    }
  }
  for(const [j,batch] of batches.entries()) {
    const phase='导演编排-'+pad(index+1)+'-'+pad(j+1);
    const label=phase+' · 第 '+(j+1)+' / '+batches.length+' 批';
    progress(adaptive?label:phase);
    const last=writing.shots.at(-1);
    const adjacent=last && last.id===batches[j-1]?.at(-1)?.id;
    const payload={...ctx,carry:writing.continuity||undefined,opening:writing.visual||undefined,
      lastBeat:adjacent?last.beats?.at(-1):undefined,batch,manualPrompts:manualPrompts(sourceShots,batch)};
    const prompt=remaining?shootingRules+'\n'+rewritePrompt(payload):directorRequest(payload);
    let reply,partial=[];
    const media={images:(input.images||[]).map(r=>r.dataUrl)};
    if(adaptive)media.onPartial=text=>{
      const rows=completeRows(text,batch);
      if(rows.length<=partial.length)return;
      partial=rows;
      progress(label+' · 已接收 '+rows.length+' / '+batch.length+' 镜');
      return JSON.stringify({shots:rows});
    };
    try { reply=input.quality ? await composeBatch(a,p,payload,phase,media,ask,progress,input.integrityRevision) : await ask(phase,prompt,media); }
    catch(e) {
      if(partial.length)accept(partial,batch);
      if(writing.shots.length)e.partialPart=finish(true);
      throw e;
    }
    if(input.quality)for(const id of reply?.isolatedIds||[])isolated.add(id);
    const rows=reply?.shots;
    if(!Array.isArray(rows)||rows.length!==batch.length||rows.some((r,k)=>String(r?.id).replace(/^S/i,'')!==batch[k].id)){
      writing.continuity='';
      if(adaptive && !rows && partial.length)accept(partial,batch);
      for(const t of batch)rejected.set(t.id,'镜号顺序或回执结构不完整');
      continue;
    }
    if(!j || (input.quality && !writing.visual))writing.visual=usableText(reply.visual,ctx.dialogue);
    writing.continuity=usableText(reply.continuity,ctx.dialogue);
    accept(rows,batch);
  }
  if(isolated.size&&input.quality&&input.integrityRevision>=3&&!input.images?.length&&!ctx.guide&&
      !original.locked && !remaining && !sourceShots.some(s=>s.manualPrompt) && (original.sourceOnly||!original.writing?.shots?.length)){
    try{
      await conformScene({doc:a,part:p,ctx,index,writing,isolated,ask,progress,validate:verifyShot,read:usableText,revision:input.integrityRevision});
    }catch(e){
      if(writing.shots.length)e.partialPart=finish(true);
      throw e;
    }
  }
  return finish();
}

// Replace only selected, validated takes. Everything outside these blocks
// (including a preceding model take and the part footer) stays byte-identical.
export function applyRewrites(a,part,rows,batches=0) {
  const targets=remainingShots(part);
  const allowed=new Set(targets.map(t=>t.id));
  const accepted=new Map(rows.map(s=>[s.id,s]));
  if(accepted.size!==rows.length || rows.some(s=>!allowed.has(s.id)))throw Error('重写镜号重复或超出选择范围');
  let text=replaceShots(part,rows,a.lines.filter(l=>l.shotIds.some(id=>
    part.timeline.some(t=>(t.sourceId||t.id.replace(/[a-z]$/,''))===id))));
  // A tag may have been attached only to the replaced take. Retain its
  // binding independently, without restoring that take's old description.
  const tags=value=>value.match(/@[\p{L}\p{N}_-]+/gu)||[];
  const present=new Set(tags(text));
  const lost=(part.bindings||'').split('\n').filter(line=>tags(line).some(tag=>!present.has(tag)));
  if(lost.length)text=lost.join('\n')+'\n'+text;
  const origins={},shots=[],geminiIds=[],localIds=[],missing=[];
  for(const t of part.timeline) {
    const item=accepted.get(t.id)||part.writing?.shots?.find(s=>s.id===t.id);
    const origin=accepted.has(t.id)?'compose':shotOrigin(part,t.id);
    origins[t.id]=origin;
    if(item)shots.push(item);
    if(origin==='local')localIds.push(t.id);
    if(origin==='compose'||origin==='supplement')geminiIds.push(t.id);
    else missing.push(t.id);
  }
  const risks=(part.risks||[]).filter(s=>!s.startsWith('导演编排待核') &&
    (missing.length || !/^(分段、对白或素材已调整|导演稿缺镜|精修中断)/.test(s)));
  if(missing.length)risks.push('导演编排待核 · '+missing.map(id=>'S'+id).join('、')+' 未完成，保持上版');
  const result={...part,text,baseline:text,directorGuide:undefined,risks,
    reason:'本次重写 '+rows.length+' 镜，保留上一版 '+(part.timeline.length-rows.length)+' 镜。可在精修对照中逐镜查看。',
    writing:{...part.writing,mode:'director',shots,origins,geminiIds,localIds,batches,
      comparisonText:part.text,rewrittenIds:[...accepted.keys()]}};
  result.errors=checkPart(result,a);
  if(result.errors.length)return {...part,risks:[...part.risks,'导演编排待核 · '+result.errors.join('、')+'，已保留上版正文']};
  return result;
}
