// Capture the replacement constraints once, before renaming any production
// asset. Keep the source observations, uploaded pictures and output separate.
const unique = values => [...new Set(values)];
const normalized = value => String(value || '').normalize('NFKC').toLowerCase();
const hosts = text => unique(Array.from(normalized(text).matchAll(
  /\b(?:https?:\/\/)?(?:www\.)?((?:[a-z\d][a-z\d-]{0,62}\.){1,12}[a-z]{2,15})\b/gu
), match => match[1]).filter(host => !/\.(?:png|jpg|jpeg|webp|mp4|mov|pdf|txt)$/u.test(host)));
const clauses = text => normalized(text).split(/[，,。；;！!\n]|(?:\.\s+)/gu);
const negative = /(?:禁止|不得|避免|不(?:要|再|可|能|得|出现|展示|显示|保留)|未出现|严禁|切勿|删除|移除|去掉|消除|去除|替换掉|不用|严防|杜绝|无需|拒绝|\b(?:never|without|no|avoid|cannot|does not|do not)\b)/iu;
const promises = /(?:彻底治好|根治|包治|治愈(?!系|感|风|色调|画面)|药到病除|永不复发|百分百有效|100\s*%\s*有效|保证(?:治好|有效)|\b(?:cures?|heals?)\s+(?:your|all|any|chronic|diabetes|asthma|cancer|hypertension)\b|\bguaranteed\s+(?:cure|results?)\b)/iu;
const screenshot = /(?:网址|网站|链接|商品页|域名|手写|纸面|浏览器|扫码|下单|购物|购买|官网|屏幕|网页|地址栏|website|order|shop|visit|buy|https?:\/\/|www\.)/iu;

function explicitRemovals(brief) {
  // A short literal instruction is safe to check locally. Leave complex or
  // ambiguous instructions to the director and its independent review.
  const phrases = [];
  for (const sentence of clauses(brief)) {
    const text = sentence.trim().replace(/^(?:改编要求|替换要求):\s*/u,'').replace(/[“”「」‘’]/gu, '');
    const change = text.match(/^(?:将|把)?(.{2,24}?)(?:换成|改成|改为|替换为|换为)/u);
    const ban = text.match(/^(?:禁止|不要|不得|删除|去掉|移除|避免)(?:再)?(?:出现|展示|显示|保留)?(.{2,24})$/u);
    const phrase = (change || ban)?.[1].trim();
    if (!phrase || /原片|原来|素材|镜头|时长|人物|商品|产品|道具|运动|构图|字幕|文字/u.test(phrase)) continue;
    for (const item of phrase.split('、').map(s=>s.trim())) {
      if(item.length<2)continue;
      if (/袖带|测血压|量血压|血压计|吸烟|抽烟|雪茄|捂(?:住)?[左右]?胸|按(?:住)?[左右]?胸|咀嚼|吞服|吞咽|吞下|嚼碎|含服|黑蒜|蒜瓣|胶囊|药片|药丸/u.test(item) ||
          /[“「‘]/u.test(sentence)) phrases.push(item);
    }
  }
  return unique(phrases);
}

