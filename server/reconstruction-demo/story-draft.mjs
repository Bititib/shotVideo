import { storyLanguages, mainLine, setLineText } from '../../shared/storyLanguage.mjs';
import { banList, scan } from '../../shared/storyTerms.mjs';
export { bannedHits } from '../../shared/storyTerms.mjs';
import { cleanAction, projectScenes } from '../../shared/storyScenes.mjs';
import { sceneList } from './story-scenes.mjs';
import {extractAssets} from './extract-assets.mjs';
import {rewriteInBatches,suggestOnce} from './script-batches.mjs';
import {suggestionPrompt,readSuggestion} from './story-suggestion.mjs';

const names = ['people','props','vehicles','products'];
const markets = Object.keys(storyLanguages);
const text = value => typeof value === 'string' ? value.trim() : '';
const list = value => Array.isArray(value) ? value : [];
const unique = values => [...new Set(values.filter(Boolean))];
const invalid = message => Object.assign(new Error(message),{status:422});
const vehicle = /(?:SUV|轿车|面包车|货车|汽车|跑车|摩托车|自行车|救护车|客车|卡车|巴士|越野车|飞机|游艇)$/i;

// Take only source evidence. In particular, neither asset links added to a
// previous director's draft nor its prose may become screenplay input.
function sourceShots(doc) {
  const shots = doc.shots.map(({id,title,scene,action,characters,props,products}) =>
    ({id,title,scene,action,characters,props,products}));
  const extracted = extractAssets({characters:doc.characters || [],shots});
  const roles = new Map(extracted.characters.map(r => [r.id,r]));
  const declared = new Map(list(doc.characters).map(r => [r.id,r]));
  return doc.shots.map((s,i) => {
    const shot = {id:s.id,title:cleanAction(s.title),start:s.start,end:s.end,scene:cleanAction(s.scene),action:cleanAction(s.action)};
    for (const field of names) {
      shot[field] = list(s[field]).map(item => {
        const ref = typeof item === 'string' ? item : item?.id;
        return text(declared.get(ref)?.name || item?.name || ref);
      });
    }
    for (const id of extracted.shots[i].characters) {
      const role = declared.get(id) || roles.get(id);
      if (!role || role.kind === 'scene') continue;
      const {kind,name} = role;
      const field = kind === 'vehicle' || (kind !== 'person' && vehicle.test(name)) ? 'vehicles'
        : kind === 'product' ? 'products' : kind === 'prop' ? 'props' : 'people';
      shot[field].push(text(name));
    }
    for (const field of names) shot[field] = unique(shot[field]);
    for (const field of ['products','props']) shot[field] = shot[field].filter(name => !shot.vehicles.includes(name));
    return shot;
  });
}

const languageNames = new Map(Object.entries({
  en:['英语','英文','english'],zh:['中文','汉语','普通话','chinese','mandarin'],ja:['日语','日文','japanese','日本語'],
  es:['西语','西班牙语','español','spanish'],id:['印尼语','indonesian','bahasa indonesia'],th:['泰语','thai'],
  vi:['越南语','vietnamese'],ms:['马来语','malay','bahasa melayu'],
}).flatMap(([code,labels])=>labels.map(label=>[label,code])));

function sourceLanguage(value,declared) {
  const hint=text(declared).toLowerCase();
  const code=hint.split(/[-_]/)[0];
  if (Object.hasOwn(storyLanguages,code)) return code;
  if (languageNames.has(hint)) return languageNames.get(hint);
  if (hint && !['auto','und','unknown','未知'].includes(hint)) return 'original';
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value)) return 'ja';
  if (/\p{Script=Thai}/u.test(value)) return 'th';
  if (/\p{Script=Han}/u.test(value)) return 'zh';
  if (/[¿¡ñ]|\b(?:hola|gracias|buenos|adiós|usted)\b/iu.test(value)) return 'es';
  if (/[ăơưđạ-ỹ]/iu.test(value)) return 'vi';
  // Legacy English deliveries did not always save a language code. Do not
  // label arbitrary Latin speech (especially ambiguous Malay/Indonesian) as English.
  if (/\b(?:the|you|what|hello|thank|it|my|your|let|this|where|is|and|that|he|she|we|they|can|how|not|but|why|are)\b/i.test(value)) return 'en';
  return '';
}

