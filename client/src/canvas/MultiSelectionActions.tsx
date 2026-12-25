import { useState } from 'react';
import { ChevronDown, Download, Group, LayoutGrid, Loader2, PanelsTopLeft, Ungroup } from 'lucide-react';
import type { CanvasNode } from './model';
import { useDisclosure } from './StudioControls';
import { downloadSelection, hasDownload } from './selectionDownload';
import './MultiSelectionActions.css';

export { arrangeSelection } from './selectionLayout';
export { downloadSelection };

type Props = {
  selection: CanvasNode[];
  grouped: boolean;
  above: boolean;
  onGroup: () => void;
  onUngroup: () => void;
  onLayout: (mode: 'grid' | 'smart') => void;
  onNotice: (message: string) => void;
};

export default function MultiSelectionActions({ selection, grouped, above, onGroup, onUngroup, onLayout, onNotice }: Props) {
  const layout = useDisclosure();
  const [busy, setBusy] = useState(false);
  const label = grouped ? '取消编组' : '编组';
  const Icon = grouped ? Ungroup : Group;
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const available = selection.filter(hasDownload).length;
  return <>
    <button type="button" className="board-multi-action" aria-label={label}
      title={label + ' ' + mod + (grouped ? ' + Shift + G' : ' + G')}
      onKeyDown={e => { if (e.code === 'Space') e.stopPropagation(); }}
      onClick={grouped ? onUngroup : onGroup}>
      <Icon size={16}/><span>{label}</span>
    </button>
    <button type="button" className="board-multi-action" aria-label="布局" title="布局" {...layout.trigger}>
      <LayoutGrid size={16}/><span>布局</span><ChevronDown size={13}/>
    </button>
    {layout.open && <div ref={layout.popover} data-board-menu={layout.id} role="group" aria-label="选择布局"
      className="board-menu board-secondary board-layout-options" data-above={above || undefined} onClick={layout.close}>
      <button type="button" onClick={() => onLayout('grid')}><LayoutGrid size={16}/>宫格布局</button>
      <button type="button" onClick={() => onLayout('smart')}><PanelsTopLeft size={16}/>智能布局</button>
    </div>}
    <button type="button" className="board-multi-action" aria-label="批量下载" aria-busy={busy}
      disabled={busy || !available} title={available ? `批量下载 · ${available} 项可用` : '没有可下载的素材或文本'}
      onKeyDown={e => { if (e.code === 'Space') e.stopPropagation(); }}
      onClick={async () => {
        setBusy(true);
        try { await downloadSelection(selection, onNotice); }
        finally { setBusy(false); }
      }}>
      {busy ? <Loader2 className="animate-spin" size={16}/> : <Download size={16}/>}<span>{busy ? '打包中' : '批量下载'}</span>
    </button>
  </>;
}
