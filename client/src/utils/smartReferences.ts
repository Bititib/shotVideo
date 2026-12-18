import type { CanvasDocument, CanvasNode } from '../canvas/model';
import { MEDIA_REFERENCE_NAMES as names, MEDIA_REFERENCE_LABELS as labels, parseMediaReferences, type MediaReferenceKind as Kind } from '../../../shared/mediaReferences';

export type SmartAsset = {
  id: string;
  kind: Kind;
  title: string;
  src: string;
  label?: string;
  node?: CanvasNode;
  projectId?: string;
  projectTitle?: string;
};
export type SmartLimits = Partial<Record<Kind | 'total', number>>;
export type SmartReferenceResult = {
  prompt: string;
  additions: SmartAsset[];
  matched: SmartAsset[];
  render: (label: (asset: SmartAsset) => string) => string;
  isCurrent: () => boolean;
};
export type MatchGroup = { title: string; kind: Kind; candidates: SmartAsset[]; at: number };
export type SmartPlan = { prompt: string; current: SmartAsset[]; groups: MatchGroup[]; reserved: Set<string>; already: number; unsupported: Set<Kind> };
const kinds = ['image','video','audio'] as const;
const ext = /\.(?:jpe?g|png|webp|gif|avif|bmp|heic|heif|tiff?|mp4|mov|m4v|mkv|webm|avi|wav|mp3|m4a|aac|ogg|flac|opus)$/i;
const suffix = new RegExp('^' + ext.source.slice(0,-1) + '(?![a-z0-9])','i');
const clean = (title: string) => title.trim().replace(ext, '').trim().replace(/^[@＠]/,'');
const fold = (text: string) => text.replace(/[A-Z]/g, ch => ch.toLowerCase());