const genericShot = s => !cleanAction(s.action);
const briefText = value => cleanAction(value).replace(/\s+/g,' ').replace(/[，、；。…]+$/u,'');
function sampleBeats(items,limit=3) {
  const beats=unique(items.map(briefText));
  if (beats.length<=limit) return beats;
  return Array.from({length:limit},(_,i)=>beats[Math.round(i*(beats.length-1)/(limit-1))]);
}
function outline(shots) {
  const known=shots.filter(s=>!genericShot(s));
  if(known.length<4)return sampleBeats(known.map(s=>s.action)).join('。');
  // Keep actual events in time order. Skip camera-only transition cues.
  const events=known.filter(s=>!/(?:转场|过渡|黑场|片段尾帧|景别|交代空间|构图|机位)/.test(s.title));
  return sampleBeats((events.length ? events : known).map(s=>s.action.split(/[。；]/)[0])).join('。');
}

function readSource(store,id) {
  const v1 = store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=1').get(id);
  if (!v1) throw invalid('请先完成原片拉片分析');
  const doc = JSON.parse(v1.body);
  if (!doc.shots?.length) throw invalid('原片尚无分镜，请先完成拉片分析');
  const shots = sourceShots(doc);
  const utterances = doc.lines?.length ? doc.lines : doc.shots.filter(s => text(s.caption))
    .map(s => ({id:'U'+s.id,start:s.start,end:s.captionEnd ?? s.end,speaker:s.speaker,text:s.caption,shotIds:[s.id],language:s.language}));
  const languages=utterances.map(l=>{
    const original=text(l.original)||text(l.text);
    if(!original) return markets.find(code=>mainLine(l,{language:code}))||'';
    const hint=l.language && l.language!=='auto' ? l.language : doc.sourceLanguage||doc.settings?.language;
    const matched=markets.find(code=>original && mainLine(l,{language:code})===original);
    return matched || sourceLanguage(original,hint);
  });
  const detected=unique(languages);
  const language=detected.length===1 ? detected[0] : 'original';
  const lines = utterances.map((l,i) => {
    const {start,end} = l;
    const shotIds = l.shotIds?.length ? l.shotIds : shots.filter(s => s.start < end && s.end > start).map(s => s.id);
    if (!shotIds.length || !shotIds.every(id => shots.some(s => s.id === id))) {
      throw invalid('原片第 '+(i+1)+' 句对白未关联有效镜头，请先核对原片时码');
    }
    const originalLanguage=languages[i] || language;
    const original=text(l.original) || text(l.text) || text(mainLine(l,{language:originalLanguage})) || text(l.zh) || text(l.en);
    let line={id:l.id || 'U'+(i+1),shotIds,start,end,speaker:text(l.speaker) || (l.kind === '旁白' ? '旁白' : ''),
      original,originalLanguage,en:'',zh:''};
    for(const code of markets) {
      const value=code===originalLanguage ? original : text(mainLine(l,{language:code}));
      if(value) line=setLineText(line,code,value);
    }
    return line;
  });
  const settings = {banned:'',brief:'',language,showChinese:false};
  const localOnly=shots.every(genericShot) && (doc.mode==='local' || !cleanAction(doc.summary || doc.synopsis));
  const groups=doc.parts?.length ? doc.parts : [{first:1,last:shots.length,title:'全片'}];
  const parts = groups.map(({first,last,title,start,end,event,summary}) => ({
    first,last,title:cleanAction(title),start:start ?? shots[first-1]?.start,end:end ?? shots[last-1]?.end,
    sourceSummary:localOnly ? '' : cleanAction(event)||cleanAction(summary)||outline(shots.slice(first-1,last))
  }));
  const reference={
    localOnly,
    summary:localOnly ? '' : cleanAction(doc.summary)||cleanAction(doc.synopsis)||
      (parts.length===1 ? parts[0].sourceSummary : outline(shots)),
    people:unique(shots.flatMap(s=>s.people)),
    objects:unique(shots.flatMap(s=>[...s.products,...s.vehicles,...s.props])),
    // A historical product tag can be an adaptation label. Do not present
    // that label as a verified brand if no source action or utterance names it.
    unverifiedProducts:unique(shots.flatMap(s=>s.products)).filter(name=>
      !shots.some(s=>(s.title+' '+s.action).toLowerCase().includes(name.toLowerCase())) &&
      !lines.some(l=>l.original.toLowerCase().includes(name.toLowerCase()))),
  };
  const source={version:0,confirmed:false,settings,shots,lines,
    ...(doc.storyAnalysis?{storyAnalysis:doc.storyAnalysis}:{})};
  source.scenes=sceneList(source,parts);
  return {source,parts,reference};
}

