import type { CanvasDocument, CanvasNode } from './model';

const ASSET_TYPE = 'application/x-lingxu-canvas-asset';

export function isAvailableAsset(node: CanvasNode): boolean {
  return node.job?.status !== 'running' && Boolean(node.src || (node.kind === 'text' && node.text.trim()));
}

// Never put signed URLs, data URIs, prompts, or a serialized node on the drag clipboard.
export function writeLibraryDrag(data: DataTransfer, projectId: string, nodeId: string) {
  data.effectAllowed = 'copy';
  data.setData(ASSET_TYPE, JSON.stringify({ projectId, nodeId }));
}

export function isLibraryDrag(data: DataTransfer) {
  return Array.from(data.types ?? []).includes(ASSET_TYPE);
}

export function readLibraryDrag(data: DataTransfer, document: CanvasDocument, projects: CanvasDocument[]) {
  if (!isLibraryDrag(data)) return null;
  try {
    const { projectId, nodeId } = JSON.parse(data.getData(ASSET_TYPE));
    if (typeof projectId !== 'string' || typeof nodeId !== 'string') return null;
    const project = projectId === document.id ? document : projects.find(p => p.id === projectId);
    const node = project?.nodes.find(n => n.id === nodeId);
    return project && node && isAvailableAsset(node) ? { project, node } : null;
  } catch {
    return null;
  }
}
