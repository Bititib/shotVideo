import { cameraMovements } from './fixtures.mjs';
import { extractAssets } from './extract-assets.mjs';

// The edited delivery is keyed by source shot. A single shot can have several
// director cues (98a, 98b), or be split again to fit the selected video model.
function initialVisual(text) {
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const cut = lines.findIndex((s, index) => index > 0 &&
    /^(?:同期声|声画|SFX|声音|对白|旁白|音效|\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒|[^“]{1,15}\s+“)/.test(s));
  return lines.slice(0, cut < 0 ? lines.length : cut).join('\n');
}

function directions(doc) {
  const result = new Map();
  if (!doc) return result;
  for (const part of doc.parts || []) {
    if (part.sourceOnly || doc.workflow === 'analysis') continue;
    const excerpts = new Map();
    for (const block of (part.text || '').split(/\n(?=\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒?\s*[｜|]\s*S\d+|【)/)) {
      const match = block.match(/^\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?秒?\s*[｜|]\s*S(\d+[a-z]?)[｜|\s]*(.*)$/s);
      if (match) excerpts.set(match[1], match[2].trim());
    }
    const rows = new Map((part.writing?.shots || []).map(row => [row.id, row]));
    const cues = part.timeline?.length ? part.timeline : [...new Set([...rows.keys(), ...excerpts.keys()])].map(id => ({ id }));
    for (const cue of cues) {
      const id = cue.sourceId || cue.id.replace(/[a-z]$/, '');
      const row = rows.get(cue.id);
      const text = excerpts.get(cue.id) || [row?.description, ...(row?.beats || []).map(b => b.action), row?.sound].filter(Boolean).join('\n');
      if (!text) continue;
      const existing = result.get(id);
      result.set(id, { framePrompt: existing?.framePrompt || initialVisual(text),
        videoPrompt: [existing?.videoPrompt, text].filter(Boolean).join('\n\n') });
    }
  }
  for (const shot of doc.shots || []) {
    const manual = shot.manualPrompt?.trim();
    if (manual) result.set(shot.id, { framePrompt: manual, videoPrompt: manual });
  }
  return result;
}

function original(shot, names) {
  const cast = (shot.characters || []).map(id => names.get(id)).filter(Boolean).join('、');
  const opening = [shot.scene, cast, shot.shotSize, shot.angle, shot.composition, shot.lighting, shot.stateIn].filter(Boolean).join('，');
  const framePrompt = shot.framePrompt || opening || shot.action || shot.title;
  const videoPrompt = shot.videoPrompt || [opening || shot.title, shot.action, shot.stateOut,
    shot.camera !== 'auto' && shot.camera, shot.caption && (shot.speaker || '原声') + ' “' + shot.caption + '”',
    shot.audio].filter(Boolean).join('\n');
  return { framePrompt, videoPrompt };
}

// Prefer a clear single-subject shot to the first mention (e.g. an
// establishing shot or a shared reverse angle). Only use bound source frames.
export function referenceShotIds(shots, role, people) {
  const ranked = [];
  for (const shot of shots) {
    if (!shot.characters?.includes(role.id)) continue;
    const size = shot.shotSize || '';
    const title = shot.title || '';
    const action = shot.action || '';
    const text = title + action + (shot.framePrompt || '');
    const close = /特写|近景|微距/.test(size);
    const wide = /全景|远景|广角/.test(size);
    const named = title.includes(role.name) || action.includes(role.name);
    let score = named ? 3 : 0;
    if (role.kind === 'person') {
      if (shot.characters.filter(id => people.has(id)).length === 1) score += 5;
      if (/近景/.test(size)) score += 4;
      if (/脸|侧颜|微笑|神情|面部|皱眉|开口|对话/.test(title + action)) score += 3;
      if (/背影|后脑|背对|遮挡|手心|手部|手指|物件/.test(title)) score -= 6;
      if (wide) score -= 3;
    } else if (role.kind === 'scene') {
      score += wide ? 6 : close ? -3 : 0;
    } else {
      if (close) score += 3;
      if (/特写|微距/.test(size)) score += 2;
      if (text.includes(role.name)) score += 3;
      if (role.kind === 'product' && /展示|包装|产品特写|开箱|取出/.test(text)) score += 3;
    }
    ranked.push({ id: shot.id, score });
  }
  return ranked.sort((a,b) => b.score - a.score).slice(0,2).map(s => s.id);
}