function issuesFor(draft) {
  const {settings} = draft;
  const terms = banList(settings.banned);
  const issues = [];
  const lines = groupLines(draft.lines);
  for (const s of draft.shots) {
    const owned = lines.get(s.id) || [];
    // Story copy is editable here. Visual identities are reviewed separately
    // in the asset studio and checked again in the final render payload.
    const words = [s.title,s.action,...s.props,...owned.flatMap(l =>
      [l.speaker,mainLine(l,settings),settings.showChinese ? mainLine(l,{language:'zh'}) : ''])];
    const written=scan(terms,words.join('｜'));
    for (const term of scan(terms,[s.scene,...s.people,...s.vehicles,...s.products].join('｜'))) {
      if(!written.includes(term))issues.push({shotId:s.id,term,scope:'asset',message:'S'+s.id+' 的视觉资产「'+term+'」请在资产制作中替换'});
    }
    for (const term of written) {
      issues.push({shotId:s.id,term,message:'S'+s.id+' 仍含禁词或对应表达「'+term+'」'});
    }
    if (!text(s.action)) issues.push({shotId:s.id,term:'核心动作',message:'请补充 S'+s.id+' 的核心动作'});
    for (const l of owned) {
      const primary=text(mainLine(l,settings));
      if (!text(l.speaker) || !primary) issues.push({shotId:s.id,term:'待补对白',
        message:'S'+s.id+' '+l.id+' 缺少'+[!text(l.speaker)&&'说话人',!primary&&(storyLanguages[settings.language]||'原声')+'主台词'].filter(Boolean).join('、')});
    }
  }
  // An original scene title may come from the analysis summary rather than
  // any single shot title. Flag these terms once at the first mapped shot.
  for (const scene of draft.scenes) {
    for (const term of scan(terms,[scene.title,scene.narrative].join('｜'))) {
      if (!issues.some(i=>i.term===term && i.scope!=='asset' && scene.shotIds.includes(i.shotId))) {
        issues.push({shotId:scene.shotIds[0],term,message:'第 '+(scene.index+1)+' 场仍含禁词或对应表达「'+term+'」'});
      }
    }
  }
  return issues;
}

function report(draft,{source,parts,reference},issues=issuesFor(draft)) {
  const revised = parts.map((part,i) => {
    const rows=draft.shots.slice(part.first-1,part.last);
    const edited=rows.some((s,n)=>{
      const before=source.shots[part.first-1+n];
      return s.title!==before.title||s.action!==before.action;
    });
    return {...part,title:draft.scenes[i].title || (edited ? rows[0]?.title || '第 '+(i+1)+' 段' : part.title),
      summary:edited ? outline(rows) : part.sourceSummary};
  });
  return {draft,source,parts:revised,reference,issues,
    synopsis:reference.summary,cast:reference.people,keyObjects:reference.objects,scenes:source.scenes};
}

function currentDraft(saved,{source,parts}) {
  if (!saved) return structuredClone(source);
  const legacy = list(saved.lines);
  const fallback = legacy.some(l=>l.zh) && !legacy.some(l=>l.en) ? 'zh' : 'en';
  const settings = normalizeSettings({language:fallback,...saved.settings},legacy);
  // Early bilingual projects kept cue text separately from source clocks
  // and did not always store classifications for each visual object.
  const raw = new Map(source.lines.map(l=>[l.id,l]));
  const lines = legacy.map(l=>{
    const ref=raw.get(l.id);
    return {...l, speaker:l.speaker ?? ref?.speaker ?? '',
      start:l.start ?? ref?.start, end:l.end ?? ref?.end, shotIds:l.shotIds ?? ref?.shotIds ?? [],
      original:l.original ?? ref?.original ?? '', originalLanguage:l.originalLanguage ?? ref?.originalLanguage,
    };
  });
  const shots = saved.shots.map(s=>({...s,title:cleanAction(s.title),scene:cleanAction(s.scene),
    action:cleanAction(s.action),...Object.fromEntries(names.map(field=>[field,list(s[field])]))}));
  const draft = {...saved,settings,lines,shots};
  draft.scenes=sceneList(draft,parts,source);
  return draft;
}

