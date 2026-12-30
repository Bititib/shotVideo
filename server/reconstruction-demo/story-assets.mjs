import { createHash } from 'node:crypto';
import { place } from './extract-assets.mjs';
import { banList, scan } from '../../shared/storyTerms.mjs';

const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const key = value => clean(value).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 16);
const absent = /^(?:无|暂无|不详|未知|未识别|待核|未出现|无人物|无人|画外音|旁白|黑屏|黑场|转场|none|null|unknown|n\/a|[-—?]+)$/i;
const typeOf = role => role.assetType || role.kind || 'person';
const isVehicle = name => /(?:SUV|轿车|跑车|卡车|越野车|出租车|汽车|货车|摩托车|自行车|面包车|公交车|救护车|直升机|游艇)$/i.test(name);
const isLocked = task => task?.confirmed && !task.outdated && task.status === 'completed';
const list = value => Array.isArray(value) ? value : [];

function personInfo(name) {
  const match = name.match(/^(.+?)\s*(?:[（(【\[]([^）)】\]]+)[）)】\]]|[_\s-]+(before|after|前期|后期|中期|变化前|变化后))$/i);
  const stage = clean(match?.[2] || match?.[3]);
  if (!stage || !/before|after|前期|中期|后期|初期|早期|晚期|年轻|老年|少年|青年|中年|童年|阶段|造型|形象|时期|\S+[前后]$/i.test(stage)) {
    return { base: name, stage: '' };
  }
  return { base: clean(match[1]), stage };
}

function sceneName(value) {
  const scene = clean(value).split(/[，,。；;｜|\n]/)[0];
  if (!scene || absent.test(scene) || /^(?:黑场|黑屏|纯黑|白场|未知|空白画面|时间卡|black screen)/i.test(scene)) return '';
  // Canonicalize old, verbose camera descriptions, keeping distinct named locations.
  if (/^(?:室内|室外|户外|明亮室内|室内背景虚化|背景虚化|内景|外景|车窗外|木桌上方|特写)$/.test(scene)) return '';
  const location = place(scene);
  if (location && scene.endsWith(location) && !/^(?:城市|户外|室内|室外|昏暗|明亮)/.test(scene)) return scene.slice(0,40);
  return location || (/特写|近景|虚化|[俯仰]拍|镜头|转场/.test(scene) ? '' : scene.slice(0, 40));
}

function appearanceFor(type, name, backstory, stage) {
  switch (type) {
    case 'scene': return name + '。无人空镜，保持空间布局、材质与自然光方向，排除人物与商品。';
    case 'vehicle': return name + '。固定车身造型、颜色、材质与车窗比例，车内无人。';
    case 'product': return name + '。单品展示，保持包装、标识、材质、配色和比例，不添加文字。';
    case 'person': {
      const { base } = personInfo(name);
      const notes = (backstory || '').split(/[。；;\n]/).map(clean).filter(line =>
        key(line).includes(key(base)) && (!stage || key(line).includes(key(stage))));
      return name + '。' + (notes.length ? notes.join('。').slice(0,600) + '。' : '') + '保持面部轮廓、五官比例与辨识特征一致。';
    }
    default: return name + '。保持外形、材质与相对尺寸一致。';
  }
}

// Stage links follow the order in the confirmed script. A visual rename must
// not break the chain, but an object converted from a person cannot be a face.
export function linkStoryFaces(roles) {
  const previous = new Map();
  for (const role of roles) {
    delete role.faceFrom;
    if (role.kind !== 'person') {
      delete role.identityId;
      delete role.stage;
      continue;
    }
    const info = personInfo(role.storyOriginalName || role.name);
    role.identityId ||= 'identity_' + hash(key(info.base));
    if (info.stage) role.stage ||= info.stage;
    const earlier = previous.get(role.identityId);
    if (earlier && (earlier.stage || role.stage)) {
      earlier.stage ||= '前期';
      role.faceFrom = earlier.id;
    }
    previous.set(role.identityId, role);
  }
}

export function storyAppearance(type, name, settings, stage) {
  const template = appearanceFor(type, name, settings?.backstory || settings?.brief, stage);
  return scan(banList(settings?.banned), template).length ? name : template;
}

