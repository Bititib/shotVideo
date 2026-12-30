import { captionLines } from './story-captions.mjs';
import { createHash } from 'node:crypto';
import { canReuseSource } from '../../shared/reconstructionSource.mjs';

// Only compare inputs to this render. A new plan version, a retry or another
// shot's edit alone must not invalidate an adopted clip. Keep all task rows
// intact so undoing the edit can restore the old selection without a new job.
const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function shotDependency(shot, kind, characters) {
  const cast = shot.characters.map(id => {
    const role = characters.get(id);
    return [id, role?.kind || 'person', role?.name, role?.appearance];
  });
  return fingerprint(kind === 'frame'
    ? [cast, shot.crop, shot.start]
    : [cast, shot.scene || '', shot.caption || '', shot.audio || '', shot.start, shot.end,
      shot.targetDuration || null, shot.camera || 'auto']);
}

export function filmDependency(shots, story, timeline) {
  if (story?.confirmed) return fingerprint(captionLines(story, timeline).map(l=>[l.id,l.start,l.end,l.caption]));
  return fingerprint(shots.map(s => [s.id, s.start, s.end, s.caption || '']));
}

export function roleChanged(input, role, row, plan) {
  if ((input.assetRevision || 0) !== (role.assetRevision || 0)) return true;
  // Uploaded pixels are independent of render style and canvas.
  if (input.uploaded) return false;
  if (plan.screenplay?.confirmed && (input.sourceShots?.length ||
    (role.storyKey && input.assetType !== role.assetType) ||
    (role.faceFrom || '') !== (input.referenceRoleId || ''))) return true;
  if (input.sourceShots?.some(id => !canReuseSource(plan, plan.shots.find(s => s.id === id)))) return true;
  return settingsChanged(input, row, plan) || (input.name && input.name !== role.name) ||
    (input.assetKind && input.assetKind !== (role.kind || 'person')) ||
    (input.prompt && input.prompt !== role.appearance) ||
    (input.referenceShotId !== undefined && input.referenceShotId !== (role.referenceShotId || ''));
}

function settingsChanged(input, row, plan) {
  const ratio = input.aspectRatio || plan?.legacyAspectRatio;
  return (ratio && ratio !== row.aspect_ratio) ||
    (input.style && input.style !== row.style);
}

function invalidate(item) {
  item.outdated = true;
  item.confirmed = false;
}

export function currentCandidate(list) {
  return list.findLast(item => item.confirmed && item.status === 'completed') ||
    list.findLast(item => !item.outdated) || list.at(-1);
}

export function refreshDependencies(row, plan, versions, assets, segments, film) {
  const signatures = new Map(segments.map(part => [part.id, part.signature]));
  const shots = new Map(plan?.shots?.map(shot => [shot.id, shot]));
  const roles = new Map(plan?.characters?.map(role => [role.id, role]));
  const adopted = asset => asset?.confirmed && asset.status === 'completed' ? asset.id : null;
  // Always resolve frames first. A video can borrow any other shot's frame.
  for (const kind of ['frame', 'video']) {
    for (const [slot, list] of Object.entries(versions[kind])) {
      const shot = shots.get(slot);
      const dependency = shot && shotDependency(shot, kind, roles);
      for (const item of list) {
        if (item.status !== 'completed') continue;
        const input = item.input;
        if (settingsChanged(input, row, plan)) {
          invalidate(item);
        } else if (input.segment) {
          if (!signatures.has(slot) || input.signature !== signatures.get(slot)) invalidate(item);
        } else if (!shot || input.prompt !== shot[kind + 'Prompt'] ||
          ((input.original || input.frameSource === 'original') && !canReuseSource(plan, shot)) ||
          (input.shotDependency ? dependency !== input.shotDependency : legacyCastChanged(input, shot, roles))) {
          invalidate(item);
        } else if (kind === 'frame') {
          if (input.roles?.some(ref => adopted(assets.role[ref.slot]) !== ref.taskId)) invalidate(item);
        } else if (input.frameSource !== 'original') {
          const source = input.frameSource === 'asset' ? assets.role[input.assetId] : assets.frame[input.frameShotId || slot];
          if (!input.firstFrameTask || adopted(source) !== input.firstFrameTask) invalidate(item);
        }
      }
      assets[kind][slot] = currentCandidate(list);
    }
  }
  // An automatically projected direction has no saved revision. Its last
  // rendered clip is the comparison point until the user edits this part.
  if (plan?.screenplay?.confirmed) {
    for (const part of segments) {
      if (!plan.directions?.[part.parentIndex] && assets.video[part.id]?.outdated) part.outdated = true;
    }
  }
  if (film?.status === 'completed') {
    const {input} = film;
    const sequence = input.segment ? segments : (plan?.shots || []);
    film.outdated = Boolean(settingsChanged(input, row, plan) ||
      (input.audioMode && input.audioMode !== row.audio_mode) ||
      (input.captionDependency && input.captionDependency !== filmDependency(plan?.shots || [], plan?.screenplay,input.segment ? segments : undefined)) ||
      input.clips?.length !== sequence.length || sequence.some(({id}, i) => adopted(assets.video[id]) !== input.clips[i]));
  }
}

// Old projects predate fingerprints. Use their actual reference list, not a
// hash made from today's (possibly already edited) script.
function legacyCastChanged(input, shot, roles) {
  const cast = input.linkedAssets || input.roles;
  if (!cast) return false;
  return cast.length !== shot.characters.length || cast.some((entry, i) => {
    const role = roles.get(shot.characters[i]);
    return !role || (entry.slot && entry.slot !== role.id) ||
      (entry.name && entry.name !== role.name) || (entry.appearance && entry.appearance !== role.appearance) ||
      (entry.kind && entry.kind !== (role.kind || 'person'));
  });
}