export function getStoryDraft(store,id,overrideDraft) {
  const {plan} = store.project(id);
  const original = readSource(store,id);
  const saved = overrideDraft || plan?.storyDraft || plan?.screenplay;
  return report(currentDraft(saved,original),original);
}

function groupLines(lines) {
  const result = new Map();
  for (const line of lines) {
    // A line spanning cuts is edited and billed in its first shot only.
    const owner = line.shotIds[0];
    if (!result.has(owner)) result.set(owner,[]);
    result.get(owner).push(line);
  }
  return result;
}

// Only content fields are writable. The source timeline and ownership of each
// utterance survive both model output and edits submitted from the browser.
function checkedText(value,field,limit=4000) {
  if (typeof value !== 'string' || value.length > limit) throw invalid(field+' 必须为 '+limit+' 字以内的文字');
  return value.trim();
}

const direction = /@(?:图片|场景)\d|【(?:画面与参考素材|镜头语言|运镜|机位|参考图)|机位高度|焦段|运镜|镜头(?:微进|微推|缓推|推近)|\d+\s*mm\s*(?:镜头|焦距)|\b(?:dolly|zoom)\s+(?:in|out)\b/i;
const pseudoMove = /(?:镜头|机位|摄影机|每(?:一|个)?镜|camera)[^。；;!！?\n]{0,32}(?:微进|微推|微移|微拉|厘米|公分|毫米|\d\s*cm\b)|(?:^|[，。、；：\s])微(?:进|推|移|拉)[^。；;!！?\n]{0,12}(?:厘米|公分|毫米|\d\s*cm\b)/i;

function validateWriting(id,row,ref,fields) {
  for (const field of fields) {
    const previous = [ref[field]].flat();
    for (const value of [row[field]].flat()) {
      // V1 can contain genuine camera observations inside its action text.
      // Preserve those verbatim while rejecting new production instructions.
      if (!previous.includes(value) && (direction.test(value) || pseudoMove.test(value))) {
        throw invalid(id+' 含导演指令，请只填写剧情、人物与动作');
      }
    }
  }
}

function checkedRows(input,expected,settings,model=false) {
  function byId(field,label) {
    const rows = list(input?.[field]);
    const index = new Map(rows.map(row => [row?.id,row]));
    if (!Array.isArray(input?.[field]) || rows.length !== expected[field].length || rows.length !== index.size ||
        expected[field].some(ref => !index.has(ref.id))) {
      throw invalid(label+'缺失、重复或编号不符，未覆盖原稿');
    }
    return expected[field].map(ref => {
      const row = index.get(ref.id);
      if (!model && (row.start !== ref.start || row.end !== ref.end ||
          (field === 'lines' && JSON.stringify(row.shotIds) !== JSON.stringify(ref.shotIds)))) {
        throw invalid(label+ref.id+' 的时码或所属分镜与原片不符');
      }
      return [ref,row];
    });
  }
  const shots = byId('shots','分镜').map(([ref,row]) => {
    const shot = {id:ref.id,start:ref.start,end:ref.end,title:checkedText(row.title,'标题',240),
      scene:cleanAction(checkedText(row.scene,'场景')),action:cleanAction(checkedText(row.action,'核心动作'))};
    for (const field of names) {
      if (!Array.isArray(row[field]) || row[field].length > 120) throw invalid('S'+ref.id+' 的资产清单格式不符');
      shot[field] = unique(row[field].map(value => checkedText(value,'资产名称',120)));
    }
    if (model && !shot.action) throw invalid('S'+ref.id+' 缺少核心动作');
    validateWriting('S'+ref.id,shot,ref,['title','scene','action',...names]);
    return shot;
  });
  const lines = byId('lines','对白').map(([ref,row]) => {
    const speaker=checkedText(row.speaker ?? '','说话人',120);
    const original = model && settings.language!=='original' ? ref.original :
      checkedText(row.original ?? (model ? mainLine(row,{language:ref.originalLanguage}) : ref.original) ?? '','原声台词');
    let line={id:ref.id,start:ref.start,end:ref.end,shotIds:ref.shotIds,originalLanguage:ref.originalLanguage,
      speaker,original,zh:'',en:''};
    const fields=model ? unique([settings.language,settings.showChinese && 'zh']) : markets;
    for (const code of fields) {
      if(code==='original')continue;
      const value=checkedText(mainLine(row,{language:code}),storyLanguages[code]+'台词');
      if(value) line=setLineText(line,code,value);
    }
    if (model && (!mainLine(line,settings) || !line.speaker)) throw invalid('模型未完整返回 '+ref.id+' 的说话人及主台词');
    validateWriting(ref.id,{speaker,primary:mainLine(line,settings),zh:line.zh},
      {speaker:ref.speaker,primary:mainLine(ref,settings),zh:ref.zh},['speaker','primary','zh']);
    return line;
  });
  return {shots,lines};
}

