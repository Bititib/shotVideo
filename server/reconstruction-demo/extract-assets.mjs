// Older deliveries only labelled people and products. Read those deliveries
// locally, without treating a part's whole script as evidence for every shot.
const list=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value.trim():'';
const key=value=>text(value).normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const missing=/^(?:无|待定|未知|不明|不详|未识别|待辨认|待核实?|无法判断|未提供|未命名|unknown|none|null|n\/a|[-—?？]+)(?:场景|道具|产品|物品)?$/i;
const valid=value=>text(value)&&!missing.test(text(value));
const clean=value=>text(value).replace(/\s+/g,' ').slice(0,180);

// Exclude dialogue, production prohibitions and audio cues. A mentioned
// object is not necessarily visible, especially after adapting an advert.
function visual(value) {
  return text(value).replace(/(?:同期声与衔接|声音　|旁白)[^\n]*/g,'')
    .replace(/“[^”]*”|「[^」]*」|https?:\/\/[^\s，。]+/g,'')
    .replace(/[^，。；\n]{0,64}(?:不入画|留给下一段|未出现|不出镜|不得入镜|声桥|处于画外|位于画外|藏于袖口|不在画内)[^，。；\n]*/g,'')
    .replace(/(?:禁止|不可出现|不(?:要|能|再|得|许)?(?:出现|显示|添加|放置|展示|使用|拍到)|不要|避免|未(?:见|入画)|没有|无任何|画外|下一镜|下一段|全程无|不含|去掉|移除)[^。；\n]*/g,'')
    .replace(/(?:^|[，。；、\s])无[^，。；\n]*/g,'');
}

function directorShots(doc) {
  const bySource=new Map(),byTake=new Map();
  for(const part of list(doc?.parts)){
    if(part.sourceOnly)continue;
    const rows=new Map(list(part.writing?.shots).map(row=>[row.id,row]));
    const blocks=new Map();
    // Use the saved text, including supplements and audited edits. Do not
    // import a previous draft, binding preamble or the continuity footer.
    for(const block of text(part.text).split(/^\d+(?:\.\d+)?[ \t]*[–—-][ \t]*\d+(?:\.\d+)?[ \t]*[｜|][ \t]*S/gm).slice(1)){
      const [,id,body]=block.match(/^(\d+[a-z]?)(.*)/s)||[];
      if(id)blocks.set(id,body.split(/\n\s*【/)[0]);
    }
    const timeline=list(part.timeline);
    for(const t of timeline.length?timeline:[...new Set([...blocks.keys(),...rows.keys()])].map(id=>({id}))){
      const sourceId=t.sourceId||t.id.replace(/[a-z]$/,'');
      const row=rows.get(t.id);
      const body=visual(blocks.get(t.id)||[row?.description,...list(row?.beats).map(b=>b.action)].join('\n'));
      const take={id:t.id,sourceId,body};
      byTake.set(t.id,take);
      if(!bySource.has(sourceId))bySource.set(sourceId,[]);
      bySource.get(sourceId).push(take);
    }
  }
  return {bySource,byTake};
}

