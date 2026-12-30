import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ffmpeg } from './media.mjs';

const pending = new Map();
const queue = [];
let active = 0;

// A cut may begin during a transition. Use the middle of a bound source shot
// for asset previews; never replace the original first frame used for layout.
export async function assetFrame(directory, shot) {
  const first = path.join(directory, 'original-' + shot.id + '.png');
  const source = path.join(directory, 'source.mp4');
  const midpoint = (shot.start + shot.end) / 2;
  if (!Number.isFinite(midpoint) || !existsSync(source)) return first;
  const file = path.join(directory, 'asset-frame-' + midpoint.toFixed(4) + '.png');
  if (pending.has(file)) return pending.get(file);
  if (existsSync(file)) return file;
  const create = async () => {
    if (active >= 2) await new Promise(resolve => queue.push(resolve));
    else active++;
    const temp = file + '.part.png';
    try {
      await ffmpeg(['-ss', midpoint.toFixed(4), '-threads', '1', '-i', source, '-frames:v', '1',
        '-vf', 'scale=360:-2', '-threads', '1', temp]);
      await fs.rename(temp, file);
      return file;
    } catch {
      await fs.rm(temp, { force: true }).catch(() => {});
      return first;
    } finally {
      pending.delete(file);
      if (queue.length) queue.shift()();
      else active--;
    }
  };
  const running = create();
  pending.set(file, running);
  return running;
}

export function matchingSources(plan, roleId) {
  const role = plan.characters?.find(c => c.id === roleId);
  let bound = plan.shots.filter(s => s.characters?.includes(roleId));
  const selected = bound.find(s => s.id === role?.referenceShotId);
  if (selected) return [selected];
  // Do not reintroduce a replaced face or package through another role's
  // suggested source frame (e.g. a diner scene showing the old product).
  const changed = new Set(plan.characters?.filter(c => c.replacement).map(c => c.id));
  if (changed.size) bound = bound.filter(s => !s.characters.some(id => changed.has(id)));
  const preferred = role?.referenceShotIds || [];
  const rank = id => preferred.includes(id) ? preferred.indexOf(id) : preferred.length;
  return bound.sort((a,b) => rank(a.id) - rank(b.id));
}