// Only the confirmed screenplay determines who/what is visible. Descriptions,
// uploads and manual shot edits survive a later confirmation for the same item.
export function buildStoryAssets(plan, assets) {
  const story = plan?.screenplay;
  if (!story?.confirmed) throw Object.assign(new Error('请先确认剧本定稿'), { status: 409 });
  const previous = new Map();
  for (const role of plan.characters || []) {
    const type = typeOf(role);
    const binding = role.storyKey || type + '/' + key(role.name);
    if (role.storyKey || !previous.has(binding)) previous.set(binding, role);
    if (!role.storyKey && (type === 'prop' || type === 'product') && isVehicle(role.name)) {
      previous.set('vehicle/' + key(role.name), role);
    }
  }
  const entries = new Map(), byShot = new Map(), groups = new Map();
  const currentStage = new Map();
  for (const shot of story.shots) {
    const refs = new Set();
    byShot.set(shot.id, refs);
    function add(type, value) {
      let name = clean(value);
      if (!name || absent.test(name)) return;
      let info;
      if (type === 'person') {
        info = personInfo(name);
        const identity = key(info.base);
        if (info.stage) currentStage.set(identity, name);
        else if (currentStage.has(identity)) {
          name = currentStage.get(identity);
          info = personInfo(name);
        }
      }
      const entryKey = type + '/' + key(name);
      if (!entries.has(entryKey)) {
        const entry = { key: entryKey, type, name, info, count: 0 };
        entries.set(entryKey, entry);
        if (info) {
          const identity = key(info.base);
          if (!groups.has(identity)) groups.set(identity, []);
          groups.get(identity).push(entry);
        }
      }
      if (!refs.has(entryKey)) entries.get(entryKey).count++;
      refs.add(entryKey);
    }
    for (const person of list(shot.people)) add('person', person);
    add('scene', sceneName(shot.scene));
    for (const vehicle of list(shot.vehicles)) add('vehicle', vehicle);
    for (const product of list(shot.products)) add('product', product);
    for (const prop of list(shot.props)) {
      if (refs.has('product/' + key(prop)) || refs.has('vehicle/' + key(prop))) continue;
      add(isVehicle(prop) ? 'vehicle' : 'prop', prop);
    }
  }

  const roles = [], used = new Set();
  const excluded = banList(story.settings?.banned);
  const leadingCount = Math.max(0, ...[...groups.values()].map(group => group.reduce((sum, item) => sum + item.count, 0)));
  const recurringScene = [...entries.values()].some(entry => entry.type === 'scene' && entry.count > 1);
  for (const entry of entries.values()) {
    const { type, info, name, count } = entry;
    const stages = info && groups.get(key(info.base));
    const index = stages?.indexOf(entry) ?? -1;
    let original = previous.get(entry.key);
    // A named Before can reuse the former single portrait. An After must
    // receive its own slot so replacing one image never replaces both.
    if (!original && info?.stage && index === 0 && !/after|后期|后$/i.test(info.stage)) {
      original = previous.get('person/' + key(info.base));
    }
    if (used.has(original?.id)) original = undefined;
    // The script key identifies the source subject. Its visual replacement
    // belongs to production and survives the next screenplay confirmation.
    const visualType = original?.storyKey ? typeOf(original) : type;
    const kind = visualType === 'vehicle' ? 'prop' : visualType;
    const displayName = original?.storyKey && !scan(excluded, original.name).length ? original.name : name.slice(0, 40);
    const id = original?.id || (type === 'person' ? 'role' : type) + '_' + hash(entry.key);
    used.add(id);
    entry.id = id;
    // V1 descriptions can be whole actions ("sitting by the curb", "riding
    // in the SUV") or contain people in a location. Never turn these into
    // permanent visual constraints. Keep edits made in the new asset studio.
    const stage = info && (info.stage || (stages.length > 1 ? '前期' : ''));
    const priorText = original?.appearance?.trim();
    // A follow-up instruction for one scene is not a global restyling of
    // every portrait. Keep established artwork and names across confirmations.
    const keepDescription = (original?.storyKey || original?.storyManual) && priorText && !scan(excluded, priorText).length &&
      (!story.settings?.backstory || !original.storyDefault || priorText !== original.storyDefault);
    const optional = type === 'prop' || (type === 'scene' && count === 1 && recurringScene) ||
      (type === 'person' && stages.length === 1 && !/主角|男主|女主/.test(name) &&
        ((count <= 2 && count < leadingCount) || /路人|观众|群众|背景人物/.test(name)));
    const textOnly = original?.textOnly ?? (optional && !isLocked(assets?.role?.[id]));
    const storyDefault = storyAppearance(visualType, displayName, story.settings, stage);
    const role = {
      id, kind, assetType: visualType, storyKey: entry.key, name:displayName,
      ...(original?.storyOriginalName ? {storyOriginalName:original.storyOriginalName} : {}),
      storyDefault, appearance: keepDescription ? priorText : storyDefault,
      assetRevision: original?.assetRevision || 0, textOnly: kind === 'product' ? false : textOnly,
    };
    if (info && kind === 'person') {
      role.identityId = 'identity_' + hash(key(info.base));
      if (stage) role.stage = stage;
    }
    roles.push(role);
  }
  for (const role of plan.characters || []) {
    if (role.storyManual && !used.has(role.id)) roles.push({ ...role });
  }
  // Keep the numbering of shared references stable when the first appearance
  // of a character or location moves to a later scene. Respect faceFrom order.
  linkStoryFaces(roles);
  const order=new Map((plan.characters || []).flatMap((r,i)=>r.storyKey || r.storyManual ? [[r.id,i]] : []));
  if (order.size) {
    roles.sort((a,b)=>(order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    const byId=new Map(roles.map(role=>[role.id,role]));
    const sorted=new Set();
    function visit(role) {
      if (sorted.has(role)) return;
      if (role.faceFrom && byId.has(role.faceFrom)) visit(byId.get(role.faceFrom));
      sorted.add(role);
    }
    roles.forEach(visit);
    roles.splice(0,roles.length,...sorted);
  }
  const shots = plan.shots.map(shot => {
    const ids = shot.productionSourceIds || [shot.id.replace(/_\d+$/, '')];
    const storyBindings = [...new Set(ids.flatMap(id => [...(byShot.get(id) || [])].map(k => entries.get(k).id)))];
    const characters = new Set(storyBindings);
    if (shot.storyBindings) {
      for (const role of roles) {
        if (shot.storyBindings.includes(role.id) && !shot.characters.includes(role.id)) characters.delete(role.id);
        if (!shot.storyBindings.includes(role.id) && shot.characters.includes(role.id)) characters.add(role.id);
      }
    }
    return { ...shot, storyBindings, characters: [...characters] };
  });
  return { ...plan, characters: roles, shots, assetSchema: 1 };
}

export function storyAssetProblem(state) {
  const { plan, assets } = state;
  if (!plan?.screenplay) return '';
  if (!plan.screenplay.confirmed) return '请先确认剧本定稿';
  const bound = new Set(plan.shots.flatMap(s => s.characters));
  const terms = banList(plan.screenplay.settings?.banned);
  for (const role of plan.characters) {
    if (!bound.has(role.id)) continue;
    const [hit] = scan(terms, role.name + '｜' + role.appearance);
    if (hit) return '请先在资产制作中替换「' + role.name + '」中的禁词「' + hit + '」';
    const image = assets.role[role.id];
    if (role.kind === 'product' && !isLocked(image)) return '请为「' + role.name + '」上传实拍图或生成并锁定商品图';
    if (role.textOnly) continue;
    if (!isLocked(image)) return '请先为「' + role.name + '」锁定图片或选择仅用文字';
  }
  return '';
}

export function setAssetMode(store, id, body) {
  return store.sql.transaction(() => {
    const state = store.project(id);
    const { plan } = state;
    if (!plan?.screenplay?.confirmed) throw store.error('请先确认剧本定稿');
    if (typeof body?.roleId !== 'string') throw store.error('资产不存在', 404);
    const role = store.editableRole(state, body.roleId);
    if (typeof body.textOnly !== 'boolean') throw store.error('请选择是否仅使用文字设定', 422);
    if (body.textOnly && role.kind === 'product') throw store.error('商品需要上传实拍图或生成商品图', 422);
    if (role.textOnly === body.textOnly) return state;
    if (store.directorBusy(id)) throw store.error('导演稿正在生成，请完成后再修改');
    role.textOnly = body.textOnly;
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), id);
    return store.project(id);
  }).immediate();
}
