import { api } from '../api/client';
import type { CanvasNode } from '../canvas/model';
import { loadWorkspace } from '../canvas/storage';
import type { CloudWorkspace } from '../canvas/sync';
import { getAssets } from './idb';
import { LOCAL_ASSET_PROJECT, projectAssets, type SmartAsset } from './smartReferences';

// The open canvas already owns a current snapshot of every project. Only
// read the extra named files here, without fetching or reconciling boards.
export async function loadLocalSmartLibrary(ownerId: number, canvasId?: string): Promise<SmartLibrary> {
  const entries: SmartAsset[] = [];
  if (!ownerId || typeof indexedDB === 'undefined') return { entries, warning: '' };
  try {
    for (const asset of await getAssets()) {
      if (asset.ownerId !== ownerId || !asset.id || !asset.name?.trim() || !asset.dataUrl ||
          !['image', 'video', 'audio'].includes(asset.type)) continue;
      const item = {id:'local-' + asset.id, title:asset.name, src:asset.dataUrl, kind:asset.type, projectTitle:'本地资产库'};
      if (!canvasId) { entries.push(item); continue; }
      // Use the same source identity as cross-project copies, so an already
      // connected asset can be reused even after its canvas title is edited.
      const node: CanvasNode = {id:item.id, title:item.title, src:item.src, kind:item.kind,
        x:0, y:0, width:300, height:270, text:''};
      entries.push({...item, id:JSON.stringify([LOCAL_ASSET_PROJECT,node.id]),
        projectId:LOCAL_ASSET_PROJECT, canvasId, node});
    }
    return { entries, warning: '' };
  } catch {
    return { entries, warning: '本地素材暂时无法读取' };
  }
}

// Reads only. Matching outside the canvas must not write, switch or reconcile
// a user's board. Local projects still waiting to sync remain available.
export async function loadSmartLibrary(ownerId: number | undefined, signedIn: boolean) {
  const canReadLocal = typeof indexedDB !== 'undefined';
  const [boards, remote, library] = await Promise.allSettled([
    canReadLocal ? loadWorkspace(ownerId ? 'user-' + ownerId : 'guest') : undefined,
    ownerId && signedIn ? api.get<CloudWorkspace>('/canvas/workspace', {timeoutMs: 8000}) : undefined,
    ownerId && signedIn ? loadLocalSmartLibrary(ownerId) : undefined,
  ]);
  const local = boards.status === 'fulfilled' ? boards.value : undefined;
  const cloud = remote.status === 'fulfilled' ? remote.value : undefined;
  const localAssets = library.status === 'fulfilled' ? library.value : undefined;
  const projects = cloud?.revision ? cloud.workspace.projects : [];
  // A pending edit at the current revision supersedes its remote snapshot.
  // When revisions diverge, offer both versions instead of picking a winner.
  const localProjects = local?.projects ?? [];
  const pending = local?.cloudPending !== false;
  const entries = projectAssets(!projects.length ? localProjects : !pending ? projects :
    local?.cloudRevision === cloud?.revision ? localProjects : [...localProjects, ...projects]);
  if (localAssets) for (const asset of localAssets.entries) entries.push(asset);
  const warning = remote.status === 'rejected' ? '云端素材暂时无法读取' :
    boards.status === 'rejected' || library.status === 'rejected' || localAssets?.warning ? '本地素材暂时无法读取' : '';
  return { entries, warning };
}

export type SmartLibrary = {entries: SmartAsset[]; warning: string};
