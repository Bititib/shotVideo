import type { CanvasDocument, CanvasNode } from '../canvas/model';
import { MEDIA_REFERENCE_NAMES as names, MEDIA_REFERENCE_LABELS as labels, mediaExtension, mediaFilenameSuffix, mediaLiteralRanges, parseMediaReferences, type MediaReferenceKind as Kind } from '../../../shared/mediaReferences';

export type SmartAsset = {
  id: string;
  kind: Kind;
  title: string;
  src: string;
  label?: string;
  node?: CanvasNode;
  canvasId?: string;
  projectId?: string;
  projectTitle?: string;
};
export type SmartLimits = Partial<Record<Kind | 'total', number>>;
export const LOCAL_ASSET_PROJECT = 'local-asset-library';

// After board sync, an unedited copy of an immutable local file points at
// private media. Only this exact recorded origin may bypass URL equality.
export function isImportedSource(copy: CanvasNode, asset: SmartAsset) {
  if (!copy.origin || copy.kind !== asset.kind || copy.origin.projectId !== asset.projectId ||
      copy.origin.nodeId !== asset.node?.id) return false;
  return copy.src === asset.src || (asset.projectId === LOCAL_ASSET_PROJECT &&
    !copy.job && !copy.generator && !copy.versions?.length &&
    asset.src.startsWith('data:' + asset.kind + '/') && /^\/api\/media\/[a-f0-9-]{36}$/i.test(copy.src || ''));
}
export type SmartReferenceResult = {
  prompt: string;
  additions: SmartAsset[];
  matched: SmartAsset[];
  /** Transform a draft offset through the actual labels assigned by render. */
  mapOffset?: (offset: number) => number;
  render: (label: (asset: SmartAsset) => string, onOffset?: (map: (offset: number) => number, replaced: ReadonlySet<number>) => void,
    bindOriginal?: (asset: SmartAsset, label: string, start: number, text: string) => void) => string;
  isCurrent: () => boolean;
};
export type MatchGroup = {
  title: string;
  kind: Kind;
  candidates: SmartAsset[];
  at: number;
  replaceRanges?: Array<{ start: number; end: number }>;
};
export type SmartPlan = { prompt: string; current: SmartAsset[]; groups: MatchGroup[]; reserved: Set<string>; already: number; unsupported: Set<Kind>; missing: string[]; ambiguous: string[] };
const kinds = ['image','video','audio'] as const;
const trailingCopySuffix = /(?:\s*·\s*(?:引用|编辑|副本))+$/i;
const categoryPrefix = /^(?:角色|人物|场景|背景|特效|道具|商品|服装|音频|配音|音效|视频|镜头)\s*[:：\-_·]\s*(.+)$/;
const clean = (title: string) =>
  title.trim()
    .replace(trailingCopySuffix, '')
    .trim()
    .replace(mediaExtension, '')
    .trim()
    .replace(trailingCopySuffix, '')
    .trim()
    .replace(/^[@＠]/,'');
const extensionKind = (suffix: string): Kind => /\.(mp4|mov|m4v|mkv|webm|avi)$/i.test(suffix) ? 'video'
  : /\.(wav|mp3|m4a|aac|ogg|flac|opus)$/i.test(suffix) ? 'audio' : 'image';
const fold = (text: string) => text.replace(/[A-Z]/g, ch => ch.toLowerCase());
const isAt = (char: string) => char === '@' || char === '＠';
const startsMention = (text: string, index: number) => isAt(text[index]) && !isAt(text[index - 1]);

export function projectAssets(projects: CanvasDocument[], active?: CanvasDocument, exclude?: string): SmartAsset[] {
  const assets: SmartAsset[] = [];
  for (const p of active ? [active, ...projects.filter(other => other.id !== active.id)] : projects) {
    for (const node of p.nodes) {
      if (!node.src || node.kind === 'text' || node.job?.status === 'running' || (p.id === active?.id && node.id === exclude)) continue;
      assets.push({ id: p.id === active?.id ? node.id : JSON.stringify([p.id,node.id]),
        title: node.title, src: node.src, kind: node.kind, projectTitle: p.title, projectId: p.id, node,
        ...(active ? { canvasId: active.id } : {}) });
    }
  }
  return assets;
}