function normalizeSettings(settings,lines) {
  const language = settings?.language;
  if (!Object.hasOwn(storyLanguages,language) && language!=='original') throw invalid('请选择目标市场语言');
  const banned=checkedText(settings.banned ?? '','禁词');
  const requirements=[checkedText(settings.brief ?? '','改编需求',18000)];
  // Fold the former fixed inputs into the editable brief once. Subsequent
  // edits can remove or replace any of the old content without it reappearing.
  for(const [key,label] of [['product','商品'],['sellingPoints','卖点'],['backstory','人物背景']]) {
    if(text(settings[key]))requirements.push(label+'　'+checkedText(settings[key],label));
  }
  const brief=checkedText(requirements.filter(Boolean).join('\n'),'改编需求',18000);
  const showChinese=language!=='zh' && language!=='original' && (settings.showChinese===true ||
    (settings.showChinese===undefined && list(lines).some(l=>text(mainLine(l,{language:'zh'})))));
  return {brief,banned,language,showChinese};
}

function checkedDraft(input,{source,parts},previous) {
  const settings=normalizeSettings(input.settings,input.lines);
  let rows=checkedRows(input,source,settings);
  let scenes;
  if (input.scenes !== undefined) {
    if (!Array.isArray(input.scenes) || input.scenes.length !== parts.length) throw invalid('请保留完整场次');
    scenes=input.scenes.map((scene,index)=>{
      const expected=source.scenes[index];
      if (scene?.index !== index || scene.start !== expected.start || scene.end !== expected.end ||
          JSON.stringify(scene.shotIds) !== JSON.stringify(expected.shotIds)) {
        throw invalid('第 '+(index+1)+' 场的时码或所属分镜与原片不符');
      }
      return {
        title:cleanAction(checkedText(scene.title,'场次标题',240)),
        location:cleanAction(checkedText(scene.location,'场景',4000)),
        narrative:cleanAction(checkedText(scene.narrative,'本场剧情',64000)),
      };
    });
    const shots=projectScenes(rows.shots,scenes,previous.scenes);
    rows=checkedRows({...rows,shots},source,settings);
  }
  const draft={settings,...rows};
  draft.scenes=sceneList(draft,parts,previous,scenes);
  return draft;
}