export function projectAssets(projects: CanvasDocument[], active?: CanvasDocument, exclude?: string): SmartAsset[] {
  const assets: SmartAsset[] = [];
  for (const p of active ? [active, ...projects.filter(other => other.id !== active.id)] : projects) {
    for (const node of p.nodes) {
      if (!node.src || node.kind === 'text' || node.job?.status === 'running' || (p.id === active?.id && node.id === exclude)) continue;
      assets.push({ id: p.id === active?.id ? node.id : JSON.stringify([p.id,node.id]),
        title: node.title, src: node.src, kind: node.kind, projectTitle: p.title, projectId: p.id, node });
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

// Index titles, never media bytes. Shared prefixes are traversed only as far
// as the prompt matches. No regular expression is built from user filenames.
export function matchAssets(prompt: string, current: SmartAsset[], library: SmartAsset[], limits: SmartLimits): SmartPlan {
  const root = branch();
  const sources = {image:new Map<string,SmartAsset>(),video:new Map<string,SmartAsset>(),audio:new Map<string,SmartAsset>()};
  for (const item of [...current, ...library]) {
    if (!item.src) continue;
    const original = sources[item.kind].get(item.src) || item;
    sources[item.kind].set(item.src,original);
    const title = fold(clean(item.title));
    if (!title || title.length > prompt.length) continue;
    let cursor = root;
    for (let i=0;i<title.length;i++) {
      let child = cursor.next.get(title[i]);
      if (!child) { child = branch(); cursor.next.set(title[i], child); }
      cursor = child;
    }
    const media = cursor.assets ??= new Map();
    const list = media.get(item.kind) ?? [];
    if (!list.includes(original)) list.push(original);
    media.set(item.kind,list);
  }

  const reserved = new Set<string>();
  const protectedText = new Uint8Array(prompt.length);
  for (const ref of parseMediaReferences(prompt)) {
    if (ref.syntax === 'bare') continue;
    reserved.add(names[ref.kind] + ref.index);
    protectedText.fill(1,ref.start,ref.start+ref.text.length);
  }
  for (const m of prompt.matchAll(/https?:\/\/[^\s，。；！？]+|[\w.+-]+@[\w.-]+\.\w+|[@＠](?:image|video|audio|图片|图|视频|音频)\d+/gi)) {
    protectedText.fill(1,m.index!,m.index!+m[0].length);
  }
  const linked = orderedLabels(current);
  const lower = fold(prompt);
  const used = new Set<SmartAsset>();
  const groups: MatchGroup[] = [];
  const unsupported = new Set<Kind>();
  const found = new Set<string>();
  let already = 0;
  for (let i=0;i<lower.length;) {
    if (protectedText[i] || (i>0 && /\w/.test(lower[i-1]) && /\w/.test(lower[i]))) { i++; continue; }
    let cursor: Branch | undefined = root;
    let end = i;
    let media: Branch['assets'];
    for (let j=i;j<lower.length && !protectedText[j];j++) {
      cursor = cursor.next.get(lower[j]);
      if (!cursor) break;
      if (cursor.assets && !(/\w/.test(lower[j]) && /\w/.test(lower[j+1] || ''))) {
        media = cursor.assets; end = j+1;
      }
    }
    if (!media) { i++; continue; }
    const title = prompt.slice(i,end);
    // If the user wrote the full filename, insert after its extension.
    if (prompt[end] === '.') end += suffix.exec(prompt.slice(end,end+8))?.[0].length || 0;
    const after = prompt.slice(end,end+96).replace(/^(?:\s*[@＠](?:Image|Video|Audio|图片|视频|音频|图)\d+)+/i,'').slice(0,16);
    const before = prompt.slice(Math.max(0,i-8),i);
    const audioCue = /^(?:\s*的)?\s*(?:声音|音色|配音|声线|音频|台词|对白|说话|开口|说[道：:“「]|[：:]\s*[“「"]|(?:用|使用|以|采用|参考)(?:自己|本人|原来)?的?(?:音色|声音|声线))/.test(after)
      || /(?:配音|声音|音色|声线|音频)\s*(?:参考|来自|使用|为|[:：])?\s*[@＠]?$/.test(before);
    const videoCue = /^(?:\s*的)?\s*(动作|运镜|视频|镜头|表演)/.test(after) || /(?:视频|动作|运镜)\s*(?:参考|来自|使用|为|[:：])?\s*[@＠]?$/.test(before);
    const wanted: Kind[] = [];
    const add = (kind:Kind) => { if (media?.has(kind) && !wanted.includes(kind)) wanted.push(kind); };
    if (audioCue) add('audio');
    if (videoCue) add('video');
    // A named speaker may need both a portrait and voice. Repeated names
    // contribute one binding of each type, in their first matching positions.
    if (!wanted.length || (audioCue && !/^\s*的/.test(after))) add('image');
    if (!wanted.length) add('video');
    if (!wanted.length) add('audio');
    for (const kind of wanted) {
      const key = kind + ':' + fold(title);
      if (found.has(key)) continue;
      found.add(key);
      const candidates = media.get(kind)!;
      if (candidates.some(asset => reserved.has(linked.get(asset) || '') || used.has(asset))) { already++; continue; }
      if (!(Number(limits[kind]) > 0)) { unsupported.add(kind); continue; }
      if (candidates.length === 1) used.add(candidates[0]);
      groups.push({ title, kind, candidates, at:end });
    }
    i = end;
  }
  return { prompt,current,groups,reserved,already,unsupported };
}

export function selectionError(current: SmartAsset[], additions: SmartAsset[], limits: SmartLimits) {
  const total = [...current,...additions];
  for (const kind of kinds) {
    const count = total.filter(asset => asset.kind===kind).length;
    if (count > (limits[kind] ?? 0)) return '当前模式最多参考 ' + (limits[kind] ?? 0) + ' 个' + labels[kind] + '，已选 ' + count + ' 个';
  }
  if (limits.total != null && total.length > limits.total) return '参考素材合计最多 ' + limits.total + ' 个，已选 ' + total.length + ' 个';
  return '';
}

export function prepareSelection(plan: SmartPlan, choices: (SmartAsset | null | undefined)[], isCurrent=()=>true,
  onRender?: (prompt:string, newOffset:(oldOffset:number)=>number)=>void): SmartReferenceResult {
  const matched: SmartAsset[] = [];
  const seen = new Set<SmartAsset>();
  const positions = new Map<number,SmartAsset[]>();
  plan.groups.forEach((group,i) => {
    const asset = choices[i];
    if (!asset || !group.candidates.includes(asset) || seen.has(asset)) return;
    seen.add(asset);
    matched.push(asset);
    positions.set(group.at,[...positions.get(group.at) || [],asset]);
  });
  const additions = matched.filter(asset=>!plan.current.includes(asset));
  const render = (label: (asset: SmartAsset)=>string) => {
    let cursor = 0, output = '';
    const inserts: {at:number; length:number}[] = [];
    for (const [at,assets] of positions) {
      const tokens = assets.map(asset=>{
        const name = label(asset);
        if (!name || plan.reserved.has(name)) throw new Error('已有手写编号与新素材冲突，请先核对 ' + (name ? '@'+name : '引用编号'));
        return '@'+name;
      });
      let insertion = ' ' + tokens.join(' ');
      if (/^[^\s，。！？、：；”’」』）\](),.;!?]/.test(plan.prompt.slice(at,at+1))) insertion += ' ';
      output += plan.prompt.slice(cursor,at) + insertion;
      inserts.push({at,length:insertion.length});
      cursor = at;
    }
    const prompt = output + plan.prompt.slice(cursor);
    onRender?.(prompt,offset => inserts.reduce((n,edit) => edit.at<=offset ? n+edit.length : n,offset));
    return prompt;
  };
  const result = { get prompt() {
    const numbered = orderedLabels([...plan.current,...additions]);
    return render(asset=>numbered.get(asset)!);
  }, additions, matched, render, isCurrent };
  return result;
}