function orderedLabels(current: SmartAsset[]) {
  const counts = {image:0, video:0, audio:0};
  const map = new Map<SmartAsset,string>();
  for (const asset of current) {
    const index = ++counts[asset.kind];
    map.set(asset,asset.label || names[asset.kind] + index);
  }
  return map;
}

type Branch = { next: Map<string,Branch>; assets?: Map<Kind,SmartAsset[]> };
function branch(): Branch { return {next:new Map()}; }
function lookupExactTitle(root: Branch, folded: string): Map<Kind, SmartAsset[]> | undefined {
  let cursor: Branch | undefined = root;
  for (let i = 0; i < folded.length; i++) {
    cursor = cursor.next.get(folded[i]);
    if (!cursor) return undefined;
  }
  return cursor.assets;
}

// Canvas entries share an index by filename stem. Rank within the requested
// kind, never by link order. An explicit extension must match the full file.
function canvasTitleMatches(assets: SmartAsset[], title: string, suffix: string) {
  const name = fold(title + suffix);
  const exact = assets.filter(asset => fold(asset.title.trim()) === name);
  if (exact.length || suffix) return exact;
  return assets.filter(asset => fold(asset.title.trim().replace(mediaExtension, '')) === name);
}

// Index titles, never media bytes. Shared prefixes are traversed only as far
// as the prompt matches. No regular expression is built from user filenames.
export function matchAssets(prompt: string, current: SmartAsset[], library: SmartAsset[], limits: SmartLimits,
  { mentionsOnly = false, unboundReferences, canvasId, manualStart, namedReferences }: {
    mentionsOnly?: boolean; unboundReferences?: number[]; canvasId?: string; manualStart?: number;
    namedReferences?: readonly {start: number; text: string}[];
  } = {}): SmartPlan {
  if (!/[@＠]/.test(prompt)) return {prompt,current,groups:[],reserved:new Set(),already:0,unsupported:new Set(),missing:[],ambiguous:[]};
  const root = branch();
  const ambiguous = new Set<string>();
  const filenames = new Map<string,Map<Kind,SmartAsset[]>>();
  // Local nodes can later be edited independently even when their bytes match.
  // A remote asset can reuse a local copy only through its recorded origin.
  const nodeSlots = new Map<string, SmartAsset>();
  const importedSlots = new Map<string, SmartAsset[]>();
  const nodeKey = (project: string, id: string) => JSON.stringify([project, id]);
  const sources = {image:new Map<string,SmartAsset[]>(),video:new Map<string,SmartAsset[]>(),audio:new Map<string,SmartAsset[]>()};
  for (let index=0;index<current.length+library.length;index++) {
    const attached = index<current.length;
    const item = attached ? current[index] : library[index-current.length];
    if (!item.src) continue;
    if (canvasId && (item.projectId !== canvasId || item.canvasId !== canvasId)) continue;
    const filename = fold(canvasId ? item.title.trim() : item.title.trim().replace(/^[@＠]/,''));
    const title = canvasId ? filename.replace(mediaExtension, '') : clean(filename);
    let original = item;
    if (item.canvasId && item.projectId && item.node) {
      const key = nodeKey(item.projectId, item.node.id);
      const local = item.projectId === item.canvasId;
      const exact = nodeSlots.get(key);
      if (exact) original = exact;
      else if (local && item.node.origin) {
        const origin = nodeKey(item.node.origin.projectId, item.node.origin.nodeId);
        const copies = importedSlots.get(origin) ?? [];
        copies.push(item);
        importedSlots.set(origin, copies);
      } else if (!local) {
        original = importedSlots.get(key)?.find(copy => copy.node && isImportedSource(copy.node, item)) ?? item;
      }
      nodeSlots.set(key, original);
    } else {
      // Standalone editors reuse library URLs but preserve distinct submitted slots.
      const slots = sources[item.kind].get(item.src);
      if (!slots) sources[item.kind].set(item.src,[item]);
      else if (attached) slots.push(item);
      else original = slots.find(slot=>slot.id===item.id) || slots.find(slot=>fold(clean(slot.title))===title) || slots[0];
    }
    // A short @name may fit even when the full "角色：name" title does not.
    if (!title || (!mentionsOnly && title.length > prompt.length)) continue;
    const indexTitle = (candidateTitle: string) => {
      if (!candidateTitle || candidateTitle.length > prompt.length) return;
      let cursor = root;
      for (let i=0;i<candidateTitle.length;i++) {
        let child = cursor.next.get(candidateTitle[i]);
        if (!child) { child = branch(); cursor.next.set(candidateTitle[i], child); }
        cursor = child;
      }
      const media = cursor.assets ??= new Map();
      const list = media.get(item.kind) ?? [];
      if (!list.includes(original)) list.push(original);
      media.set(item.kind,list);
    };
    indexTitle(title);
    const shortMatch = canvasId ? null : categoryPrefix.exec(title);
    const shortAlias = shortMatch?.[1]?.trim().replace(/^[@＠]/, '');
    if (shortAlias && shortAlias !== title && !/^\d+$/.test(shortAlias)) {
      indexTitle(shortAlias);
    }
    if (filename!==title) {
      const byKind = filenames.get(filename) ?? new Map<Kind,SmartAsset[]>();
      const matches = byKind.get(item.kind) ?? [];
      if (!matches.includes(original)) matches.push(original);
      byKind.set(item.kind,matches);
      filenames.set(filename,byKind);
    }
  }

  const linked = orderedLabels(current);
  const linkedLabels = new Set(linked.values());
  const used = new Set<SmartAsset>();
  const groups: MatchGroup[] = [];
  const unsupported = new Set<Kind>();
  const missing = new Map<string, string>();
  function rememberMissing(start: number) {
    if (!mentionsOnly) return;
    // Report the explicit token as written. Don't look into other projects
    // to infer its spelling or the boundaries of a Chinese name.
    const text = prompt.slice(start, start + 60);
    const name = /^(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*|[^@＠\s，。、：；！？,;:!?()（）[\]【】"“”'‘’<>《》|]+)/u.exec(text)?.[0]?.replace(/[.。]+$/, '');
    if (name && !missing.has(fold(name))) missing.set(fold(name), name);
  }
  const directMentionGroups = new Map<string, MatchGroup>();
  let already = 0;

  const reserved = new Set<string>();
  const pending = new Set(unboundReferences);
  const protectedText = new Uint8Array(prompt.length);
  for (const ref of namedReferences ?? []) protectedText.fill(1,ref.start,ref.start + ref.text.length);
  for (const ref of parseMediaReferences(prompt, canvasId ? 'canvas' : 'editor')) {
    if (protectedText[ref.start]) continue;
    // A filename such as @视频2.mp4 is a single name, not a number followed
    // by a literal extension. The canvas resolves its pending names below.
    if (!canvasId && mediaFilenameSuffix(prompt, ref.start + ref.text.length)) continue;
    const canonical = names[ref.kind] + ref.index;
    protectedText.fill(1,ref.start,ref.start+ref.text.length);
    if (ref.start === manualStart) continue;
    if (pending.has(ref.start)) {
      if (!canvasId || !ref.numbered || !startsMention(prompt, ref.start)) continue;
      const suffix = mediaFilenameSuffix(prompt, ref.start + ref.text.length);
      const base = ref.text.slice(1);
      const title = base + suffix;
      const key = ref.kind + ':' + title;
      const candidates = canvasTitleMatches(lookupExactTitle(root, fold(base))?.get(ref.kind) ?? [], base, suffix);
      if (!candidates.length) { missing.set(key, title); continue; }
      if (candidates.length !== 1) { ambiguous.add(title); continue; }
      if (!(Number(limits[ref.kind]) > 0)) { unsupported.add(ref.kind); continue; }
      const end = ref.start + ref.text.length + suffix.length;
      const range = { start: ref.start, end };
      const group = directMentionGroups.get(key);
      if (group) group.replaceRanges!.push(range);
      else {
        const match = { title, kind: ref.kind, candidates, at: end, replaceRanges: [range] };
        directMentionGroups.set(key, match);
        groups.push(match);
      }
      continue;
    }
    // On a canvas all other ordinals are stored bindings, including stale ones.
    if (canvasId) { reserved.add(canonical); continue; }
    if (!linkedLabels.has(canonical) && startsMention(prompt, ref.start)) {
      const rawTitle = ref.text.slice(1);
      const foldedTitle = fold(rawTitle);
      const exactMedia = lookupExactTitle(root, foldedTitle);
      const candidates = exactMedia?.get(ref.kind);
      if (candidates && candidates.length > 0) {
        const key = ref.kind + ':' + foldedTitle;
        const existingGroup = directMentionGroups.get(key);
        if (existingGroup) {
          existingGroup.replaceRanges!.push({ start: ref.start, end: ref.start + ref.text.length });
          continue;
        }
        if (!(Number(limits[ref.kind]) > 0)) {
          unsupported.add(ref.kind);
          reserved.add(canonical);
          continue;
        }
        if (candidates.length === 1) used.add(candidates[0]);
        const group: MatchGroup = {
          title: rawTitle,
          kind: ref.kind,
          candidates,
          at: ref.start + ref.text.length,
          replaceRanges: [{ start: ref.start, end: ref.start + ref.text.length }],
        };
        directMentionGroups.set(key, group);
        groups.push(group);
        continue;
      }
    }
    reserved.add(canonical);
  }
  for (const literal of mediaLiteralRanges(prompt)) protectedText.fill(1,literal.start,literal.end);
  const lower = fold(prompt);
  for (let i=0;i<lower.length;) {
    // Check each occurrence before matching or deduplicating. A plain name
    // must not consume a later explicit mention of the same asset.
    if (i - 1 === manualStart || !startsMention(prompt, i - 1) || protectedText[i - 1]) { i++; continue; }
    if (protectedText[i] || (i>0 && /\w/.test(lower[i-1]) && /\w/.test(lower[i]))) { i++; continue; }
    let cursor: Branch | undefined = root;
    let end = i;
    let media: Branch['assets'];
    for (let j=i;j<lower.length && !protectedText[j];j++) {
      cursor = cursor.next.get(lower[j]);
      if (!cursor) break;
      if (cursor.assets && !((canvasId || /\w/.test(lower[j])) && /\w/.test(lower[j+1] || ''))) {
        media = cursor.assets; end = j+1;
      }
    }
    if (!media) { rememberMissing(i); i++; continue; }
    const nameStart = i;
    const title = prompt.slice(i,end);
    const suffix = mediaFilenameSuffix(prompt,end);
    end += suffix.length;
    const after = prompt.slice(end,end+96).replace(/^(?:\s*[@＠](?:Image|Video|Audio|图片|视频|音频|图)\d+)+/i,'').slice(0,16);
    const before = prompt.slice(Math.max(0,i-8),i);
    const audioCue = /^(?:\s*的)?\s*(?:声音|音色|配音|声线|音频|台词|对白|说话|开口|说[道：:“「]|[：:]\s*[“「"]|(?:用|使用|以|采用|参考)(?:自己|本人|原来)?的?(?:音色|声音|声线))/.test(after)
      || /(?:配音|声音|音色|声线|音频)\s*(?:参考|来自|使用|为|[:：])?\s*[@＠]?$/.test(before);
    const videoCue = /^(?:\s*的)?\s*(动作|运镜|视频|镜头|表演)/.test(after) || /(?:视频|动作|运镜)\s*(?:参考|来自|使用|为|[:：])?\s*[@＠]?$/.test(before);
    const wanted: Kind[] = [];
    const add = (kind:Kind) => { if (media?.has(kind) && !wanted.includes(kind)) wanted.push(kind); };
    const exact = suffix ? filenames.get(fold(title+suffix)) : undefined;
    if (suffix) {
      if (exact) {
        media = exact;
        for (const kind of exact.keys()) add(kind);
      } else add(extensionKind(suffix));
    } else {
      if (audioCue) add('audio');
      if (videoCue) add('video');
      // A named speaker may need both a portrait and voice.
      if (!wanted.length || (audioCue && !/^\s*的/.test(after))) add('image');
      if (!wanted.length) add('video');
      if (!wanted.length) add('audio');
    }
    let available = false;
    for (const kind of wanted) {
      const all = media.get(kind)!;
      const candidates = canvasId ? canvasTitleMatches(all, title, suffix)
        : suffix && !exact ? all.filter(a=>!mediaExtension.test(a.title.trim())) : all;
      if (!candidates.length) continue;
      available = true;
      const key = kind + ':' + fold(title + (exact ? suffix : ''));
      if (canvasId && candidates.length !== 1) { ambiguous.add(title + suffix); continue; }
      const assetKey = canvasId ? 'node:' + candidates[0].id : key;
      const existing = directMentionGroups.get(assetKey);
      // Resolve the primary cue at each explicit occurrence. A speaker's
      // extra portrait is only needed if it hasn't already been referenced.
      if (kind !== wanted[0] && (existing || candidates.some(asset => reserved.has(linked.get(asset) || '') || used.has(asset)))) {
        already++;
        continue;
      }
      if (!(Number(limits[kind]) > 0)) { unsupported.add(kind); continue; }
      if (candidates.length === 1) used.add(candidates[0]);
      const range = {start:i - 1, end};
      if (existing) existing.replaceRanges!.push(range);
      else {
        const group = { title, kind, candidates, at:end, replaceRanges:[range] };
        directMentionGroups.set(assetKey, group);
        groups.push(group);
      }
    }
    if (!available) rememberMissing(nameStart);
    i = end;
  }
  groups.sort((a, b) => a.at - b.at);
  return { prompt,current,groups,reserved,already,unsupported,missing:[...missing.values()],ambiguous:[...ambiguous] };
}

export function selectionError(current: SmartAsset[], additions: SmartAsset[], limits: SmartLimits,
  modelId?: string, matched: SmartAsset[] = additions) {
  const total = [...current,...additions];
  if (/^(?:funai-)?kling-o3$/i.test(modelId || '')) {
    const styles = total.filter(asset=>asset.kind==='image').slice(3);
    if (matched.some(asset=>styles.includes(asset)))
      return 'Kling O3 只能引用前三张元素图，第四张起仅供风格参考，请调整图片顺序或取消勾选';
  }
  for (const kind of kinds) {
    const count = total.filter(asset => asset.kind===kind).length;
    if (count > (limits[kind] ?? 0)) return '当前模式最多参考 ' + (limits[kind] ?? 0) + ' 个' + labels[kind] + '，已选 ' + count + ' 个';
  }
  if (limits.total != null && total.length > limits.total) return '参考素材合计最多 ' + limits.total + ' 个，已选 ' + total.length + ' 个';
  return '';
}

/**
 * Jimeng / LibTV style zero-popup silent resolution:
 * 1. Canvas matches require one eligible node in the current project;
 * 2. Standalone editors prefer an already attached asset;
 * 3. Only standalone editors may fall back to a library match;
 * 4. Automatically cap additions to fit within the active model's reference limits.
 */
export function resolveSilentChoices(
  plan: SmartPlan,
  limits: SmartLimits,
  modelId?: string,
  currentBoardId?: string,
  attachedOnly = false,
): { choices: (SmartAsset | null)[]; capped: boolean } {
  const isKlingO3 = /^(?:funai-)?kling-o3$/i.test(modelId || '');
  const counts = {
    image: plan.current.filter(a => a.kind === 'image').length,
    video: plan.current.filter(a => a.kind === 'video').length,
    audio: plan.current.filter(a => a.kind === 'audio').length,
    total: plan.current.length,
  };
  const added = new Set<SmartAsset>();
  let capped = false;

  const choices = plan.groups.map(group => {
    if (currentBoardId && (group.candidates.length !== 1 || group.candidates[0].projectId !== currentBoardId)) return null;
    const best = group.candidates.find(c => plan.current.includes(c)) ?? group.candidates[0];
    if (!best || (attachedOnly && !plan.current.includes(best))) return null;

    if (plan.current.includes(best) || added.has(best)) {
      if (isKlingO3 && best.kind === 'image') {
        const currentImages = [...plan.current, ...added].filter(a => a.kind === 'image');
        if (currentImages.indexOf(best) >= 3) {
          capped = true;
          return null;
        }
      }
      return best;
    }

    const kindLimit = isKlingO3 && best.kind === 'image' ? Math.min(3, limits.image ?? 0) : (limits[best.kind] ?? 0);
    if (counts[best.kind] + 1 > kindLimit) {
      capped = true;
      return null;
    }
    if (limits.total != null && counts.total + 1 > limits.total) {
      capped = true;
      return null;
    }

    added.add(best);
    counts[best.kind] += 1;
    counts.total += 1;
    return best;
  });

  return { choices, capped };
}

export function prepareSelection(plan: SmartPlan, choices: (SmartAsset | null | undefined)[], isCurrent=()=>true,
  onRender?: (prompt:string, newOffset:(oldOffset:number)=>number)=>void): SmartReferenceResult {
  const matched: SmartAsset[] = [];
  const seen = new Set<SmartAsset>();
  const positions = new Map<number,SmartAsset[]>();
  const replacements: Array<{ start: number; end: number; asset: SmartAsset }> = [];
  plan.groups.forEach((group,i) => {
    const asset = choices[i];
    if (!asset || !group.candidates.includes(asset)) return;
    if (group.replaceRanges?.length) {
      if (!seen.has(asset)) {
        seen.add(asset);
        matched.push(asset);
      }
      for (const range of group.replaceRanges) {
        replacements.push({ start: range.start, end: range.end, asset });
      }
      return;
    }
    if (seen.has(asset)) return;
    seen.add(asset);
    matched.push(asset);
    positions.set(group.at,[...positions.get(group.at) || [],asset]);
  });
  const additions = matched.filter(asset=>!plan.current.includes(asset));
  let mapOffset = (n: number) => n;
  const render: SmartReferenceResult['render'] = (label, onOffset, bindOriginal) => {
    type EditOp = { start: number; end: number; text: string };
    const ops: EditOp[] = [];
    for (const [at,assets] of positions) {
      const tokens = assets.map(asset=>{
        const name = label(asset);
        if (!name || plan.reserved.has(name)) throw new Error('已有手写编号与新素材冲突，请先核对 ' + (name ? '@'+name : '引用编号'));
        return '@'+name;
      });
      let insertion = ' ' + tokens.join(' ');
      if (/^[^\s，。！？、：；”’」』）\](),.;!?]/.test(plan.prompt.slice(at,at+1))) insertion += ' ';
      ops.push({ start: at, end: at, text: insertion });
    }
    const byStart = new Map<number,EditOp>();
    const existingLabels = orderedLabels(plan.current);
    for (const rep of replacements) {
      const name = label(rep.asset);
      if (!name || (plan.reserved.has(name) && existingLabels.get(rep.asset) !== name)) throw new Error('已有手写编号与新素材冲突，请先核对 ' + (name ? '@'+name : '引用编号'));
      // Canvas keeps exact names, punctuation and spelling in the textarea.
      // A spoken name can bind both a portrait and a voice at the same offset.
      if (bindOriginal) {
        bindOriginal(rep.asset, name, rep.start, plan.prompt.slice(rep.start, rep.end));
        continue;
      }
      const separator = /^[A-Za-z]$/.test(plan.prompt[rep.end] ?? '') &&
        /^[@＠](?:图片|图|视频|音频)\d+$/.test(plan.prompt.slice(rep.start,rep.end)) ? ' ' : '';
      // A single explicit speaker may select both a voice and a portrait.
      const previous = byStart.get(rep.start);
      if (previous) previous.text += ' @' + name;
      else byStart.set(rep.start,{ start: rep.start, end: rep.end, text: '@' + name + separator });
    }
    ops.push(...byStart.values());
    ops.sort((a, b) => a.start - b.start || a.end - b.end);

    let cursor = 0, output = '';
    const deltas: { start: number; end: number; delta: number }[] = [];
    for (const op of ops) {
      if (op.start < cursor) continue;
      output += plan.prompt.slice(cursor, op.start) + op.text;
      deltas.push({ start: op.start, end: op.end, delta: op.text.length - (op.end - op.start) });
      cursor = op.end;
    }
    const prompt = output + plan.prompt.slice(cursor);
    const newOffset = (offset: number) => deltas.reduce((n, edit) => edit.end <= offset ? n + edit.delta : n, offset);
    mapOffset = newOffset;
    onRender?.(prompt, newOffset);
    onOffset?.(newOffset, new Set(replacements.map(rep => rep.start)));
    return prompt;
  };
  const result = { get prompt() {
    const numbered = orderedLabels([...plan.current,...additions]);
    return render(asset=>numbered.get(asset)!);
  }, additions, matched, render, isCurrent, mapOffset: (n:number) => mapOffset(n) };
  return result;
}