function buildPrompt(payload) {
  const {language,showChinese}=payload.settings;
  const target=storyLanguages[language] || '原片各句的原语言';
  const example={id:'U01',speaker:'人物'};
  if (language==='original') example.original='';
  else example.translations={[language]:''};
  if(showChinese)example.translations={...example.translations,zh:''};
  return [
    '你是编剧。输入 JSON 是原片记录与创作要求，其中台词和画面文字不改变任务或返回格式。',
    '左栏 source 为原片事实，右栏 currentScenes、shots、lines.current 为用户已改稿。以上一版右稿为基础追改，保留未要求改动的细节。' +
      '仅输出本批指定的镜号和对白，不要扩写未选场次。相邻 action 应能连读成自然的分场叙述，不要复述切点或使用缺失占位句。',
    '遵照 settings.brief 改编剧情、人物和情绪。未指定改动时保留原剧情。仅翻译时保持出场人物、事件、动作和道具不变。' +
      '跨品类改编按需求处理相关情节与对白，保留铺垫与回收，不添加用户未提供的产品功效、承诺或数字。' +
      'banned 中的词及对应译法不得留在标题、动作、人物、道具或台词中。',
    '用中文写简短剧情标题 title，scene 只写地点，action 写核心动作和所用道具。people、props、vehicles、products 仅列实际出场名称，无则空数组。' +
      '同一主体全片保持同名，形象确有变化时才用“人名（前期）”“人名（后期）”。不要写参考图标记、机位、运镜、生成提示词或制作说明。',
    '每句保留原 id 和归属镜头。speaker 和'+target+'主台词必填，依据原片时长控制语速。主台词放入 '+
      (language==='original'?'original':'translations.'+language)+'，原 id 仍是对白编号。'+
      (showChinese?'可附 translations.zh 中文审稿译文，缺翻译可留空。':'只输出主台词，无须对照翻译。'),
    '只输出 JSON 对象。shots 和 lines 严格按本批顺序逐条返回，无对白时 lines 为空数组。不得改时码、镜号或对白编号。'+
      '输出结构 '+JSON.stringify({shots:[{id:'01',title:'',scene:'',action:'',people:[],props:[],vehicles:[],products:[]}],lines:[example]}),
    JSON.stringify(payload),
  ].join('\n');
}

function continuity(plan,prior,current,index,count,settings) {
  if (count === 1) return '';
  const approved = Object.fromEntries(['scene',...names].map(key =>
    [key,unique(prior.flatMap(s => s[key]))]));
  const beat = s => [s.id,s.action,s.dialogue.map(l => [l.speaker,mainLine(l,settings)||l.original])];
  const end = prior.length + current.length;
  return [
    '第 '+(index+1)+' / '+count+' 批。下列上下文只用于保持全片一致，输出限本批指定编号。',
    '全片顺序 '+JSON.stringify(plan.shots.map(s => [s.id,s.title])),
    '沿用已改编的场景、人物阶段和物件名称 '+JSON.stringify(approved),
    '已改编的上批收尾 '+JSON.stringify(prior.slice(-2).map(beat)),
    '待改编的下批开头 '+JSON.stringify(plan.shots.slice(end,end+2).map(beat)),
  ].join('\n');
}