// Legacy scene fields often contain framing details or several descriptions
// of the same set. Match places, never a shot size, transition or prop closeup.
const places=[
  ['纪念品店',/纪念品店/],['诊室',/诊室|诊疗室/],['餐馆',/餐馆|餐厅|餐饮店/],
  ['咖啡馆',/咖啡馆|咖啡店|咖啡厅/],['摊位',/摊位|路边摊|街边摊|地摊|摊桌/],
  ['街道',/街道|街边|街头|人行道|路边|路沿|街景|街角/],['车内',/车厢内|车窗内|车内/],
  ...'厨房 卧室 书房 客厅 门廊 庭院 办公室 会议室 教室 医院 车间 工坊 仓库 公园 商场 车站 机场 海滩'.split(' ').map(name=>[name,new RegExp(name)]),
];
export function place(value,freeText=false) {
  const first=text(value).split(/[，,。；;·｜|\n]/)[0];
  if(!valid(first)||/黑场|黑屏|纯黑|白场|空白画面|未知|待核|black screen|unknown|transition/i.test(first))return '';
  const area=freeText?value.slice(0,125).replace(/(?:窗外|门外|远处)[^，。；\n]*|[^，。；\n]*带回的同一/g,''):first;
  const found=places.find(([,pattern])=>pattern.test(area));
  if(found)return found[0];
  if(freeText||first.length>24||/^(?:室内|室外|户外|室内背景虚化|明亮室内|背景虚化|内景|外景|转场|特写)$/.test(first))return '';
  return /(?:区|院|校|房|家|巷|厅|厂|馆|室|廊|店|台|街|路|城|村|山|湖|园|站|场|广场|森林|大海|草地|树林|停车场|楼道|小径|店铺|海边)(?:内|外|门口|前)?$/.test(first)
    ||/^[a-z][a-z -]{1,22}$/i.test(first)?first:'';
}

// Conservative fallback for old, untyped footage. New analyses can provide
// arbitrary named props through the same typed characters + shot-ID links.
const props=[
  ['SUV',/SUV/i],['纸币',/纸币|纸钞|钞票|现金/],['纸箱',/纸箱|快递箱/],
  ['摆件',/摆件|雕像|小像|塑像/],['咖啡杯',/咖啡杯|瓷杯/],['餐巾纸',/餐巾纸|纸巾/],
  ['笔记本电脑',/笔记本电脑|笔记本屏幕|笔记本键盘|银色笔记本|电脑屏幕/],['手机',/手机|智能电话/],
  ['闹钟',/闹钟/],['腕表',/腕表|手表|金表/],['病历夹',/病历夹|病历板/],
  ['处方单',/处方单|处方笺|处方纸/],['账单',/账单/],['圆珠笔',/圆珠笔/],
  ['行李箱',/行李箱|拉杆箱/],['钥匙',/钥匙/],['雨伞',/雨伞|折叠伞/],
  ['相机',/照相机|单反相机/],['手提包',/手提包|手袋/],['眼镜',/眼镜|墨镜/],
  ['水杯',/水杯|玻璃杯/],['玩偶',/玩偶|玩具熊/],['吉他',/吉他/],['自行车',/自行车/],
];

function namedAsset(item,kind) {
  const name=text(typeof item==='string'?item:item?.name);
  if(!valid(name)||name.length>48)return;
  return {kind,name,appearance:clean(item?.appearance||item?.description)||name};
}

function bindingInfo(doc) {
  const scenes=new Map(),aliases=new Map();
  for(const part of list(doc?.parts)){
    for(const [,label,description] of text(part.bindings).matchAll(/@场景[\dA-Za-z_-]*(?:（([^）]*)）)?\s*([^@\n]+)/g)){
      const snippet=description.replace(/^(?:锁定|保持|沿用|是)/,'').split(/[。；]/)[0].trim();
      const name=place(snippet);
      if(name&&snippet.length>(scenes.get(name)?.length||0))scenes.set(name,clean(snippet));
      if(name&&label)for(const word of label.match(/[a-z]{3,}/gi)||[])aliases.set(key(word),name);
    }
  }
  return {scenes,aliases};
}

function detailScore({name,appearance}) {
  if(name===appearance)return 0;
  return Math.min(appearance.length,28)-Math.max(0,appearance.length-42)
    +(/色|金属|透明|玻璃|木质|金表|雕像|纸质|皮革|银制|纯白/.test(appearance)?10:0)
    -(/焦点|机位|后移|画面|切入|镜头|前景|微仰/.test(appearance)?15:0);
}

