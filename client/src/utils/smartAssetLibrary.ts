import { api } from '../api/client';
import { loadWorkspace } from '../canvas/storage';
import type { CloudWorkspace } from '../canvas/sync';
import { getAssets } from './idb';
import { projectAssets, type SmartAsset } from './smartReferences';

// Reads only. Matching outside the canvas must not write, switch or reconcile
// a user's board. Local projects still waiting to sync remain available.
export async function loadSmartLibrary(ownerId: number | undefined, signedIn: boolean) {
  const canReadLocal = typeof indexedDB !== 'undefined';
  const [boards, remote, library] = await Promise.allSettled([
    canReadLocal ? loadWorkspace(ownerId ? 'user-' + ownerId : 'guest') : undefined,
    ownerId && signedIn ? api.get<CloudWorkspace>('/canvas/workspace', {timeoutMs: 8000}) : undefined,
    ownerId && canReadLocal ? getAssets() : [],
  ]);
  const local = boards.status === 'fulfilled' ? boards.value : undefined;
  const cloud = remote.status === 'fulfilled' ? remote.value : undefined;
  const localAssets = library.status === 'fulfilled' ? library.value : [];
  const projects = cloud?.revision ? cloud.workspace.projects : [];
  // A pending edit at the current revision supersedes its remote snapshot.
  // When revisions diverge, offer both versions instead of picking a winner.
  const localProjects = local?.projects ?? [];
  const pending = local?.cloudPending !== false;
  const entries = projectAssets(!projects.length ? localProjects : !pending ? projects :
    local?.cloudRevision === cloud?.revision ? localProjects : [...localProjects, ...projects]);
  for (const asset of localAssets) {
    if (!ownerId || asset.ownerId !== ownerId || !asset.name || !asset.dataUrl) continue;
    entries.push({id:'local-' + asset.id, title:asset.name, src:asset.dataUrl, kind:asset.type, projectTitle:'本地资产库'});
  }
  const warning = remote.status === 'rejected' ? '云端素材暂时无法读取' :
    boards.status === 'rejected' || library.status === 'rejected' ? '本地素材暂时无法读取' : '';
  return { entries, warning };
}

export type SmartLibrary = {entries: SmartAsset[]; warning: string};