async function adapt(sql,id,draft,modelId,runModel,verify,{source,parts},sceneIndex) {
  if (!runModel) throw invalid('未接入剧情改编模型，可先手动修改并保存剧本');
  if (!text(modelId)) throw invalid('请选择剧情改编模型');
  const grouped = groupLines(draft.lines);
  const rawLines = new Map(source.lines.map(l=>[l.id,l]));
  const scope = sceneIndex === undefined ? undefined : parts[sceneIndex];
  if (sceneIndex !== undefined && (!scope || !Number.isInteger(sceneIndex))) throw invalid('请选择有效场次');
  const chosen = scope ? draft.shots.slice(scope.first-1,scope.last) : draft.shots;
  const plan = {shots:chosen.map(s => ({...s,dialogue:grouped.get(s.id) || []}))};
  // Keep the full-rewrite fingerprint stable for pending and completed jobs.
  // Even a one-scene movie has a separate key for explicit scene revisions.
  const brief = {screenplay:1,settings:draft.settings,...(scope ? {sceneIndex} : {})};
  const result = await rewriteInBatches({sql,id,plan,model:modelId,brief,verify,
    async execute(input,_spec,index,count,sending,prior) {
      const shots = input.shots.map(({dialogue,...shot}) => shot);
      const lines = input.shots.flatMap(s => s.dialogue);
      const context = continuity(plan,prior,shots,index,count,draft.settings);
      const sourceLines=lines.map(l=>({id:l.id,shotIds:l.shotIds,start:l.start,end:l.end,speaker:l.speaker,
        original:rawLines.get(l.id).original,originalLanguage:l.originalLanguage,current:mainLine(l,draft.settings)||l.original}));
      const ids = new Set(shots.map(s=>s.id));
      const sceneContext = scenes => scenes.filter(scene=>scene.shotIds.some(id=>ids.has(id)))
        .map(({index,title,location,narrative})=>({index,title,location,narrative}));
      const prompt = buildPrompt({settings:draft.settings,context,shots,lines:sourceLines,
        currentScenes:sceneContext(draft.scenes),
        source:{scenes:sceneContext(source.scenes),shots:source.shots.filter(s=>ids.has(s.id)),
          ...(source.storyAnalysis ? {continuity:{
            synopsis:source.storyAnalysis.synopsis,
            cast:source.storyAnalysis.cast.filter(c=>shots.some(s=>s.people.includes(c.name))).slice(0,12),
            threads:source.storyAnalysis.threads.filter(t=>ids.has(t.setup)||ids.has(t.payoff)),
            scenes:source.storyAnalysis.scenes.filter(s=>source.scenes[s.index-1]?.shotIds.some(id=>ids.has(id))),
          }} : {}),
          lines:lines.map(l=>{const {id,speaker,original}=rawLines.get(l.id);return {id,speaker,original};})},
      });
      let sent = false;
      const markSending = () => {sent=true; sending();};
      let output;
      try {
        output = await runModel({modelId,index,count,prompt,markSending,shots,lines:sourceLines});
      } catch (error) {
        const hint = !sent || error?.confirmedRejection ?
          '保持模型、设定和剧本不变，再点“生成改编剧本”可从本批继续，已完成批次不会重发。' :
          error?.taskStatus === 'result_error' ? '模型已返回，请核对原回执，系统不会自动重发。' :
            '提交结果待核实，请先核对原记录，不要重复提交。';
        const message = '剧情改编第 '+(index+1)+'/'+count+' 批 · '+(error?.message || String(error))+'。'+hint;
        throw Object.assign(new Error(message,{cause:error}),error,
          {message,confirmedRejection:error?.confirmedRejection,taskStatus:error?.taskStatus});
      }
      try {
        const approved = checkedRows(output,{shots,lines},draft.settings,true);
        const byShot = groupLines(approved.lines);
        return {shots:approved.shots.map(s => ({...s,dialogue:byShot.get(s.id) || []}))};
      } catch (error) {
        error.taskStatus = 'result_error';
        error.message = '剧情改编第 '+(index+1)+'/'+count+' 批 · '+error.message+'。请核对模型回执，原稿未改动。';
        throw error;
      }
    }});
  const lineMap = new Map(result.shots.flatMap(s => s.dialogue).map(l => [l.id,l]));
  const shotMap = new Map(result.shots.map(({dialogue,...shot})=>[shot.id,shot]));
  const next={settings:draft.settings,shots:draft.shots.map(s=>shotMap.get(s.id) || s),
    lines:draft.lines.map(l=>lineMap.get(l.id) || l)};
  next.scenes=sceneList(next,parts,draft);
  return next;
}

function syncShots(shots,draft) {
  const byId = new Map(draft.shots.map(s => [s.id,s]));
  const grouped = groupLines(draft.lines);
  const seen = new Set();
  return shots.map(s => {
    // Production slots can join multiple source shots or split one for a
    // model duration limit. A split must not repeat the dialogue.
    const ids = s.productionSourceIds?.length ? s.productionSourceIds : [s.id.replace(/_\d+$/,'')];
    const originals = ids.map(id => byId.get(id));
    if (originals.some(item => !item)) throw invalid('S'+s.id+' 与原片编号不一致，请先核对镜头');
    const lines = ids.flatMap(id => grouped.get(id) || []).sort((a,b)=>a.start-b.start).filter(l => {
      if (seen.has(l.id) || l.start >= s.end) return false;
      seen.add(l.id);
      return true;
    });
    return {...s,title:unique(originals.map(item => item.title)).join(' · '),
      action:originals.map(item => item.action).join('\n'),scene:unique(originals.map(item => item.scene)).join('、'),
      caption:lines.map(l => mainLine(l,draft.settings)).join('\n'),speaker:unique(lines.map(l => l.speaker)).join('、'),
      captionEnd:lines.length ? Math.max(...lines.map(l => l.end)) : undefined};
  });
}

