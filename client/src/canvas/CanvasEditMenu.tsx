import { useState } from 'react';
import { ChevronRight, ClipboardPaste, Copy, FolderOpen, Layers3, Redo2, Undo2 } from 'lucide-react';
import type { CanvasDocument } from './model';

type Props = {
  key?: string;
  onCopy?: () => void;
  onDuplicate?: () => void;
  onPaste?: () => void;
  pasteCount: number;
  onSaveTo?: (project: CanvasDocument) => void;
  destinations: CanvasDocument[];
  onUndo?: () => void;
  onRedo?: () => void;
};

export default function CanvasEditMenu({onCopy, onDuplicate, onPaste, pasteCount, onSaveTo, destinations, onUndo, onRedo}: Props) {
  const [picking, setPicking] = useState(false);
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  return <>
    {onCopy && <button role="menuitem" onClick={onCopy}><Copy size={15}/>复制<kbd aria-hidden="true">{mod}+C</kbd></button>}
    {onDuplicate && <button role="menuitem" onClick={onDuplicate}><Layers3 size={15}/>复制副本<kbd aria-hidden="true">{mod}+D</kbd></button>}
    <button role="menuitem" disabled={!onPaste} onClick={onPaste}><ClipboardPaste size={15}/>{pasteCount ? `粘贴 ${pasteCount} 个节点` : '粘贴'}<kbd aria-hidden="true">{mod}+V</kbd></button>
    {onSaveTo && <>
      <button role="menuitem" aria-expanded={picking} disabled={!destinations.length} title={destinations.length ? '复制所选节点和内部连线' : '暂无其他画布'}
        onClick={() => setPicking(!picking)}><FolderOpen size={15}/>保存到其他画布<ChevronRight size={14}/></button>
      {picking && <div role="group" aria-label="选择目标画布" className="board-project-targets">
        {destinations.map(project => <button role="menuitem" key={project.id} onClick={() => onSaveTo(project)}>
          <span>{project.title || '未命名画布'}</span><small>{project.nodes.length} 项</small>
        </button>)}
      </div>}
    </>}
    <hr/>
    <button role="menuitem" disabled={!onUndo} onClick={onUndo}><Undo2 size={15}/>撤销<kbd aria-hidden="true">{mod}+Z</kbd></button>
    <button role="menuitem" disabled={!onRedo} onClick={onRedo}><Redo2 size={15}/>重做<kbd aria-hidden="true">{mod}+Shift+Z</kbd></button>
  </>;
}
