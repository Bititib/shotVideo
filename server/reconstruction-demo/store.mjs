import { rejectedBeforePlanning } from './director-recovery.mjs';
import { replacementSettings } from './replacements.mjs';
import { directorRetryTarget } from './director-duration.mjs';
import { buildSegmentPlan } from './segment-plan.mjs';
import { modelSeconds, segmentProblem, segmentSeconds } from '../../shared/segmentGeneration.mjs';
import { productionReader } from './production.mjs';
import { currentCandidate, filmDependency, refreshDependencies, roleChanged, shotDependency } from './render-dependencies.mjs';
import { videoFrameFile } from './video-frame.mjs';
import { matchingSources } from './asset-frame.mjs';
import { canReuseSource } from '../../shared/reconstructionSource.mjs';
import { remainingShots } from './director-rewrite.mjs';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { styles, generationModels, cameraMovements, aspectRatios, audioModes } from './fixtures.mjs';
import { parsePlainScriptToPlan } from './script-parser.mjs';
import { scriptWriter } from './script-writer.mjs';
import { bannedHits } from '../../shared/storyTerms.mjs';
import { linkStoryFaces, storyAppearance } from './story-assets.mjs';

// Reference pixels are private queue input. Only the allowlisted text settings
// can be carried over to a delivery, never a client-provided URL or extra keys.
export function directorSettings(value = {}) {
  const invalid = message => { throw Object.assign(new Error(message), { status: 422 }); };
  function field(text = '', limit) {
    if (typeof text !== 'string' || text.length > limit || /data:image\//i.test(text)) invalid('导演设置内容无效或过长');
    return text.trim();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('导演设置格式无效');
  if (value.auditAfter!==undefined && typeof value.auditAfter!=='boolean') invalid('请明确选择是否追加导演审校');
  if (value.quality!==undefined && typeof value.quality!=='boolean' ||
      value.adaptDialogue!==undefined && typeof value.adaptDialogue!=='boolean') invalid('请明确选择全片统筹和对白改编');
  const quality=value.quality===true && (!value.strategy || value.strategy==='compose');
  const { brief, images = [] } = value;
  const bindings = field(value.bindings, 12000);
  if (bindings.includes('@视频')) invalid('参考图绑定不能引用视频标签');
  if (!Array.isArray(images) || images.length > 8) invalid('最多添加 8 张参考图');
  const tags = new Set();
  const settings = {
    brief: field(brief, 12000), bindings,
    ...(['compose','supplement','remaining','audit'].includes(value.strategy)?{strategy:value.strategy}:{}),
    ...(quality?{quality:true,integrityRevision:4,strategy:'compose',auditAfter:true,...(value.adaptDialogue?{adaptDialogue:true}:{})}:
      value.auditAfter===true && value.strategy!=='audit'?{auditAfter:true}:{}),
    images: images.map(image => {
      const tag = field(image?.tag, 32);
      if (!/^@[\p{Script=Han}a-zA-Z0-9_-]+$/u.test(tag) || tag.startsWith('@视频') || tags.has(tag)) {
        invalid('参考图标签需唯一，以 @ 开头，仅含中文、字母、数字、下划线或短横线，不能使用视频标签');
      }
      tags.add(tag);
      const { dataUrl } = image;
      const prefix = 'data:image/jpeg;base64,';
      if (typeof dataUrl !== 'string' || dataUrl.length > 850000 || !dataUrl.startsWith(prefix + '/9j/')) {
        invalid('参考图仅支持压缩后的 JPEG，单张编码长度不得超过 850000');
      }
      const encoded = dataUrl.slice(prefix.length);
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.length < 16 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9 || bytes.toString('base64') !== encoded) {
        invalid('参考图 JPEG 数据不完整，请重新选择');
      }
      const description = field(image.description, 1000);
      if (!description || description.includes('@视频')) invalid('请填写不含视频标签的参考图用途');
      return { tag, description, dataUrl };
    }),
  };
  const replacements = replacementSettings(value.replacements, tags, invalid);
  if (replacements.length) settings.replacements = replacements;
  return settings;
}

// Multipart form fields are capped at 1 MiB by multer. Numbered fields keep
// the original upload protocol and allow a bounded set of compressed stills.
export function readDirector(body) {
  const bad=message=>Object.assign(new Error(message),{status:422});
  const keys = Object.keys(body).filter(key => /^director\d+$/.test(key));
  let value = body.director;
  if (keys.length) {
    if (value !== undefined || keys.length > 10) throw bad('导演设置分块无效');
    value = keys.map((_, i) => {
      const chunk = body['director' + i];
      if (typeof chunk !== 'string' || !chunk || chunk.length > 900000) throw bad('导演设置分块不完整');
      return chunk;
    }).join('');
  }
  if (typeof value === 'string') {
    if (value.length > 7000000) throw bad('导演设置过大，请压缩参考图');
    try { value = JSON.parse(value); } catch { throw bad('导演设置格式错误'); }
  }
  return directorSettings(value);
}

function snapDurationToAllowed(rawSeconds, allowedSeconds) {
  const list = Array.isArray(allowedSeconds)
    ? [...new Set(allowedSeconds.map(Number).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
    : [];
  const target = Math.max(1, Number(rawSeconds) || 4);
  if (!list.length) return Math.round(target);
  let best = list[0];
  let bestDiff = Math.abs(best - target);
  for (const cand of list) {
    const diff = Math.abs(cand - target);
    if (diff < bestDiff || (diff === bestDiff && cand > best)) {
      best = cand;
      bestDiff = diff;
    }
  }
  return best;
}

function buildMergedShot(group, characters, allowedSeconds) {
  const first = group[0];
  const last = group[group.length - 1];
  const rawSpan = Math.max(0.5, Number((last.end - first.start).toFixed(2)));
  const targetDuration = snapDurationToAllowed(rawSpan, allowedSeconds);
  if (group.length === 1) {
    return { ...first, targetDuration };
  }
  const charIds = [...new Set(group.flatMap(s => Array.isArray(s.characters) ? s.characters : []))];
  const charMap = new Map((characters || []).map(c => [c.id, c]));
  const charShortNames = charIds
    .map(cid => charMap.get(cid)?.name)
    .filter(Boolean);
  const sceneShortNames = [...new Set(group.map(s => (s.scene || '').split(/[·，,]/)[0]?.trim()).filter(Boolean))];
  const camLabel = id => cameraMovements.find(c => c.id === id)?.name || '缓慢推进';
  const baseStart = first.start;
  const beats = group.map((s, idx) => {
    const relStart = Math.max(0, Number((s.start - baseStart).toFixed(1)));
    const relEnd = Math.max(relStart + 0.5, Number((s.end - baseStart).toFixed(1)));
    const body = (s.videoPrompt || s.action || s.title || '').trim();
    const sizePrefix = s.shotSize ? `${s.shotSize}` : '';
    const line = s.caption && s.caption.trim() ? `，人物开口说道：“${s.caption.trim()}”（对白口型同步）` : '';
    return `镜头${idx + 1} ｜ ${relStart.toFixed(1)}-${relEnd.toFixed(1)}s ｜ ${sizePrefix}${camLabel(s.camera)}，${body}${line}`;
  });
  const audios = [...new Set(group.map(s => (s.audio || '').trim()).filter(Boolean))];
  const captions = group.map(s => (s.caption || '').trim()).filter(Boolean);
  const actions = group.map(s => (s.action || s.title || '').trim()).filter(Boolean);
  const mergedTitle = `${first.title} → ${last.title}`.slice(0, 48);
  const richVideoPrompt = [
    charShortNames.length ? `主体：${charShortNames.join('、')}` : '',
    sceneShortNames.length ? `场景：${sceneShortNames.join(' → ')}` : '',
    '音乐：根据画面氛围生成匹配的背景音乐与对应音效',
    '参考：@图片1 作为首帧',
    ...beats,
  ].filter(Boolean).join('\n');

  return {
    ...first,
    end: last.end,
    targetDuration,
    title: mergedTitle,
    characters: charIds,
    action: actions.join('；'),
    audio: audios.join('；'),
    caption: captions.join(' / '),
    productionSourceIds: group.flatMap(s => s.productionSourceIds || [s.id.replace(/_\d+$/, '')]),
    videoPrompt: richVideoPrompt,
  };
}

function packShotsByDuration(shots, allowedSeconds, maxSecondsOverride) {
  const list = Array.isArray(allowedSeconds)
    ? [...new Set(allowedSeconds.map(Number).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
    : [5, 10];
  const minS = list[0] || 4;
  const maxS = Math.max(minS, Math.min(list[list.length - 1] || 15, Number(maxSecondsOverride) > 0 ? Number(maxSecondsOverride) : Infinity));
  const groups = [];
  for (const shot of shots) {
    const dur = Math.max(0.5, shot.end - shot.start);
    if (!groups.length) {
      groups.push([shot]);
      continue;
    }
    const cur = groups[groups.length - 1];
    const curDur = cur[cur.length - 1].end - cur[0].start;
    if (curDur + dur <= maxS && (curDur < minS || dur < minS || curDur + dur <= maxS)) {
      cur.push(shot);
    } else {
      groups.push([shot]);
    }
  }
  if (groups.length >= 2) {
    const tail = groups[groups.length - 1];
    const prev = groups[groups.length - 2];
    const tailDur = tail[tail.length - 1].end - tail[0].start;
    const prevDur = prev[prev.length - 1].end - prev[0].start;
    if (tailDur < minS && prevDur + tailDur <= maxS) {
      prev.push(...tail);
      groups.pop();
    }
  }
  return groups;
}

export function createStore(root, { presentTask } = {}) {
  let analysisProvider;
  let modelProvider;
  const activeCatalog = () => (modelProvider ? modelProvider() : generationModels);
  fs.mkdirSync(root, { recursive: true });
  const sql = new Database(path.join(root, 'simulation.db'));
  sql.pragma('journal_mode = WAL');
  sql.exec(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT, style TEXT NOT NULL DEFAULT 'original', created TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, kind TEXT NOT NULL, slot TEXT NOT NULL,
    status TEXT NOT NULL, request_key TEXT NOT NULL, input TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
    error TEXT, created TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(project,request_key)
  );
  CREATE INDEX IF NOT EXISTS tasks_slot ON tasks(project,kind,slot);
  CREATE TABLE IF NOT EXISTS delivery_uploads (
    owner INTEGER NOT NULL, operation TEXT NOT NULL, project TEXT NOT NULL, PRIMARY KEY(owner, operation)
  );
  CREATE TABLE IF NOT EXISTS precision_steps (
    task TEXT NOT NULL, phase TEXT NOT NULL, status TEXT NOT NULL, result TEXT, PRIMARY KEY(task,phase)
  );
  CREATE TABLE IF NOT EXISTS delivery_versions (
    project TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(project,version)
  );
  CREATE TABLE IF NOT EXISTS story_draft_versions (
    project TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(project,version)
  );
  CREATE TABLE IF NOT EXISTS analysis_attempts (task_id TEXT PRIMARY KEY, phase TEXT NOT NULL, evidence TEXT);
  `);
  try { sql.exec("ALTER TABLE projects ADD COLUMN preset TEXT NOT NULL DEFAULT ''"); } catch {}
  try { sql.exec("ALTER TABLE projects ADD COLUMN aspect_ratio TEXT NOT NULL DEFAULT '9:16'"); } catch {}
  try { sql.exec("ALTER TABLE projects ADD COLUMN audio_mode TEXT NOT NULL DEFAULT 'original'"); } catch {}
  try { sql.exec("ALTER TABLE projects ADD COLUMN user_id INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { sql.exec("ALTER TABLE projects ADD COLUMN org_id INTEGER DEFAULT NULL"); } catch {}
  const error = (message, status = 409) => Object.assign(new Error(message), { status });
  const latest = (id, kind, slot) => sql.prepare('SELECT * FROM tasks WHERE project=? AND kind=? AND slot=? ORDER BY rowid DESC LIMIT 1').get(id, kind, String(slot));
  const readPlan = productionReader(sql);
  const deliveryBody = sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=?');
  let segmentCache;
  function readSegments(row, plan, assets, hasSource) {
    if (!plan?.delivery || !plan.deliveryVersion || (plan.storyWorkflow && !plan.screenplay?.confirmed)) return [];
    const key = JSON.stringify([row.id, plan.deliveryVersion, hasSource, row.style,
      Object.values(assets.role).filter(a => a.confirmed).map(a => a.id)]);
    if (segmentCache?.key === key && segmentCache.raw === row.plan) return JSON.parse(segmentCache.data);
    const delivery = deliveryBody.get(row.id, plan.screenplay ? 1 : plan.deliveryVersion);
    if (!delivery) return [];
    const parts = buildSegmentPlan(plan, JSON.parse(delivery.body), assets, {
      hasSource, styleName: row.style === 'original' ? undefined : styles.find(style => style.id === row.style)?.name,
    });
    segmentCache = { key, raw: row.plan, data: JSON.stringify(parts) };
    return parts;
  }
  function project(id) {
    const row = sql.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!row) throw error('项目不存在', 404);
    const plan = readPlan(id, row.plan);
    const tasks = sql.prepare("SELECT id,kind,slot,status,confirmed,error,created," +
      "CASE kind WHEN 'director' THEN NULL WHEN 'analysis' THEN json_remove(input,'$.director') ELSE input END AS input " +
      "FROM tasks WHERE project=? ORDER BY rowid").all(id);
    const assets = { role: {}, frame: {}, video: {} };
    const versions = { role: {}, frame: {}, video: {} };
    let analysis = null;
    let film = null;
    let hasPaidTask = false;
    for (const task of tasks) {
      if (task.kind === 'director') { hasPaidTask = true; continue; }
      const input = JSON.parse(task.input);
      const item = { id: task.id, status: task.status, confirmed: Boolean(task.confirmed), error: task.error,
        file: task.status === 'completed' ? '/demo/media/' + task.id : null, input, cost: input.mode === 'real' || input.real ? null : 0,
        created: task.created,
        evidence: task.kind === 'analysis' ? JSON.parse(sql.prepare('SELECT evidence FROM analysis_attempts WHERE task_id=?').get(task.id)?.evidence || 'null') : null };
      if (item.cost === null) hasPaidTask = true;
      if (task.kind === 'role') {
        const role = plan?.characters?.find(c => c.id === task.slot);
        if (!role) continue; // Keep deleted assets' receipts in storage only.
        if (roleChanged(input, role, row, plan)) {
          item.outdated = true;
          item.confirmed = false;
        }
      }
      presentTask?.(item);
      if (task.kind === 'analysis') analysis = item;
      else if (task.kind === 'film') film = item;
      else (versions[task.kind][task.slot] ||= []).push(item);
    }
    // The selected (confirmed) version is the slot's current asset; without a selection, show the newest attempt.
    for (const [slot, list] of Object.entries(versions.role)) assets.role[slot] = currentCandidate(list);
    // The order follows the screenplay. Replacing a locked portrait only
    // invalidates later stages that actually used that version.
    for (const role of plan?.characters || []) {
      if (!role.faceFrom || !versions.role[role.id]) continue;
      const before = assets.role[role.faceFrom];
      for (const item of versions.role[role.id]) {
        if (!item.input.uploaded && (!before?.confirmed || before.id !== item.input.referenceTask)) {
          item.outdated = true;
          item.confirmed = false;
        }
      }
      assets.role[role.id] = currentCandidate(versions.role[role.id]);
    }
    const hasSource = fs.existsSync(path.join(root, id, 'source.mp4'));
    const segments = readSegments(row, plan, assets, hasSource);
    refreshDependencies(row, plan, versions, assets, segments, film);
    return { id, segments, title: plan?.title || row.name, plan, style: row.style, preset: row.preset || '',
      aspectRatio: row.aspect_ratio || '9:16', audioMode: row.audio_mode || 'original',
      userId: row.user_id || 0, orgId: row.org_id || null,
      hasSource,
      analysis, film, assets, versions, cost: hasPaidTask ? null : 0,
      source: hasSource ? '/demo/projects/' + id + '/source' : '', created: row.created, taskCount: tasks.length };
  }
  function requireConfirmed(asset, message) {
    if (!asset || asset.outdated || !asset.confirmed || asset.status !== 'completed') throw error(message);
    return asset;
  }
  const slotInFlight = (id, kind, slot) => sql.prepare("SELECT id FROM tasks WHERE project=? AND kind=? AND slot=? AND status IN ('queued','running') ORDER BY rowid").all(id, kind, String(slot)).map(row => row.id);
  const unresolved = v => ['queued', 'running', 'needs_review', 'result_error'].includes(v?.status);
  function assertRenderIdle(id) {
    if (sql.prepare("SELECT 1 FROM tasks WHERE project=? AND kind IN ('role','frame','video','film') " +
        "AND status IN ('queued','running','needs_review','result_error') LIMIT 1").get(id)) {
      throw error('仍有资产、视频或成片正在生成或待核实，请先核对任务');
    }
  }
  // Completed candidates remain available in history. Only unfinished work
  // holds its inputs, including cross-shot frame reuse and split story parts.
  function shotLocked(state, shotId) {
    if (unresolved(state.film) || ['frame', 'video'].some(kind => state.versions[kind][shotId]?.some(unresolved)) ||
        frameUsedByVideo(state, shotId)) return true;
    const sources = state.plan.shots.find(s => s.id === shotId)?.productionSourceIds || [shotId.replace(/_\d+$/, '')];
    return Object.values(state.versions.video).some(list => list.some(v =>
      unresolved(v) && v.input.segment && (v.input.shotIds?.some(id => sources.includes(id)) ||
        v.input.references?.some(ref => ref.shotId === shotId))));
  }
  function roleUsedByFrames(state, roleId) {
    // Text-only bindings are snapshotted. They must not prevent the user
    // from making this asset's first image for a later shot.
    if (state.plan.shots.some(s => s.characters.includes(roleId) && state.versions.frame[s.id]?.some(v =>
      unresolved(v) && !v.input.allowPartialAssets))) return true;
    if (Object.values(state.versions.frame).some(versions => versions.some(v =>
      unresolved(v) && v.input.roles?.some(ref => ref.slot === roleId)))) return true;
    if (Object.entries(state.assets.frame).some(([shotId, frame]) => frame.confirmed &&
        frame.input.roles?.some(ref => ref.slot === roleId) && frameUsedByVideo(state, shotId))) return true;
    return Object.values(state.versions.video).some(versions => versions.some(v =>
      unresolved(v) && v.input.frameSource === 'asset' && v.input.assetId === roleId));
  }
  function frameUsedByVideo(state, shotId) {
    return Object.entries(state.versions.video).some(([target, versions]) => versions.some(v =>
      unresolved(v) && !v.input.segment && (v.input.frameSource ?? 'generated') === 'generated' &&
      (v.input.frameShotId || target) === shotId));
  }
  function checkSegmentUse(state, roleId) {
    if (state.plan?.screenplay && Object.values(state.versions.role).some(list => list.some(v =>
      v.input.referenceRoleId === roleId && unresolved(v)))) throw error('后续造型正在使用这张参考图，请稍后修改');
    if (sql.prepare("SELECT 1 FROM tasks WHERE project=? AND kind='director' AND status IN ('queued','running') " +
        "AND EXISTS (SELECT 1 FROM json_each(input,'$.director.replacements') WHERE json_extract(value,'$.sourceRoleId')=?)")
        .get(state.id,roleId)) throw error('导演稿正在替换该资产，请完成后再修改');
    if (Object.values(state.versions.video).some(list => list.some(v => v.input.segment && unresolved(v) &&
        v.input.references?.some(r => r.id === roleId)))) throw error('该资产关联的剧情段正在生成或待核实，请稍后修改');
    if (unresolved(state.film)) throw error('成片正在合成或待核实，请稍后修改资产');
  }
  function assertAssetStage(state) {
    if ((state.plan?.storyWorkflow || state.plan?.screenplay) && !state.plan.screenplay?.confirmed) throw error('请先进入资产制作，载入原片底稿或已定稿剧本',409);
  }
  function editableRole(state, roleId) {
    assertAssetStage(state);
    checkSegmentUse(state, roleId);
    const role = state.plan?.characters.find(c => c.id === roleId);
    if (!role) throw error('资产不存在', 404);
    if (state.versions.role[roleId]?.some(v => ['queued', 'running', 'needs_review', 'result_error'].includes(v.status))) {
      throw error('此资产正在生成或有待核实的任务，暂时无法修改');
    }
    return role;
  }
  function clearSelection(id, roleId) {
    sql.prepare("UPDATE tasks SET confirmed=0 WHERE project=? AND kind='role' AND slot=?").run(id, roleId);
  }
  function savePlan(state) {
    sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(state.plan), state.id);
  }
  function saveRole(state, body, roleId) {
    assertAssetStage(state);
    if (!state.plan) throw error('请先完成视频拉片分析');
    const role = roleId ? editableRole(state, roleId) : null;
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    let appearance = typeof body?.appearance === 'string' ? body.appearance.trim() : '';
    const story = state.plan.screenplay?.confirmed;
    const vehicle = story && body?.kind === 'vehicle';
    const kind = vehicle ? 'prop' : body?.kind === undefined ? (role?.kind || 'person') : body.kind;
    if (!['person', 'product', 'scene', 'prop'].includes(kind)) throw error('请选择有效的资产类型', 422);
    if (!name || name.length > 40) throw error('请输入 40 字以内的名称', 422);
    if (!appearance || appearance.length > 4800) throw error('请输入 4800 字以内的资产描述', 422);
    const shotIds = (role || body.shotIds !== undefined) ? body.shotIds : (body.shots ?? []);
    const validIds = new Set(state.plan.shots.map(s => s.id));
    if (!Array.isArray(shotIds) || shotIds.some(id => typeof id !== 'string' || !validIds.has(id))) {
      throw error('请选择当前项目内的镜头', 422);
    }
    const selected = body.referenceShotId;
    if (selected !== undefined && (typeof selected !== 'string' || (selected && !shotIds.includes(selected)))) {
      throw error('原片参考镜头必须来自关联镜头', 422);
    }
    const wanted = new Set(shotIds);
    const assetType = vehicle || (kind === 'prop' && (body.assetType ?? role?.assetType) === 'vehicle') ? 'vehicle' : kind;
    const changesSubtype = story && role && assetType !== (role.assetType || role.kind);
    if (story && role && (changesSubtype || name !== role.name) &&
        role.storyDefault === role.appearance && appearance === role.appearance) {
      appearance = storyAppearance(assetType, name, state.plan.screenplay.settings, role.stage);
      role.storyDefault = appearance;
    }
    const changesRole = role && (changesSubtype || name !== role.name || appearance !== role.appearance || kind !== (role.kind || 'person') ||
      (selected !== undefined && selected !== (role.referenceShotId || '')));
    if (state.plan.shots.some(shot => {
      const bound = role && shot.characters.includes(roleId);
      return (Boolean(bound) !== wanted.has(shot.id) || (bound && changesRole)) && shotLocked(state, shot.id);
    })) throw error('关联首帧或视频正在生成或待核实，请稍后修改资产或绑定');
    if (body.replaceRoleId !== undefined) {
      const sourceId = body.replaceRoleId;
      if (!role?.replacementPending || !role.replacement || !['person','product'].includes(kind) ||
          kind !== (role.kind || 'person') || typeof sourceId !== 'string' || !sourceId || sourceId === roleId) {
        throw error('请为待确认的替换资产选择原人物或商品', 422);
      }
      const original = editableRole(state, sourceId);
      if (original.replacement || (original.kind || 'person') !== kind) throw error('只能选择同类型的原资产', 422);
      const bound = state.plan.shots.filter(s => s.characters.includes(sourceId));
      if (!bound.length || wanted.size !== shotIds.length || bound.length !== wanted.size || bound.some(s => !wanted.has(s.id))) {
        throw error('原资产关联镜头已变化，请刷新后重新选择');
      }
      if (roleUsedByFrames(state, sourceId) || roleUsedByFrames(state, roleId) ||
          state.plan.shots.some(s => (wanted.has(s.id) || s.characters.includes(roleId)) && shotLocked(state, s.id))) {
        throw error('关联首帧或视频正在生成或待核实，暂时无法替换资产');
      }
      role.aliases = [...new Set([...(role.aliases || []), original.name, ...(original.aliases || [])].filter(Boolean))];
      // Keep the old asset and its versions. Only change production bindings.
      for (const shot of bound) {
        shot.characters = [...new Set(shot.characters.map(id => id === sourceId ? roleId : id))];
      }
    }
    if (!role) {
      if (state.plan.characters.length >= 120) throw error('单个项目最多支持 120 个资产', 422);
      const prefix = { person: 'role_', product: 'prod_', scene: 'scene_', prop: 'prop_' }[kind];
      roleId = prefix + crypto.randomUUID().slice(0, 8);
      state.plan.characters.push({ id: roleId, name, appearance, kind });
    } else if (changesSubtype || name !== role.name || appearance !== role.appearance || kind !== (role.kind || 'person')) {
      if (story && name !== role.name) role.storyOriginalName ||= role.name;
      Object.assign(role, { name, appearance, kind });
      const current = state.assets.role[roleId];
      // An uploaded final image remains the visual authority when editing its
      // label or material notes. A different asset kind needs a new lock.
      const preserveUpload = (body.replaceRoleId || (story && !changesSubtype)) && current?.confirmed && current.input.uploaded;
      if (!preserveUpload) {
        role.assetRevision = (role.assetRevision || 0) + 1;
        clearSelection(state.id, roleId);
      }
    }
    for (const shot of state.plan.shots) {
      if (!wanted.has(shot.id)) shot.characters = shot.characters.filter(id => id !== roleId);
      else if (!shot.characters.includes(roleId)) shot.characters.push(roleId);
    }
    const item = role || state.plan.characters.find(r => r.id === roleId);
    if (story) {
      if (!item.storyKey) item.storyManual = true;
      item.assetType = assetType;
      if (kind === 'product') item.textOnly = false;
      linkStoryFaces(state.plan.characters);
    }
    if (item.replacementPending && state.plan.shots.some(s => s.characters.includes(roleId))) {
      delete item.replacementPending;
      delete item.replacementReason;
    }
    if (selected !== undefined) item.referenceShotId = selected;
    if (!item.referenceShotId || !state.plan.shots.some(s => s.id === item.referenceShotId && s.characters.includes(roleId))) {
      delete item.referenceShotId;
    }
    savePlan(state);
    return roleId;
  }
  // Recheck the selection and asset revision after asynchronous image decoding.
  function referenceVersion(state, roleId) {
    const role = editableRole(state, roleId);
    if (roleUsedByFrames(state, roleId)) throw error('关联首帧或视频正在生成或待核实，暂时无法替换参考图');
    return JSON.stringify([role.assetRevision || 0, state.assets.role[roleId]?.id, state.versions.role[roleId]?.at(-1)?.id,
      state.plan.screenplay?.version, role.textOnly, role.name, role.appearance]);
  }
  function recordReference(state, roleId, taskId, imageHash) {
    const role = editableRole(state, roleId);
    // Freeze inferred IDs on the first asset write, even for an old project.
    if (state.plan.delivery) savePlan(state);
    const taskInput = {
      prompt: role.appearance, name: role.name, assetKind: role.kind || 'person', assetRevision: role.assetRevision || 0,
      roleId, style: state.style, styleName: styles.find(s => s.id === state.style)?.name || state.style,
      modelId: 'uploaded-subject', model: role.kind === 'product' ? '用户实拍商品图' : '用户上传参考图',
      uploaded: true, imageHash,
    };
    clearSelection(state.id, roleId);
    sql.prepare('INSERT INTO tasks(id,project,kind,slot,status,request_key,input,confirmed) VALUES (?,?,?,?,?,?,?,1)')
      .run(taskId, state.id, 'role', roleId, 'completed', 'upload-' + taskId, JSON.stringify(taskInput));
    return { taskId, roleId, project: project(state.id) };
  }
  function generationList(kind, body) {
    const catalog = activeCatalog();
    return kind !== 'video' ? catalog.image : body.segment === true ? catalog.segments || [] : catalog.video;
  }
  function pickModel(kind, body, list = generationList(kind, body)) {
    const chosen = body.model === undefined ? list[0] : list.find(item => item.id === body.model);
    if (!chosen) throw error('所选模型不可用，请刷新后重新选择', 422);
    let resolution = null;
    if (kind === 'video') {
      const resolutions = chosen.resolutions?.length ? chosen.resolutions : ['720p', '1080p'];
      resolution = body.resolution === undefined ? resolutions[0] : body.resolution;
      if (!resolutions.includes(resolution)) throw error('所选清晰度不受该模型支持', 422);
    }
    return {
      modelId: chosen.id,
      model: chosen.name,
      resolution,
      real: Boolean(chosen.real),
      ...(kind === 'video' && Array.isArray(chosen.allowedSeconds) ? { allowedSeconds: chosen.allowedSeconds } : {}),
    };
  }
  function videoRule(model, ratio, resolution) {
    const values=modelSeconds(model,ratio,resolution).filter(s=>s>=1 && s<=600);
    if(!values.length)throw error('所选视频模型未提供当前画幅、分辨率下的可用时长，请更换模型或规格',422);
    return {mode:'options',values,min:values[0],max:values.at(-1),step:1};
  }
  function resolveVideoFrame(state, shot, body) {
    const requested = body.frameSource === undefined ? 'generated' : body.frameSource;
    if (!['auto', 'generated', 'original', 'asset'].includes(requested)) throw error('请选择有效的视频起始画面', 422);
    if (body.frameShotId && requested !== 'generated') throw error('只有复用分镜首帧时可指定其他镜号', 422);
    if (body.assetId && requested !== 'asset') throw error('只有复用资产图时可指定资产', 422);
    const donor = body.frameShotId || shot.id;
    if (!state.plan.shots.some(s => s.id === donor)) throw error('请选择本项目的分镜首帧', 422);
    for (const slot of new Set([shot.id, donor])) {
      if (state.versions.frame[slot]?.some(v => ['queued', 'running', 'needs_review', 'result_error'].includes(v.status))) {
        throw error('S' + slot + ' 首帧正在生成或有待核实的任务，请先检查首帧记录');
      }
    }
    const frame = state.assets.frame[donor];
    if (requested === 'generated' || (requested === 'auto' && frame?.confirmed)) {
      const selected = requireConfirmed(frame, '请先确认该段生成的首帧');
      return { frameSource: 'generated', firstFrameTask: selected.id, ...(donor === shot.id ? {} : { frameShotId: donor }) };
    }
    const safeOriginal = canReuseSource(state.plan, shot);
    if (requested === 'original' && !safeOriginal) throw error('该镜头已替换人物或商品，请改用新资产图或制作首帧',422);
    if (requested === 'original' || (requested === 'auto' && state.hasSource && safeOriginal)) {
      return { frameSource: 'original' };
    }
    let assetId = body.assetId;
    if (requested === 'auto') {
      const ready = shot.characters.filter(id => state.assets.role[id]?.confirmed);
      if (ready.length > 1) throw error('本镜关联了多张可用的资产图，请指定一张作为起始画面');
      if (!ready.length) throw error('本镜暂无可用画面，请先上传资产图或生成首帧');
      assetId = ready[0];
    }
    if (typeof assetId !== 'string' || !shot.characters.includes(assetId)) throw error('请选择关联到本镜头的资产图', 422);
    const selected = requireConfirmed(state.assets.role[assetId], '请先确认所选资产图');
    return { frameSource: 'asset', assetId, firstFrameTask: selected.id };
  }
  function prepare(id, kind, slot, body, enqueuing = false) {
    if (kind === 'director') throw error('请从分段交付发起导演稿任务', 422);
    if (['analysis','film'].includes(kind) && slot !== 'main') throw error('分析与成片只能使用项目主任务', 422);
    const state = project(id);
    if (['role','frame','video','film'].includes(kind) && sql.prepare("SELECT 1 FROM tasks WHERE project=? AND kind=? AND slot=? " +
        "AND status IN ('needs_review','result_error') LIMIT 1").get(id, kind, String(slot))) {
      throw error('该位置已有待核实的生成记录，请先核对原任务', 409);
    }
    if (kind === 'analysis') {
      if (state.plan) throw error('此项目已完成拉片');
      const previous = latest(id, 'analysis', slot);
      if (previous && ['needs_review', 'result_error'].includes(previous.status)) throw error('原分析已有发送记录或结果，请先核对原回执，禁止重复提交');
      const automatic = body?.automatic === true;
      if (body.workflow!==undefined && (!automatic || !['analysis','adapt','replicate'].includes(body.workflow))) {
        throw error('请选择有效的视频创作流程',422);
      }
      const delivery = automatic ? { automatic,
        ...(body.workflow==='analysis' && body.storyWorkflow===true ? {storyWorkflow:true} : {}),
        ...(body.workflow ? {workflow:body.workflow}:{}), goal:Number(body.goal ?? 30), limit:Number(body.limit ?? 60),
        language: ['auto','zh','en','ja'].includes(body.language) ? body.language : 'auto' } : {};
      // Older clients and jobs have no depth setting. They never opt in to extra paid phases.
      if (delivery.storyWorkflow && body.depth !== undefined && body.analysisModel !== 'mock-local') {
        if (!['basic','standard','professional'].includes(body.depth)) throw error('请选择有效的拉片深度',422);
        delivery.depth=body.depth;
      }
      if (automatic && (!(delivery.goal >= 1 && delivery.goal <= 600) || !(delivery.limit >= 1 && delivery.limit <= 600))) {
        throw error('参考时长和模型上限均需在 1–600 秒内', 422);
      }
      if (body.production && (delivery.workflow==='replicate' || (delivery.workflow==='adapt' && body.production.segment===true))) {
        // Use only model capabilities from the server's catalog, not client limits.
        const segment=body.production.segment===true;
        const image=segment || body.production.reuseFrames===true ? null : pickModel('role',{model:body.production.image});
        const options={segment,model:body.production.video,resolution:body.production.resolution};
        const videos=generationList('video',options);
        if(segment && !options.model)throw error('请先选择视频模型',422);
        const video=pickModel('video',options,videos);
        delivery.production={...(image ? {image:image.modelId} : {reuseFrames:true}),video:video.modelId,resolution:video.resolution,
          ...(segment ? {segment:true} : {}), allowedSeconds:!segment && video.real ? video.allowedSeconds : []};
        if(segment && video.real){
          const rule=videoRule(videos.find(m=>m.id===video.modelId),state.aspectRatio,video.resolution);
          delivery.production.durationRule=rule;
          delivery.limit=rule.max;
          delivery.goal=Math.min(rule.max,Math.max(rule.min,delivery.goal));
        }
      }
      if (automatic && !state.hasSource) throw error('自动拉片需要原片', 422);
      if (automatic && !body.analysisModel?.trim?.()) throw error('请选择分析模式',422);
      const requestedModel = typeof body?.analysisModel === 'string' ? body.analysisModel.trim() : '';
      if (requestedModel) {
        if (requestedModel === 'mock-local') {
          if (delivery.workflow==='adapt') throw error('改编精修需要支持音画分析的模型',422);
          if (delivery.workflow==='replicate' && readDirector(body).replacements?.length) throw error('替换人物或商品需要支持音画分析的模型',422);
          if (automatic && body.director?.strategy==='audit') throw error('仅审校需要已有的交付稿，请从分段交付发起',422);
          return {
            ...delivery, mode: 'mock',
            modelId: 'mock-local',
            model: automatic ? '本机镜头检测与原声转录' : '本地模拟拆解（演示用）',
            fixture: 'rainy-letter-v1',
            source: state.source,
          };
        }
        const textCatalog = activeCatalog().text || [];
        const matched = textCatalog.find(item => item.id === requestedModel && item.real);
        if (!matched) throw error(`所选文本模型「${requestedModel}」不可用，请刷新后重新选择`, 422);
        // A workflow switch may leave old form values on the client. Never
        // persist or forward reference pixels or schedule audit in analysis.
        const director=automatic && delivery.workflow!=='analysis' ? readDirector(body) : undefined;
        if (director?.replacements?.some(row=>row.sourceRoleId)) throw error('请在完成拉片后选择已有资产',422);
        if (director?.strategy==='audit') throw error('仅审校需要已有的交付稿，请从分段交付发起',422);
        return {
          ...delivery, ...(automatic ? { pipeline: 4, directorRevision: 2, director } : {}), mode: 'website-text',
          modelId: matched.id,
          model: matched.name || matched.id,
          real: true,
          source: state.source,
        };
      }
      const selected = analysisProvider?.snapshot() || { mode: 'mock', model: '本地 Gemini 模拟响应', fixture: 'rainy-letter-v1' };
      const expected = body.expectedAnalysis;
      if ((selected.mode === 'real' && !expected) || (expected && (expected.mode !== selected.mode ||
        selected.mode === 'real' && (expected.channelId !== selected.channelId || expected.model !== selected.model)))) {
        throw error('后台分析设置已变化，请刷新后确认当前渠道与模型再提交');
      }
      return { ...selected, source: state.source };
    }
    if (!state.plan) throw error('请先完成拉片分析');
    if (directorBusy(id)) throw error('导演稿正在生成，请完成后再制作素材或合成');
    if (unresolved(state.film)) throw error('成片正在合成或待核实，请稍后再试');
    assertAssetStage(state);
    if (state.plan.screenplay) {
      if (kind === 'frame' || (['video','film'].includes(kind) && body.segment !== true)) throw error('请按剧情分段制作视频',422);
      if (kind === 'film' && state.segments.some(p => !p.directionReady)) throw error('请先完成全部分段导演稿',409);
    }
    if (kind === 'film') assertRenderIdle(id);
    if (kind === 'film' && body.segment === true) {
      if (!state.segments.length) throw error('请先完成剧情分段');
      const clips = state.segments.map(part => {
        if (state.versions.video[part.id]?.some(unresolved)) throw error('请先处理待核实或生成中的剧情段');
        const video = requireConfirmed(state.assets.video[part.id], '请先确认全部分段视频');
        if (!video.input.segment || video.input.signature !== part.signature) throw error('剧情段已更新，请重新生成');
        return video.id;
      });
      const timeline = state.segments.map(({id, start, end, target, directionCaptions}) => ({
        id, start, end, target, ...(directionCaptions ? {directionCaptions} : {}),
      }));
      const audioMode = audioModes.some(m => m.id === body.audioMode) ? body.audioMode : state.audioMode;
      return { segment:true, clips, timeline, audioMode, captionDependency:filmDependency(state.plan.shots,state.plan.screenplay,timeline),
        duration:Number(timeline.reduce((sum, p) => sum + p.target, 0).toFixed(3)),
        style:state.style, aspectRatio:state.aspectRatio, model:'本地 FFmpeg 合成' };
    }
    if (kind === 'film') {
      const clips = state.plan.shots.map(shot => requireConfirmed(state.assets.video[shot.id], '请先确认全部分镜视频'));
      const audioMode = body?.audioMode && audioModes.some(m => m.id === body.audioMode) ? body.audioMode : state.audioMode;
      return { clips: clips.map(clip => clip.id), duration: state.plan.duration, style: state.style, captionDependency:filmDependency(state.plan.shots,state.plan.screenplay),
        aspectRatio: state.aspectRatio, audioMode, model: '本地 FFmpeg 合成' };
    }
    const current = state.assets[kind]?.[slot];
    if (kind === 'video' || kind === 'frame') {
      const pending = state.plan.characters?.find(role => role.replacementPending);
      if (pending) throw error(pending.replacementReason,422);
    }
    if (current && ['queued', 'running'].includes(current.status)) throw error('该素材的任务正在处理');
    if (slotInFlight(id, kind, slot).length) throw error('该素材还有候选正在生成，请等待完成后再抽卡');
    const style = styles.find(item => item.id === state.style);
    if (kind === 'video' && body.segment === true) {
      const part = state.segments.find(p => p.id === slot);
      if (!part || part.signature !== body.signature) throw error('分段导演稿或资产已更新，请刷新核对', 409);
      if ((body.count ?? 1) !== 1) throw error('每段仅提交一条视频', 422);
      if (state.versions.video[slot]?.some(unresolved) || unresolved(state.film)) throw error('该段视频或成片仍在处理，请先核实');
      if (slotInFlight(id, 'director', 'main').length) throw error('导演稿正在更新，请稍后生成');
      const list = generationList(kind, body);
      if (!body.model) throw error('请选择分段视频模型', 422);
      const picked = pickModel(kind, body, list);
      const model = list.find(m => m.id === picked.modelId);
      const problem = segmentProblem(part, model, state.aspectRatio, picked.resolution);
      if (problem) throw error(problem, 422);
      if (picked.real && body.expectedCost !== undefined && (!Number.isFinite(body.expectedCost) || body.expectedCost<0)) throw error('分段报价无效，请重新核对',422);
      if (!picked.real && !state.hasSource) throw error('本地预演需要原片', 422);
      return { ...part, ...picked, segment:true, aspectRatio:state.aspectRatio, duration:segmentSeconds(part, model,state.aspectRatio,picked.resolution),
        ...(picked.real && body.expectedCost !== undefined ? {expectedCost:body.expectedCost} : {}),
        omniReference:Boolean(model.omniReference) };
    }
    let prompt = body.prompt;
    const maxPrompt = kind === 'role' ? 4800 : 24000;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > maxPrompt) throw error('请填写 ' + maxPrompt + ' 字以内的提示词', 422);
    prompt = prompt.trim();
    const picked = pickModel(kind, body);
    if (kind === 'role') {
      const role = editableRole(state, slot);
      if (state.plan.screenplay?.confirmed && role.textOnly) throw error('请先将该资产切换为使用图片');
      const [hit] = bannedHits(state.plan.screenplay?.settings?.banned, role.name + '｜' + prompt);
      if (hit) throw error('请先在资产制作中替换禁词「' + hit + '」',422);
      const parent = role.faceFrom && state.plan.characters.find(r => r.id === role.faceFrom);
      const portrait = parent && state.assets.role[parent.id];
      if (role.faceFrom && (!parent || parent.identityId !== role.identityId || parent.textOnly ||
        !portrait?.confirmed || portrait.outdated)) throw error('请先锁定「' + (parent?.name || '上一阶段') + '」的人物图，再生成当前造型');
      const changed = prompt !== role.appearance;
      if (roleUsedByFrames(state, slot) || (changed && state.plan.shots.some(s => s.characters.includes(slot) && shotLocked(state, s.id)))) {
        throw error('关联首帧或视频正在生成或待核实，请稍后再制作该资产');
      }
      const assetRevision = (role.assetRevision || 0) + Number(changed);
      // Quotes must not change the saved description or invalidate the active image.
      if (enqueuing && changed) {
        Object.assign(role, { appearance: prompt, assetRevision });
        clearSelection(id, slot);
      }
      if (enqueuing && (changed || state.plan.delivery)) savePlan(state);
      const referenceTask = portrait?.id || (!changed && current?.confirmed && current.input.uploaded ? current.id : null);
      const sourceShots = referenceTask || !state.hasSource ? [] :
        matchingSources(state.plan, slot).slice(0, picked.real ? 2 : 1).map(s => s.id);
      return { prompt, roleId: slot, name: role.name, assetKind: role.kind || 'person', assetRevision,
        ...(parent ? { referenceRoleId: parent.id } : {}), ...(role.assetType ? { assetType: role.assetType } : {}),
        aspectRatio: state.aspectRatio, referenceShotId: role.referenceShotId || '', sourceShots,
        ...(referenceTask ? { referenceTask } : {}), style: style.id, styleName: style.name, ...picked };
    }
    const shot = state.plan.shots.find(shot => shot.id === slot);
    if (!shot) throw error('片段不存在', 404);
    const dependency = shotDependency(shot, kind, new Map(state.plan.characters.map(c => [c.id, c])));
    if (kind === 'frame') {
      if (frameUsedByVideo(state, slot)) throw error('引用该首帧的视频正在生成或待核实，请稍后再制作');
      if (enqueuing && prompt !== shot.framePrompt) {
        const nextShots = state.plan.shots.map(s => (s.id === slot ? { ...s, framePrompt: prompt } : s));
        sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({ ...state.plan, shots: nextShots }), id);
      }
      const allowPartialAssets = body.allowPartialAssets === true;
      const roles = [];
      const linkedAssets = shot.characters.map(roleId => {
        const role = editableRole(state, roleId);
        const info = { name: role.name, kind: role.kind || 'person', appearance: role.appearance };
        if (!allowPartialAssets || state.assets.role[roleId]?.confirmed) {
          const asset = requireConfirmed(state.assets.role[roleId], '请先确认资产图「' + role.name + '」');
          roles.push({ slot: roleId, taskId: asset.id, ...info });
        }
        return info;
      });
      return { prompt, roles, shotDependency: dependency, aspectRatio:state.aspectRatio,
        ...(allowPartialAssets ? { allowPartialAssets, linkedAssets } : {}),
        style: style.id, styleName: style.name, ...picked, crop: shot.crop,
        roleCrop: shot.id === '01' ? { left: 100, top: 400, width: 400, height: 320 } : null,
        original: canReuseSource(state.plan, shot) ? shot.id : null };
    }
    if (kind === 'video') {
      if (enqueuing && prompt !== shot.videoPrompt) {
        const nextShots = state.plan.shots.map(s => (s.id === slot ? { ...s, videoPrompt: prompt } : s));
        sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({ ...state.plan, shots: nextShots }), id);
      }
      const source = resolveVideoFrame(state, shot, body);
      // Validate the exact file before quote/enqueue. Re-check at dispatch
      // without re-running auto-selection if the file disappeared.
      videoFrameFile({ sql, root, error }, { project: id, slot }, source);
      const cam = body.camera === undefined ? cameraMovements[0] : cameraMovements.find(item => item.id === body.camera);
      if (!cam) throw error('所选运镜方式不受支持', 422);
      const explicitDur = Number(body.duration) > 0
        ? Number(body.duration)
        : (Number(shot.targetDuration) > 0 ? Number(shot.targetDuration) : null);
      const rawDur = explicitDur ?? (shot.end - shot.start);
      const duration = picked.real && Array.isArray(picked.allowedSeconds) && picked.allowedSeconds.length
        ? snapDurationToAllowed(rawDur, picked.allowedSeconds)
        : rawDur;
      const linkedAssets = shot.characters.map(roleId => {
        const { name, kind, appearance } = editableRole(state, roleId);
        return { name, kind, appearance };
      });
      return { prompt, linkedAssets, ...source, style: style.id, styleName: style.name, shotDependency:dependency, aspectRatio:state.aspectRatio,
        duration, camera: cam.id, cameraName: cam.name, ...picked };
    }
    throw error('无效的步骤', 422);
  }
  // Returns every task id created (or already created) for this logical request. One request may produce
  // several candidates; each candidate stores its own request key so a retried request never duplicates work.
  function enqueueBatch(id, kind, slot, body) {
    if (kind === 'director') throw error('请从分段交付发起导演稿任务', 422);
    if (['analysis','film'].includes(kind) && slot !== 'main') throw error('分析与成片只能使用项目主任务', 422);
    return sql.transaction(() => {
      project(id);
      const key = body.requestKey;
      if (typeof key !== 'string' || !/^[\w-]{16,90}$/.test(key)) throw error('缺少有效的操作编号', 422);
      if (kind==='analysis' && body.workflow!==undefined) {
        const prior=latest(id,kind,slot);
        if (prior && (JSON.parse(prior.input).workflow || 'adapt')!==body.workflow) {
          throw error('该原片已启动其他流程，请打开原任务查看进度',409);
        }
        if (prior && body.depth!==undefined && body.storyWorkflow===true && body.analysisModel!=='mock-local' &&
            JSON.parse(prior.input).depth!==body.depth) {
          throw error('该原片已启动拉片，请沿用原分析深度，避免重复计费',409);
        }
      }
      const batch = sql.prepare("SELECT * FROM tasks WHERE project=? AND (request_key=? OR request_key GLOB ?) ORDER BY rowid").all(id, key, key + '#*');
      if (batch.length) {
        if (batch.some(row => row.kind !== kind || row.slot !== String(slot))) throw error('操作编号已用于其他素材');
        return batch.map(row => row.id);
      }
      const running = slotInFlight(id, kind, slot);
      if (running.length) return running;
      const previous = latest(id, kind, slot);
      if (kind === 'analysis' && previous?.status === 'completed') return [previous.id];
      if (kind === 'film' && previous?.status === 'completed' && !body?.force) {
        const prevInput = JSON.parse(previous.input || '{}');
        const state = project(id);
        if (!!prevInput.segment === (body?.segment === true) && !state.film?.outdated &&
          (!body?.audioMode || prevInput.audioMode === body.audioMode)) return [previous.id];
      }
      const generation = ['role', 'frame', 'video'].includes(kind);
      const list = generation ? generationList(kind, body) : [];
      const allowed = generation ? list.find(item => item.id === (body.model ?? list[0]?.id))?.counts || [1] : [1];
      const count = body.count === undefined ? 1 : body.count;
      if (!Number.isInteger(count) || !allowed.includes(count)) throw error('生成数量不受所选模型支持', 422);
      const input = prepare(id, kind, slot, body, true);
      if (kind === 'film') sql.prepare('UPDATE projects SET audio_mode=? WHERE id=?').run(input.audioMode, id);
      if (input.automatic && previous?.status === 'failed' && JSON.parse(previous.input).automatic) {
        const old = JSON.parse(previous.input);
        if (JSON.stringify(old.production) !== JSON.stringify(input.production) || old.modelId !== input.modelId || old.goal !== input.goal || old.limit !== input.limit || old.language !== input.language ||
            (body.depth !== undefined && old.depth !== input.depth) ||
            ((body.director !== undefined || Object.keys(body).some(k=>/^director\d+$/.test(k))) &&
              JSON.stringify(old.director) !== JSON.stringify(input.director))) {
          throw error('恢复任务必须沿用原分析设置，避免重新扣费',409);
        }
        sql.prepare("UPDATE tasks SET status='queued',error=NULL WHERE id=?").run(previous.id);
        return [previous.id];
      }
      const existingVersions = generation ? sql.prepare('SELECT count(1) AS n FROM tasks WHERE project=? AND kind=? AND slot=?').get(id, kind, String(slot)).n : 0;
      const ids = [];
      for (let index = 0; index < count; index++) {
        const taskId = crypto.randomUUID();
        const taskInput = generation ? { ...input, variant: existingVersions + index, batchKey: key, batchSize: count } : input;
        sql.prepare('INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES (?,?,?,?,?,?,?)')
          .run(taskId, id, kind, String(slot), 'queued', index === 0 ? key : key + '#' + (index + 1), JSON.stringify(taskInput));
        ids.push(taskId);
      }
      return ids;
    }).immediate();
  }
  function enqueue(id, kind, slot, body) {
    return enqueueBatch(id, kind, slot, body)[0];
  }
  // Preview and explicit application both use the persisted master draft.
  // The profile is reversible. No new delivery, image or video task is created.
  function fitSegments(id, body={}, authorize) {
    return sql.transaction(()=>{
      const state=project(id);
      if(!state.segments.length)throw error('请先完成剧情分段',422);
      assertAssetStage(state);
      const reset=body.restore===true;
      const model=activeCatalog().segments?.find(m=>m.id===body.model);
      if(!reset && !model)throw error('请选择可用的视频模型',422);
      const plan={...state.plan};
      delete plan.segmentFit;
      if(!reset){
        if(model.real)authorize?.(model.id);
        let rule;
        if(model.real)rule=videoRule(model,state.aspectRatio,body.resolution);
        else {
          if(model.id!=='local-segment-preview'||!Number.isSafeInteger(body.maxSeconds)||body.maxSeconds<1||body.maxSeconds>600) {
            throw error('本机试算上限为 1 到 600 秒',422);
          }
          rule={mode:'range',min:1,max:body.maxSeconds,step:1,preview:true};
        }
        plan.segmentFit={model:model.id,resolution:body.resolution,rule};
      }
      const doc=JSON.parse(deliveryBody.get(id,plan.screenplay ? 1 : plan.deliveryVersion).body);
      const next=buildSegmentPlan(plan,doc,state.assets,{hasSource:state.hasSource,
        styleName:state.style==='original'?undefined:styles.find(style=>style.id===state.style)?.name});
      const summary=next.map(p=>{
        const replan = !plan.screenplay && !reset && model?.real && p.durationProblem && !p.piece &&
          directorRetryTarget(doc,doc.parts[p.parentIndex],plan.segmentFit.rule);
        return {parent:p.parentIndex,title:plan.screenplay ? p.title : doc.parts[p.parentIndex].title,seconds:replan||p.target,
        first:p.shotIds[0],last:p.shotIds.at(-1),images:new Set(p.references.map(r=>r.number).filter(Boolean)).size,
        billed:!reset && model.real ? segmentSeconds(replan ? {...p,target:replan}:p,model,state.aspectRatio,body.resolution):p.target,
        rewrite:!!replan,
        problem:p.fitIssue || (!reset && segmentProblem(replan ? {...p,target:replan,durationProblem:'',qualityProblem:''}:p,model,state.aspectRatio,body.resolution)) || ''};
      });
      const token=crypto.createHash('sha256').update(JSON.stringify([id,plan.deliveryVersion,state.plan.segmentFit,
        plan.segmentFit,state.segments.map(p=>p.signature),next.map(p=>p.signature),summary])).digest('hex');
      if(!body.apply)return {token,parts:summary,original:doc.parts.length};
      if(body.token!==token)throw error('稿件、资产或模型规格已更新，请重新试算');
      const blocked=new Set(summary.filter(p=>p.problem).map(p=>p.parent));
      if(!reset && blocked.size){
        if(body.partial!==true || !summary.some((p,i)=>!blocked.has(p.parent) && (p.rewrite || next[i].piece))){
          throw error('仍有无法匹配的段，请调整后再应用');
        }
        // If even one subclip fails, keep its entire parent uncut.
        plan.segmentFit.skip=[...blocked];
      }
      if(directorBusy(id) || unresolved(state.film) || Object.values(state.versions.video).some(list=>list.some(unresolved))) {
        throw error('当前仍有视频或导演稿任务待处理，请结束后再调整');
      }
      savePlan({id,plan});
      return project(id);
    }).immediate();
  }
  function directorStatus(id, taskId) {
    const row = sql.prepare("SELECT id,status,error,json_remove(input,'$.director') AS input, " +
      "json_extract(input,'$.director.strategy') AS strategy,json_extract(input,'$.director.quality') AS quality,json_extract(input,'$.director.auditAfter') AS auditAfter " +
      "FROM tasks WHERE project=? AND kind='director' AND (? IS NULL OR id=?) ORDER BY rowid DESC LIMIT 1")
      .get(id, taskId ?? null, taskId ?? null);
    if (!row) return { status: 'idle' };
    row.input = JSON.parse(row.input);
    presentTask?.(row);
    const { version, index, modelId, progressMessage, progressPercent } = row.input;
    return { id:row.id, status:row.status, error:row.error, version, index, modelId, progressMessage, progressPercent,
      ...(row.status==='result_error'&&rejectedBeforePlanning(sql,row.id,activeCatalog().text)?{initialRefusal:true}:{}),
      ...(row.quality?{quality:true}:{}),...(row.strategy?{strategy:row.strategy}:{}),...(row.auditAfter?{auditAfter:true}:{}) };
  }
  function directorBusy(id) {
    return slotInFlight(id, 'director', 'main').length > 0;
  }
  // Only the explicit post-analysis workflow may change production assets.
  // Use the saved bindings and server-side model capabilities, never user
  // supplied shot ranges, prices, image URLs or duration limits.
  function directorCreation(id, request, director, doc, authorizeModel) {
    const {workflow,production,index}=request;
    const changes=director.replacements || [];
    if (workflow===undefined) {
      if (changes.length || production!==undefined) throw error('请从拉片结果选择复刻或改编',422);
      return {};
    }
    if (!['adapt','replicate'].includes(workflow) || index!==undefined ||
        (director.strategy && director.strategy!=='compose')) throw error('请选择全片复刻或改编',422);
    const state=project(id);
    if (!state.plan?.delivery || !state.plan.shots?.length) throw error('请先完成拉片分析');
    if (unresolved(state.film) || Object.values(state.versions.video).some(list=>list.some(unresolved))) {
      throw error('当前仍有视频或成片任务待处理，请先核实');
    }
    const protectedShots=new Set(doc.parts.filter(p=>p.locked).flatMap(p=>doc.shots.slice(p.first-1,p.last).map(s=>s.id)));
    const snapshot=changes.map(row=>{
      const roleId=row.sourceRoleId;
      if (!roleId) throw error('请从拉片结果选择要替换的人物或商品',422);
      const role=editableRole(state,roleId);
      if ((role.kind || 'person')!==row.kind || role.replacementPending ||
          (row.from && row.from!==role.name.replace(/\s+/gu,' ').trim())) throw error('所选原片资产与当前项目不一致，请重新选择',422);
      const shots=state.plan.shots.filter(s=>s.characters.includes(roleId));
      if (!shots.length) throw error('所选原片资产尚未关联分镜',422);
      row.from=role.name;
      row.shotIds=[...new Set(shots.flatMap(s=>s.productionSourceIds || [s.id.replace(/_\d+$/,'')]))];
      if (roleUsedByFrames(state,roleId) || shots.some(s=>shotLocked(state,s.id)) ||
          row.shotIds.some(shot=>protectedShots.has(shot))) throw error('所选资产关联镜头已锁定，请检查后再替换');
      return [role, row.shotIds, state.assets.role[roleId]?.id];
    });
    const result={workflow};
    if (production!==undefined) {
      if (production?.segment!==true || !production.video) throw error('请选择分段视频模型',422);
      const options={segment:true,model:production.video,resolution:production.resolution};
      const models=generationList('video',options);
      const picked=pickModel('video',options,models);
      const model=models.find(m=>m.id===picked.modelId);
      result.production={segment:true,video:picked.modelId,resolution:picked.resolution};
      if (picked.real) {
        authorizeModel(picked.modelId);
        result.production.durationRule=videoRule(model,state.aspectRatio,picked.resolution);
      } else if (picked.modelId!=='local-segment-preview') throw error('请选择可用的视频模型',422);
    }
    result.creationVersion=crypto.createHash('sha256').update(JSON.stringify([state.aspectRatio,snapshot,result.production])).digest('hex');
    if (request.creationVersion && request.creationVersion!==result.creationVersion) throw error('资产或视频规格已变化，请刷新后重新提交');
    return result;
  }
  function enqueueDirector(id, body, authorizeModel) {
    const plan=project(id).plan;
    if (plan?.screenplay || plan?.storyWorkflow) throw error('请在分段导演稿与视频中编排定稿剧本',409);
    if (!body || typeof body !== 'object') throw error('请填写导演稿设置', 422);
    if (!authorizeModel) throw error('本地预览没有接入付费渠道', 422);
    return sql.transaction(() => {
      const resume = body.resume !== undefined;
      const previous = latest(id, 'director', 'main');
      if (resume) {
        if (!previous || previous.id !== body.resume || previous.status !== 'failed') {
          throw error('只能继续最近一次可恢复的导演稿任务');
        }
      } else {
        if (typeof body.requestKey !== 'string' || !/^[\w-]{16,90}$/.test(body.requestKey)) throw error('缺少有效的操作编号', 422);
        const existing = sql.prepare('SELECT kind,id FROM tasks WHERE project=? AND request_key=?').get(id, body.requestKey);
        if (existing) {
          if (existing.kind !== 'director') throw error('操作编号已用于其他素材');
          return directorStatus(id, existing.id);
        }
      }
      if (directorBusy(id) || slotInFlight(id, 'analysis', 'main').length) throw error('正在处理本项目，请完成后再提交');
      const blockers=sql.prepare("SELECT t.id FROM tasks t WHERE t.project=? AND t.kind IN ('analysis','director') " +
          "AND (t.status IN ('needs_review','result_error') OR EXISTS " +
          "(SELECT 1 FROM precision_steps s WHERE s.task=t.id AND s.status='sending'))").all(id);
      if (blockers.some(t=>!rejectedBeforePlanning(sql,t.id,activeCatalog().text))) {
        throw error('此前的模型请求需核对原回执，禁止重复提交');
      }
      const old = resume ? JSON.parse(previous.input) : null;
      const { version, index } = old || body;
      const current = sql.prepare('SELECT version,body FROM delivery_versions WHERE project=? ORDER BY version DESC LIMIT 1').get(id);
      if (!current || current.version !== version) throw error('交付版本已变化，请重新载入后再提交');
      const currentDoc=JSON.parse(current.body);
      const { parts, workflow } = currentDoc;
      if (!parts?.length || (index !== undefined && (!Number.isSafeInteger(index) || !parts[index]))) {
        throw error('所选分段不存在', 422);
      }
      if ((index === undefined ? parts : [parts[index]]).every(p => p.locked)) throw error('所选分段已锁定，请先解锁');
      const director=old?.director || directorSettings(body.director);
      const creation=directorCreation(id,old || body,director,currentDoc,authorizeModel);
      assertRenderIdle(id);
      const fit=creation.production ? {model:creation.production.video,rule:creation.production.durationRule} :
        parts.some(p=>p.durationProblem) ? project(id).plan?.segmentFit : undefined;
      const replan=old ? old.replan : fit?.rule?.mode==='options' ? fit : undefined;
      if ((index===undefined ? parts : [parts[index]]).every(p=>p.locked || (p.durationProblem && !directorRetryTarget(currentDoc,p,replan?.skip?.includes(parts.indexOf(p)) ? undefined : replan?.rule)))) {
        throw error('所选分段超出模型时长，请先调整切点或时长',422);
      }
      const strategy=(old?.director||body.director)?.strategy;
      if (!old && body.director?.adaptDialogue && (index!==undefined || !body.director.quality ||
          parts.some(p=>!p.sourceOnly || p.locked || p.durationProblem))) {
        throw error('仅在首次全片改编且所有分段均可写入时允许改编原声',422);
      }
      if(['audit','supplement'].includes(strategy) &&
         (workflow==='analysis'||(index===undefined?parts:[parts[index]]).some(p=>p.sourceOnly&&!p.locked))) {
        throw error('所选分段尚未生成导演稿，请先完成改编精修',422);
      }
      if(strategy==='remaining' && !(index===undefined?parts:[parts[index]]).some(p=>!p.locked && remainingShots(p).length)){
        throw error('没有需要重新生成的未锁定镜头',422);
      }
      const modelId = old?.modelId || (typeof body.analysisModel === 'string' && body.analysisModel.trim());
      const model = activeCatalog().text?.find(item => item.id === modelId && item.real);
      if (!model) throw error('请选择可用的分析模型', 422);
      authorizeModel(modelId);
      const taskId = resume ? previous.id : crypto.randomUUID();
      if (resume) {
        // Reuse the original immutable settings and precision_steps for billing and recovery.
        sql.prepare("UPDATE tasks SET status='queued',error=NULL,input=json_remove(input,'$.progressMessage','$.progressPercent') WHERE id=?").run(taskId);
      } else {
        const input = {
          automatic: true, pipeline: 4, directorRevision: 2, mode: 'website-text', modelId, model: model.name || modelId, real: true,
          version, index, director, ...creation, ...(creation.workflow ? {adaptationRevision:1} : {}),
          ...(strategy==='audit' && currentDoc.director?.quality?{reviewQuality:true}:{}), ...(replan?{replan}:{}),
        };
        if(input.reviewQuality)input.director.integrityRevision=3;
        sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES (?,?,'director','main','queued',?,?)")
          .run(taskId, id, body.requestKey, JSON.stringify(input));
      }
      return directorStatus(id, taskId);
    }).immediate();
  }
  return {
    sql, root, project, latest, enqueue, enqueueBatch, error, enqueueDirector, directorStatus, directorBusy, assertRenderIdle,
    fitSegments,
    prepare(...args) {
      const input = prepare(...args);
      delete input.director;
      return input;
    },
    configureAnalysis(provider) { analysisProvider = provider; },
    configureModels(provider) { modelProvider = provider; },
    create(name, preset = '', options = {}) {
      const id = crypto.randomUUID();
      const aspectRatio = aspectRatios.some(r => r.id === options.aspectRatio) ? options.aspectRatio : '9:16';
      const userId = Number(options.userId || 0);
      const orgId = options.orgId ? Number(options.orgId) : null;
      sql.prepare('INSERT INTO projects(id,name,preset,aspect_ratio,user_id,org_id) VALUES (?,?,?,?,?,?)')
        .run(id, name, preset || '', aspectRatio, userId, orgId);
      fs.mkdirSync(path.join(root, id), { recursive: true });
      return id;
    },
    createFromScript(body, options = {}) {
      const plan = parsePlainScriptToPlan(body?.scriptText, {
        title: body?.title,
        videoModel: options.videoModel || body?.videoModel,
        allowedSeconds: options.allowedSeconds || body?.allowedSeconds,
        minDuration: options.minDuration ?? body?.minDuration,
        maxDuration: options.maxDuration ?? body?.maxDuration,
        defaultDuration: options.defaultDuration ?? body?.defaultDuration,
      });
      const id = this.create(plan.title, '', { ...options, aspectRatio: body?.aspectRatio || options.aspectRatio });
      sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), id);
      const taskId = crypto.randomUUID();
      sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input,confirmed) VALUES (?,?,?,?,?,?,?,1)")
        .run(taskId, id, 'analysis', 'main', 'completed', 'script-import-' + id, JSON.stringify({
          mode: 'script',
          source: 'plain-script',
          videoModel: plan.videoModel || null,
          durationRule: plan.durationRule || null,
        }));
      return id;
    },
    setAspectRatio(id, ratio) {
      return sql.transaction(() => {
        const state = project(id);
        if (!aspectRatios.some(r => r.id === ratio)) throw error('请选择受支持的画幅比例（9:16 / 16:9 / 1:1）', 422);
        if (state.aspectRatio !== ratio && directorBusy(id)) throw error('正在生成导演稿，请稍后调整画幅');
        if (state.aspectRatio !== ratio) {
          assertRenderIdle(id);
          // Keep pre-upgrade task receipts read-only. Those renders all used
          // the then-locked project canvas, so one baseline covers the lot.
          if (state.plan && !state.plan.legacyAspectRatio &&
              sql.prepare("SELECT 1 FROM tasks WHERE project=? AND kind IN ('role','frame','video') " +
                "AND status='completed' AND json_extract(input,'$.aspectRatio') IS NULL LIMIT 1").get(id)) {
            state.plan.legacyAspectRatio = state.aspectRatio;
            savePlan(state);
          }
        }
        sql.prepare('UPDATE projects SET aspect_ratio=? WHERE id=?').run(ratio, id);
        return project(id);
      }).immediate();
    },
    setAudioMode(id, mode) {
      return sql.transaction(() => {
        const state = project(id);
        if (!audioModes.some(m => m.id === mode)) throw error('请选择受支持的音轨模式', 422);
        if (unresolved(state.film)) throw error('成片正在合成或待核实，请稍后修改音轨');
        sql.prepare('UPDATE projects SET audio_mode=? WHERE id=?').run(mode, id);
        return project(id);
      }).immediate();
    },
    addCharacter(id, body) {
      return sql.transaction(() => {
        saveRole(project(id), body);
        return project(id);
      }).immediate();
    },
    updateCharacter(id, roleId, body) {
      return sql.transaction(() => {
        saveRole(project(id), body, roleId);
        return project(id);
      }).immediate();
    },
    referenceVersion,
    editableRole,
    attachReference(id, roleId, { taskId, imageHash, version }) {
      return sql.transaction(() => {
        const state = project(id);
        const currentVersion = referenceVersion(state, roleId);
        const matching = imageHash && state.versions.role[roleId]?.find(v =>
          v.status === 'completed' && !v.outdated && v.input.uploaded && v.input.imageHash === imageHash &&
          fs.existsSync(path.join(root, id, v.id + '.png')));
        const role = state.plan.characters.find(r => r.id === roleId);
        if (matching?.confirmed && !role.textOnly) return { taskId: matching.id, roleId, project: state };
        if (version !== currentVersion) throw error('资产或参考图已更新，请刷新后再试');
        // Switch only after a successful decode and the concurrency check.
        // A damaged file must leave the existing text-only choice intact.
        if (state.plan.screenplay?.confirmed && role.textOnly) {
          role.textOnly = false;
          savePlan(state);
        }
        if (matching) {
          clearSelection(id, roleId);
          sql.prepare('UPDATE tasks SET confirmed=1 WHERE id=?').run(matching.id);
          return { taskId: matching.id, roleId, project: project(id) };
        }
        return recordReference(state, roleId, taskId, imageHash);
      }).immediate();
    },
    attachUploadedSubject(id, { name, appearance, shots }, { taskId = crypto.randomUUID(), imageHash } = {}) {
      return sql.transaction(() => {
        const state = project(id);
        const description = typeof appearance === 'string' && appearance.trim()
          ? appearance.trim() : (typeof name === 'string' ? name.trim() : '') + ' 实拍商品主体，保持原包装、材质与细节一致。';
        const roleId = saveRole(state, { name, appearance: description, shots, kind: 'product' });
        return recordReference(state, roleId, taskId, imageHash);
      }).immediate();
    },
    removeCharacter(id, roleId) {
      return sql.transaction(() => {
        const state = project(id);
        const role = editableRole(state, roleId);
        if (role.storyKey) throw error('请在剧情改编中移除剧本资产，或在资产制作中选择仅用文字');
        if (roleUsedByFrames(state, roleId) || state.plan.shots.some(shot =>
          shot.characters.includes(roleId) && shotLocked(state, shot.id))) {
          throw error('该资产已关联到制作中的首帧或视频，无法移除');
        }
        state.plan.characters = state.plan.characters.filter(c => c.id !== roleId);
        if (state.plan.screenplay?.confirmed) linkStoryFaces(state.plan.characters);
        for (const shot of state.plan.shots) shot.characters = shot.characters.filter(cid => cid !== roleId);
        clearSelection(id, roleId);
        savePlan(state);
        return project(id);
      }).immediate();
    },
    setShotCharacters(id, shotId, characterIds) {
      return sql.transaction(() => {
        const state = project(id);
        if (!state.plan) throw error('请先完成视频拉片分析');
        const shot = state.plan.shots.find(s => s.id === shotId);
        if (!shot) throw error('镜头不存在', 404);
        if (shotLocked(state, shotId)) throw error('首帧或视频正在生成或待核实，请稍后修改资产绑定');
        if (!Array.isArray(characterIds)) throw error('关联资产列表格式无效', 422);
        const validSet = new Set(state.plan.characters.map(c => c.id));
        const deduped = [...new Set(characterIds)].filter(cid => validSet.has(cid));
        for (const roleId of validSet) {
          if (shot.characters.includes(roleId) !== deduped.includes(roleId)) editableRole(state, roleId);
        }
        const nextPlan = {
          ...state.plan,
          shots: state.plan.shots.map(s => (s.id === shotId ? { ...s, characters: deduped } : s)),
        };
        sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(nextPlan), id);
        return project(id);
      }).immediate();
    },
    ...scriptWriter({sql, project, error, assertRenderIdle}),
    mergeShotsForDuration(id, { allowedSeconds, maxSeconds, videoModel } = {}) {
      return sql.transaction(() => {
        const state = project(id);
        if (state.plan?.screenplay || state.plan?.storyWorkflow) throw error('剧本保留原片镜头时码，请在分段视频中适配模型时长',409);
        if (!state.plan || !Array.isArray(state.plan.shots) || !state.plan.shots.length) throw error('请先完成视频拉片分析');
        assertRenderIdle(id);
        if (directorBusy(id)) throw error('导演稿正在生成，请稍后合并分镜');
        const groups = packShotsByDuration(state.plan.shots, allowedSeconds, maxSeconds);
        const mergedShots = groups.map(group => buildMergedShot(group, state.plan.characters, allowedSeconds));
        const nextPlan = {
          ...state.plan,
          ...(videoModel ? { videoModel } : {}),
          shots: mergedShots,
        };
        sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(nextPlan), id);
        return project(id);
      }).immediate();
    },
    mergeShotWithNext(id, shotId, { allowedSeconds } = {}) {
      return sql.transaction(() => {
        const state = project(id);
        if (!state.plan || !Array.isArray(state.plan.shots)) throw error('请先完成视频拉片分析');
        assertRenderIdle(id);
        if (directorBusy(id)) throw error('导演稿正在生成，请稍后合并分镜');
        const idx = state.plan.shots.findIndex(s => s.id === String(shotId));
        if (idx < 0 || idx >= state.plan.shots.length - 1) throw error('当前已是最后一个分镜，无法继续向后合并', 422);
        const merged = buildMergedShot([state.plan.shots[idx], state.plan.shots[idx + 1]], state.plan.characters, allowedSeconds);
        const nextShots = [
          ...state.plan.shots.slice(0, idx),
          merged,
          ...state.plan.shots.slice(idx + 2),
        ];
        sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({ ...state.plan, shots: nextShots }), id);
        return project(id);
      }).immediate();
    },
    setShotDuration(id, shotId, duration) {
      return sql.transaction(() => {
        const state = project(id);
        if (!state.plan || !Array.isArray(state.plan.shots)) throw error('请先完成视频拉片分析');
        const sec = Number(duration);
        if (!Number.isInteger(sec) || sec < 1 || sec > 60) throw error('视频时长须为 1–60 的整数秒', 422);
        const idx = state.plan.shots.findIndex(s => s.id === String(shotId));
        if (idx < 0) throw error('分镜不存在', 404);
        if (directorBusy(id) || shotLocked(state, String(shotId))) throw error('镜头正在生成或待核实，请稍后修改时长');
        const nextShots = state.plan.shots.map((s, i) => (i === idx ? { ...s, targetDuration: sec } : s));
        sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({ ...state.plan, shots: nextShots }), id);
        return project(id);
      }).immediate();
    },
    setStyle(id, style) {
      return sql.transaction(() => {
        const state = project(id);
        if (!styles.some(option => option.id === style)) throw error('请选择可用风格', 422);
        if (state.style !== style) {
          if (directorBusy(id)) throw error('导演稿正在生成，请稍后调整风格');
          assertRenderIdle(id);
        }
        sql.prepare('UPDATE projects SET style=? WHERE id=?').run(style, id);
        return project(id);
      }).immediate();
    },
    // Select one completed candidate as the slot's current asset. Only one version per slot stays selected.
    confirm(id, kind, slot, taskId) {
      return sql.transaction(() => {
        const state = project(id);
        assertAssetStage(state);
        if (!['role', 'frame', 'video'].includes(kind)) throw error('该步骤不支持选择版本', 422);
        const row = sql.prepare('SELECT * FROM tasks WHERE id=? AND project=? AND kind=? AND slot=?').get(taskId, id, kind, String(slot));
        if (!row || row.status !== 'completed') throw error('请选择已生成完成的版本');
        const list = state.versions[kind][slot];
        const asset = list?.find(v => v.id === row.id);
        if (!asset || asset.outdated) throw error({
          role:'资产描述已更改或资产已删除，不能选用旧图',
          frame:'提示词或资产已更新，不能选用旧首帧',
          video:'导演稿、首帧或资产已更新，不能选用旧视频',
        }[kind]);
        if (row.confirmed) return state;
        if (unresolved(state.film) || list.some(unresolved)) throw error('当前素材或成片正在生成或待核实，请稍后切换版本');
        if (kind === 'role') checkSegmentUse(state, String(slot));
        if ((kind === 'role' && roleUsedByFrames(state, String(slot))) ||
            (kind === 'frame' && frameUsedByVideo(state, String(slot)))) {
          throw error('关联首帧或视频正在生成或待核实，请稍后切换版本');
        }
        sql.prepare('UPDATE tasks SET confirmed=0 WHERE project=? AND kind=? AND slot=?').run(id, kind, String(slot));
        sql.prepare('UPDATE tasks SET confirmed=1 WHERE id=?').run(row.id);
        return project(id);
      }).immediate();
    },
  };
}