function displayProp(asset) {
  if(asset.kind!=='prop')return asset;
  // Only use a more specific label if it actually appears in the evidence.
  const label=asset.appearance.match(/(?:青绿色|绿色|蓝色|红色|白色|金色|银色|黑色|木制|陶瓷|迷你|一尊|一座)([\p{Script=Han}]{2,5}像摆件)/u)?.[1]
    ||asset.appearance.match(/(?:金色|银色|黑色)(?:手表|闹钟)|(?:银色|白色)笔记本电脑|(?:黑色|蓝色)圆珠笔/)?.[0];
  return label&&props.some(([name,pattern])=>name===asset.name&&pattern.test(label))
    ?{...asset,name:label,aliases:[asset.name]}:asset;
}

export function extractAssets(plan,doc={}) {
  if(!plan)return plan;
  const {bySource,byTake}=directorShots(doc);
  const source=new Map(list(doc?.shots).map(s=>[s.id,s]));
  const {scenes,aliases:sceneAliases}=bindingInfo(doc);
  const characters=[],ids=new Map(),names=new Map(),aliases=new Map();
  const index=(kind,name)=>kind+'/'+key(name);
  const replacements=[...list(plan.characters),...list(doc?.characters)].some(c=>c.kind==='product'&&/替换为|改为/.test(c.name));
  const register=(role,original=false)=>{
    if(!role?.id||!text(role.name))return;
    if(ids.has(role.id))return ids.get(role.id);
    let kind=['product','prop','scene'].includes(role.kind)?role.kind:'person';
    let name=role.name,appearance=text(role.appearance)||name;
    // Early two-kind analyses classified supporting vehicles as products.
    if(kind==='product'&&replacements&&/^(?:黑色|白色|银色|灰色|红色)?(?:豪华)?(?:SUV|轿车|面包车|货车)$/i.test(name))kind='prop';
    const replacement=kind==='product'&&name.match(/(?:替换为|改为)\s*([^）)。，,；;]{1,40})/);
    if(replacement&&valid(replacement[1])){
      name=replacement[1].trim();
      const image=list(doc?.director?.images).find(i=>key(i.description).includes(key(name))&&/包装|产品图|实物|外观/.test(i.description));
      if(image)appearance=clean(image.description);
    }
    const duplicate=names.get(index(kind,name));
    if(duplicate&&(!original||kind!=='person')){
      aliases.set(role.id,duplicate.id);
      return duplicate;
    }
    const asset={...role,kind,name,appearance};
    characters.push(asset);
    ids.set(asset.id,asset);
    names.set(index(kind,name),asset);
    for(const alias of list(role.aliases))if(valid(alias))names.set(index(kind,alias),asset);
    return asset;
  };
  const documented=new Map(list(doc?.characters).map(c=>[c.id,c]));
  for(const role of list(plan.characters)){
    const original=documented.get(role.id);
    register({...original,...role,kind:role.kind||original?.kind,appearance:role.appearance||original?.appearance},true);
  }
  for(const role of list(doc?.characters))register(role);
  const existing=characters.slice();
  const products=existing.filter(c=>c.kind==='product');
  const features=products.length===1?products[0].appearance.match(/铝塑板|爆珠|胶囊|喷雾瓶|口红|香水瓶|面膜|耳机|运动鞋/g)||[]:[];
  const objects=props.map(([name,pattern])=>({name,pattern,
    options:existing.filter(c=>['prop','product'].includes(c.kind)&&pattern.test(c.name))}));
  const candidates=new Map();
  let serial=0;
  function suggest(shot,asset,typed=false) {
    if(!asset)return;
    const token=index(asset.kind,asset.name);
    const match=names.get(token);
    if(match){shot.characters.add(match.id);return;}
    if(!candidates.has(token))candidates.set(token,{asset,typed,shots:new Set()});
    const candidate=candidates.get(token);
    candidate.shots.add(shot);
    if((typed&&!candidate.typed)||(typed===candidate.typed&&detailScore(asset)>detailScore(candidate.asset)))candidate.asset=asset;
    candidate.typed||=typed;
  }
  const shots=list(plan.shots).map(original=>{
    const id=source.has(original.id)?original.id:text(original.id).replace(/_\d+$/,'');
    const take=byTake.get(id);
    // sourceIds in some old deliveries describe pre-merge camera cuts, not
    // the current numbering. Prefer an exact current ID before falling back.
    const base=source.has(id)?id:id.replace(/(\d)[a-z]$/,'$1');
    const sourceId=original.sourceId||take?.sourceId||(source.has(base)?base:list(original.sourceIds).find(k=>source.has(k))||base);
    const s=source.get(sourceId)||original;
    const takes=take&&id!==sourceId?[take]:bySource.get(sourceId)||[];
    const direction=takes.map(t=>t.body).filter(Boolean).join('\n');
    const raw=visual([s.title,s.action,s.composition,s.stateIn,s.stateOut,s.framePrompt,s.videoPrompt].join(' '));
    const body=visual(s.manualPrompt)||direction||raw;
    const linked=[...list(original.characters),...list(s.characters)].map(id=>aliases.get(id)||id).filter(id=>ids.has(id));
    const shot={...original,characters:new Set(linked)};
    const has=kind=>linked.some(id=>ids.get(id).kind===kind);
    for(const kind of ['product','prop'])for(const item of list(s[kind+'s'])){
      const ref=typeof item==='string'?item:item?.id;
      if(ids.has(ref)||aliases.has(ref))shot.characters.add(aliases.get(ref)||ref);
      else suggest(shot,namedAsset(item,kind),true);
    }
    for(const entity of existing){
      if(entity.kind==='scene'||entity.kind==='prop'||(entity.kind==='person'&&has('person')))continue;
      if(entity.name.length>=2&&body.includes(entity.name))shot.characters.add(entity.id);
    }
    if(features.some(term=>body.includes(term)||(term==='爆珠'&&/圆珠(?!笔)|珠体/.test(body))))shot.characters.add(products[0].id);
    if(!has('scene')){
      const recorded=place(s.scene);
      const label=recorded.match(/^([a-z]{3,})\s*(?:店铺|餐厅|店|门店)/i)?.[1];
      const scene=place(direction,true)||sceneAliases.get(key(label))||recorded;
      if(scene){
        const known=existing.find(c=>c.kind==='scene'&&place(c.name)===scene);
        const detail=scenes.get(scene)||(recorded===scene?[s.scene,s.lighting].filter(valid).join('，'):scene);
        suggest(shot,known||{kind:'scene',name:scene,appearance:clean(detail)});
      }
    }
    if(!list(s.props).length){
      const hits=[];
      for(const {name,pattern,options} of objects){
        const at=body.search(pattern);
        if(at<0)continue;
        const known=options.length<2?options[0]:options.find(c=>body.includes(c.name));
        if(options.length&&!known)continue;
        const detail=body.split(/[，。；：\n]/).find(line=>pattern.test(line)&&line.length<=70);
        hits.push({at,item:known||{kind:'prop',name,appearance:clean(detail)||name}});
      }
      for(const {item} of hits.sort((a,b)=>a.at-b.at).slice(0,2))suggest(shot,item);
    }
    return shot;
  });
  // Keep explicit declarations. Rank heuristic suggestions by reuse before
  // retaining incidental one-offs, so a long film doesn't create a card for
  // every background detail.
  const ranked=[...candidates.values()].sort((a,b)=>Number(b.typed)-Number(a.typed)||b.shots.size-a.shots.size);
  for(const candidate of ranked){
    if(characters.length>=120)break;
    const {asset}=candidate;
    let id;
    do{id=asset.kind+'_'+(++serial);}while(ids.has(id)||aliases.has(id));
    const role=register({...(candidate.typed?asset:displayProp(asset)),id});
    for(const shot of candidate.shots)shot.characters.add(role.id);
  }
  return {...plan,characters,shots:shots.map(s=>({...s,characters:[...s.characters]}))};
}