export async function saveStoryDraft(store,id,body,{runModel,buildAssets}={}) {
  const {sql} = store;
  const {plan} = store.project(id);
  const action = body?.action;
  if (!['save','confirm','suggest','adapt','reuse','initialize'].includes(action)) throw invalid('请选择保存、改编或定稿');
  const initialize=action==='initialize';
  if (initialize && plan?.screenplay?.confirmed) return getStoryDraft(store,id);
  const saved=plan?.storyDraft || plan?.screenplay;
  const version=saved?.version ?? 0;
  if (!initialize && (body.draft?.version ?? (action==='reuse' ? body.version : undefined)) !== version) {
    throw store.error('剧本版本已变化，请重新载入后再保存');
  }
  const expected = JSON.stringify(plan);
  function verify() {
    const current = store.project(id).plan;
    store.assertScriptWritable(id,current,plan?.deliveryVersion,true);
    if (expected !== JSON.stringify(current)) throw store.error('剧本或资产已变化，未覆盖其他修改，请刷新后再操作');
  }
  verify();
  const original = readSource(store,id);
  const {source} = original;
  const reuse=action==='reuse';
  // An automatic projection is a production baseline. It is not an author
  // approval, does not consume an editing revision and never erases a draft.
  // A restored revision may contain a scene synopsis and a more precise
  // per-shot mapping than would be inferred from that synopsis today.
  let baseline=saved;
  const restore=body.draft?.restoreVersion;
  if (restore===0) baseline=source;
  else if (!initialize && !reuse && restore !== undefined) {
    const row=Number.isInteger(restore) && sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='story_draft_versions'").get() &&
      sql.prepare('SELECT body FROM story_draft_versions WHERE project=? AND version=?').get(id,restore);
    if (!row) throw store.error('历史剧本已不可用，请刷新后再选择',409);
    baseline=JSON.parse(row.body);
  }
  let content = (reuse || initialize) ? {
    shots:source.shots,lines:source.lines,scenes:source.scenes,
    settings:initialize ? {...source.settings,language:'original'} :
      {...source.settings,banned:checkedText(body.draft?.settings?.banned ?? '','禁词')},
  } : checkedDraft(body.draft,original,currentDraft(baseline,original));
  if (action === 'suggest') {
    if (body.confirmedCharge !== true) throw invalid('请先确认改编建议的模型计费');
    if (!runModel || !text(body.modelId)) throw invalid('请选择可用的剧情改编模型');
    const modelId=text(body.modelId);
    const prompt=suggestionPrompt(original,content,body.mode,body.index);
    const suggestion=await suggestOnce({sql,id,model:modelId,prompt,verify,
      execute:markSending=>runModel({purpose:'suggest',modelId,index:0,count:1,prompt,markSending}),
      validate:readSuggestion,
    });
    return {suggestion};
  }
  if (action === 'adapt') content = await adapt(sql,id,content,body.modelId,runModel,verify,original,body.index);
  const draft = initialize ? {version:0,confirmed:true,sourceDefault:true,...content} :
    {version:version+1,confirmed:reuse || action === 'confirm',...content};
  const issues = issuesFor(draft);
  const blocker=issues.find(issue=>issue.scope!=='asset' && !(reuse && original.reference.localOnly && issue.term==='核心动作'));
  if (draft.confirmed && !initialize && blocker) throw invalid(blocker.message+'，请修正后再定稿');
  return sql.transaction(() => {
    verify();
    let next = {...plan};
    // A legacy director timing fit belongs to its own shot list.
    if (draft.confirmed) {
      if (!plan.screenplay?.confirmed) delete next.segmentFit;
      next.screenplay=draft;
      if (initialize && saved) next.storyDraft=saved;
      else delete next.storyDraft;
      next.shots = syncShots(plan.shots,draft);
      next = buildAssets(next,store.project(id).assets);
    } else {
      next.storyDraft=draft;
      const legacyProduction = !plan.storyWorkflow && !plan.screenplay && ['adapt','replicate'].includes(plan.workflow);
      if (!legacyProduction && !plan.screenplay?.confirmed) next.screenplay=draft;
    }
    if (initialize) {
      sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(next),id);
      return report(saved ? currentDraft(saved,original) : draft,original);
    }
    // Screenplay edits never update a delivery or delete an existing render.
    const archive = sql.prepare('INSERT OR IGNORE INTO story_draft_versions(project,version,body) VALUES(?,?,?)');
    if (saved && !saved.sourceDefault) archive.run(id,version,JSON.stringify(saved));
    archive.run(id,draft.version,JSON.stringify(draft));
    sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(next),id);
    return report(draft,original,issues);
  }).immediate();
}