export function adaptationRules(doc, input, plan) {
  const selected = (input.replacements || []).filter(row => row.kind === 'product');
  // A later full pass can change only the actor. Preserve the already
  // replaced product and its aliases so the source brand cannot reappear.
  const retained = (plan?.characters || []).filter(role => role.kind==='product' && role.replacement &&
    !selected.some(row=>row.sourceRoleId===role.id))
    .map(role=>({sourceRoleId:role.id,to:role.name}));
  const products = [...selected,...retained];
  const targets = [input.brief, input.bindings, ...products.map(row => row.to)].filter(Boolean).join('\n');
  const otherNames = new Set((plan?.characters || []).filter(role => role.kind === 'product' &&
    !products.some(row => row.sourceRoleId === role.id)).map(role => normalized(role.name)));
  const retired = unique(products.flatMap(row => [row.from,
    ...(plan?.characters?.find(c => c.id === row.sourceRoleId)?.aliases || [])])
    .filter(name => typeof name === 'string' && name.length >= 2 && name.length <= 64 &&
      !otherNames.has(normalized(name)) && !products.some(row => normalized(row.to).includes(normalized(name))) &&
      !/^(?:商品|产品|包装|盒子|瓶子|品牌|产品包装|目标商品|纸盒|包装盒|商品包装|人物|主角|物品|product)\s*\d*$/iu.test(name)));
  const source = [...doc.shots.flatMap(s => [s.title,s.action,s.caption,s.stateIn,s.stateOut]),
    ...doc.lines.map(l => l.original || l.text), ...(doc.screenText || []).map(row => row.text)].join('\n');
  const hostsSpecified = hosts(clauses(targets).filter(s => !negative.test(s)).join('\n'));
  const allowed = retained.length && !selected.length && !hostsSpecified.length
    ? doc.adaptation?.allowed || [] : hostsSpecified;
  const productChange = products.length > 0;
  const sourceHosts = productChange || allowed.length ? hosts(source).filter(h => !allowed.includes(h)) : [];
  const removed=explicitRemovals(input.brief);
  if (retained.length && !selected.length && !removed.length) removed.push(...(doc.adaptation?.removed||[]));
  return { revision:1, productChange, retired, sourceHosts, allowed, removed,
    originalClaims:unique(clauses(source).filter(s => promises.test(s)).map(s=>s.trim())) };
}

export const adaptationGuide = [
  '先保留原片开场钩子、人物关系、伏笔与回收、反转顺序和节奏。只改用户指定的人物、商品、痛点、使用动作、卖点及其直接后果。区分广告商品和剧情道具。',
  '改编时同步检查对白、旁白、包装、纸条、屏幕和收尾。替换商品时，旧品名称、域名及用法不得套到新品。新品只用用户明确提供的品牌和网址，缺失时用不含网址的动作描述。不得新增疗效承诺、诊断结论、用户证言或竞品指控。',
  'adaptation 是核对表。retired 是停用商品名，sourceHosts 是旧域名，removed 是明确要删的内容，allowed 是可用目标域名。禁止将核对表、替换指令或旧商品以否定句写进导演稿。'
].join('\n');

export function promptRules(rules) {
  if (!rules) return undefined;
  const {retired,sourceHosts,removed,allowed}=rules;
  return {retired,sourceHosts,removed,allowed};
}

function appears(text, raw) {
  const label = normalized(raw);
  const contact = label.match(/^(?:用?[左右]?手)?(?:捂|按)(?:住)?([左右]?)胸(?:口)?$/u);
  if (contact) {
    const hits = text.matchAll(/(?:捂|按|压)(?:住|在|着)?([左右]?)胸/gu);
    return Array.from(hits).some(hit=>!contact[1] || contact[1]===hit[1]);
  }
  if (!text.includes(label)) return false;
  if (!/^[a-z\d _-]+$/iu.test(label)) return true;
  return new RegExp('(?:^|[^a-z0-9])'+label+'(?:$|[^a-z0-9])','u').test(text);
}

// Check rendered text too. A user edit, a model correction or the asset
// legend can introduce a conflict after a shot has passed its first review.
export function adaptationProblem(rules, value) {
  if (!rules || !value) return '';
  for (const clause of clauses(value)) {
    if (!clause.trim() || negative.test(clause)) continue;
    const stale = rules.retired.find(name => appears(clause, name));
    if (stale) return '仍含原商品「'+stale+'」，请核对画面、对白和资产说明';
    const removed = rules.removed.find(phrase => appears(clause, phrase));
    if (removed) return '仍含要求移除的「'+removed+'」，请修改对应动作或道具';
    for (const host of hosts(clause)) {
      if (rules.sourceHosts.includes(host)) return '仍含原网址 '+host+'，请确认纸面与屏幕字样';
      if ((rules.productChange || rules.allowed.length) && screenshot.test(clause) && !rules.allowed.includes(host))
        return '域名 '+host+' 与改编要求不符，请核对网站信息';
    }
    if (promises.test(clause) && (rules.productChange || !rules.originalClaims.some(s => clause.includes(s))))
      return '出现未经核对的疗效承诺，请核对对白和商品说明';
  }
  return '';
}