export function prepareProductionPlan(plan, doc, previous) {
  if (plan.assetSchema === 1 && plan.deliveryVersion === doc.version) return plan;
  // Once saved, bindings belong to the user. Never repopulate a removed asset
  // just because a new draft was saved or an audit ran.
  const next = plan.assetSchema === 1 ? plan : extractAssets(plan, doc);
  const current = directions(doc);
  const old = directions(previous);
  const sources = new Map((doc.shots || []).map(s => [s.id, s]));
  const restored = previous && previous.scriptMeta?.version !== doc.scriptMeta?.version;
  const metadata = restored && (doc.scriptMeta || previous.scriptOrigin);
  const ownerLines = new Map();
  for (const line of doc.lines || []) {
    const id = line.shotIds?.[0];
    if (!id) continue;
    if (!ownerLines.has(id)) ownerLines.set(id, []);
    ownerLines.get(id).push(line);
  }
  const names = new Map(next.characters.map(c => [c.id, c.name]));
  const shots = next.shots.map(s => {
    const ids = s.productionSourceIds || [s.id.replace(/_\d+$/, '')];
    const source = ids.length === 1 && sources.get(ids[0]);
    if (source && restored) {
      s = {...s};
      for (const key of ['title','scene','action','speaker','caption','audio','angle','lighting','shotSize','camera','emotion','transition']) {
        s[key] = source[key];
      }
    }
    // Adapted and approved dialogue lives in the delivery's timed lines.
    // Never bring the source caption back when the script editor is opened.
    const lines = source && ownerLines.get(ids[0]);
    if (lines?.length) s = {...s,caption:lines.map(l => l.text).join('\n'),
      speaker:[...new Set(lines.map(l => l.speaker).filter(Boolean))].join('、')};
    if (previous && !restored && ids.every(id => old.get(id)?.videoPrompt === current.get(id)?.videoPrompt)) return s;
    const camera = cameraMovements.find(c => [c.id, c.name, c.short].includes(s.camera))?.id || 'auto';
    const prompts = ids.map(id => current.get(id) || original((previous && sources.get(id)) || (ids.length === 1 ? s : sources.get(id)) || s, names));
    const prefix = s.videoPrompt?.match(/^连续镜头的第 [^\n]+\n/)?.[0] || '';
    const videoPrompt = ids.length === 1 ? prompts[0].videoPrompt :
      prompts.map((p, i) => '镜头' + (i + 1) + ' ｜ S' + ids[i] + ' ｜ ' + p.videoPrompt).join('\n');
    return { ...s, camera, framePrompt: prompts[0].framePrompt,
      videoPrompt: prefix && !videoPrompt?.startsWith(prefix) ? prefix + videoPrompt : videoPrompt };
  });
  const people = new Set(next.characters.filter(c => c.kind === 'person').map(c => c.id));
  const characters = next.characters.map(role => ({ ...role, referenceShotIds: referenceShotIds(shots, role, people) }));
  return { ...next, ...(metadata ? {title:metadata.title,hook:metadata.hook,continuity:metadata.continuity} : {}),
    characters, shots, assetSchema: 1, deliveryVersion: doc.version };
}

// Opening an older project is read-only. Cache one immutable snapshot to avoid
// parsing an entire delivery (including audit evidence) on every status poll.
export function productionReader(sql) {
  const latest = sql.prepare('SELECT MAX(version) AS n FROM delivery_versions WHERE project=?');
  const read = sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=?');
  let cache;
  return (id, raw) => {
    if (!raw) return null;
    const plan = JSON.parse(raw);
    // A confirmed screenplay owns its asset bindings. Projecting an older
    // director delivery over it would resurrect retired products and prompts.
    if (!plan.delivery || plan.screenplay) return plan;
    const version = latest.get(id).n;
    if (!version || (plan.assetSchema === 1 && plan.deliveryVersion === version)) return plan;
    if (cache?.id === id && cache.raw === raw && cache.version === version) return JSON.parse(cache.value);
    const prior = plan.deliveryVersion && read.get(id, plan.deliveryVersion);
    const projected = prepareProductionPlan(plan, JSON.parse(read.get(id, version).body), prior && JSON.parse(prior.body));
    cache = { id, raw, version, value: JSON.stringify(projected) };
    return projected;
  };
}
