import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft, Cloud, CloudCheck, CloudOff, ChevronDown, Download, Ellipsis, Eye, EyeOff, FolderClosed,
  Frame, Hand, HelpCircle, Image, Keyboard, Layers3, LayoutGrid, Maximize, Minus, Moon, MousePointer2,
  Music2, Plus, Redo2, Scan, Sparkles, Sun, Type, Undo2, Upload, Video, X,
} from 'lucide-react';
import BrandMark from '../components/BrandMark';
import type { NodeKind } from './model';

// Only open menus listen to document events. The same handler supports the two phone entry points.
function useDisclosure() {
  const [open, set] = useState(false);
  const popover = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popover.current?.contains(target) && !trigger.current?.contains(target)) set(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      set(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  return {
    open, popover, close: () => set(false),
    toggle: (button: HTMLButtonElement) => {
      trigger.current = button;
      set(value => !value);
    },
  };
}

export function SelectionMore({phone, above, children}: {key?: string; phone: boolean; above: boolean; children: ReactNode}) {
  const menu = useDisclosure();
  return <>
    <button aria-label="更多所选操作" title="更多操作" aria-expanded={menu.open} onClick={e => menu.toggle(e.currentTarget)}>
      <Ellipsis size={18} />{phone && '更多'}
    </button>
    {menu.open && <div ref={menu.popover} role="group" aria-label="更多素材操作" data-above={above || undefined}
      className="board-menu board-secondary" onClick={menu.close}>{children}</div>}
  </>;
}

export type StudioTool = 'select' | 'hand' | 'section' | 'box';
type Controls = {
  title: string; status: string; onSync?: () => void; projectsOpen: boolean; onProjects: () => void;
  phone: boolean; dark: boolean; panel: boolean; hasSelection: boolean; library: boolean; importing: boolean;
  snap: boolean; connections: boolean; mode: StudioTool; zoom: number; canUndo: boolean; canRedo: boolean;
  onAdd: (kind: NodeKind) => void; onTool: (tool: StudioTool) => void; onZoom: (factor: number) => void;
  onUndo: (action: 'undo' | 'redo') => void; onFit: () => void; onTheme: () => void; onMoreNodes: () => void;
  onAssets: () => void; onExport: () => void; onCreate: () => void; onBatch: () => void; onSnap: () => void;
  onConnections: () => void; onImport: () => void; onLibrary: () => void; onHelp: () => void;
};

export default function StudioControls(p: Controls) {
  const menu = useDisclosure();
  const { phone, dark, status } = p;
  const error = /失败|冲突|异常|未同步|不可用/.test(status);
  const Sync = error ? CloudOff : status.includes('已同步') ? CloudCheck : Cloud;
  const sync = <button className="board-sync" data-error={error || undefined} onClick={p.onSync}
    aria-label={status} title={status + ' · 点击重试同步'}><Sync size={16} />{(phone || error) && status}</button>;
  const theme = <button className="board-theme" aria-label={dark ? '浅色画布' : '深色画布'} title="切换画布主题"
    onClick={p.onTheme}>{dark ? <Sun size={17}/> : <Moon size={17}/>}{phone && (dark ? '浅色画布' : '深色画布')}</button>;
  const help = <button onClick={p.onHelp} aria-label="操作帮助" title="操作帮助"><HelpCircle size={18}/>{phone && '操作帮助'}</button>;
  const exportBoard = <button onClick={p.onExport}><Download size={16}/>导出画布</button>;
  const tools = <nav className="board-tools" aria-label="画布工具" data-canvas-ui>
    {!phone && <><button className="is-active" aria-label="添加节点" title="添加节点" onClick={p.onMoreNodes}><Plus size={21}/></button><hr/></>}
    <button onClick={() => p.onAdd('text')} aria-label="添加文字" title="文字 T"><Type size={18}/>{phone && '文字'}</button>
    <button onClick={() => p.onAdd('image')} aria-label="添加图像节点" title="图像创作"><Image size={18}/>{phone && '图片'}</button>
    <button onClick={() => p.onAdd('video')} aria-label="添加视频节点" title="视频创作"><Video size={19}/>{phone && '视频'}</button>
    <button onClick={() => p.onAdd('audio')} aria-label="添加音频节点" title="音频创作"><Music2 size={18}/>{phone && '音频'}</button>
    <button onClick={p.onImport} disabled={p.importing} aria-label="导入素材" title="导入图片 / 视频 / 音频"><Upload size={18}/>{phone && '导入'}</button>
    {!phone && <hr/>}
    <button aria-pressed={p.library} onClick={p.onLibrary} aria-label="素材列表" title="素材列表"><FolderClosed size={18}/>{phone && '素材库'}</button>
  </nav>;
  const view = <div className="board-view" role="toolbar" aria-label="画布视图工具" data-canvas-ui>
    <button aria-pressed={p.mode === 'select'} onClick={() => p.onTool('select')} aria-label="选择工具" title="选择 V"><MousePointer2 size={17}/></button>
    <button aria-pressed={p.mode === 'hand'} onClick={() => p.onTool('hand')} aria-label="平移工具" title="平移 H"><Hand size={17}/></button>
    <button aria-pressed={p.mode === 'box'} onClick={() => p.onTool('box')} aria-label="框选工具" title="框选 B"><Scan size={17}/></button>
    <button aria-pressed={p.mode === 'section'} onClick={() => p.onTool('section')} aria-label="划定分区" title="划定分区 S"><Frame size={17}/></button>
    <hr/>
    <button onClick={() => p.onZoom(1 / 1.2)} aria-label="缩小画布" title="缩小"><Minus size={15}/></button>
    <button onClick={() => p.onZoom(1 / p.zoom)} title="恢复 100%">{Math.round(p.zoom * 100)}%</button>
    <button onClick={() => p.onZoom(1.2)} aria-label="放大画布" title="放大"><Plus size={15}/></button>
    <button onClick={p.onFit} aria-label="查看全部素材" title="适应画布 F"><Maximize size={16}/></button>
    <hr/>
    <button disabled={!p.canUndo} onClick={() => p.onUndo('undo')} aria-label="撤销" title="撤销 Ctrl / ⌘ Z"><Undo2 size={17}/></button>
    <button disabled={!p.canRedo} onClick={() => p.onUndo('redo')} aria-label="重做" title="重做 Ctrl / ⌘ Shift Z"><Redo2 size={17}/></button>
  </div>;
  return <div className="board-controls" data-canvas-ui>
    <header className="board-header">
      <div className="board-project">
        <Link to="/" aria-label="返回首页"><BrandMark size={phone ? 26 : 30}/>{!phone && '灵序 AI'}</Link>
        {!phone && <hr/>}
        <button className="board-title" aria-label={`灵序 AI · 无限画布 · ${p.title}`} aria-expanded={p.projectsOpen} onClick={p.onProjects} title={p.title}><strong>{p.title}</strong><ChevronDown size={13}/></button>
        {(!phone || error) && sync}
      </div>
      <div className="board-actions">
        <button aria-label="生成资产" title="生成资产" onClick={p.onAssets}>{phone ? <FolderClosed size={19}/> : <><Layers3 size={16}/>生成资产</>}</button>
        {!phone && exportBoard}
        {phone && <hr/>}
        <button aria-label="更多画布操作" title="更多画布操作" aria-expanded={menu.open} onClick={e => menu.toggle(e.currentTarget)}>
          {menu.open ? <X size={18}/> : <Ellipsis size={18}/>}
        </button>
        {!phone && <><hr/><button className="board-primary" aria-pressed={p.panel} onClick={p.onCreate}><Sparkles size={16}/>创作</button></>}
      </div>
    </header>
    {menu.open && <div ref={menu.popover} role="group" aria-label="画布操作" className="board-menu board-options"
      onClick={event => { if (!(event.target as Element).closest('.board-view button:not([aria-pressed])')) menu.close(); }}>
      {phone && <>{tools}{view}{exportBoard}</>}
      {!phone && p.panel && view}
      <button onClick={p.onBatch}><LayoutGrid size={16}/>批量节点</button>
      <button aria-pressed={p.snap} onClick={p.onSnap}><Scan size={16}/>自动吸附 {p.snap ? '开' : '关'}</button>
      <button onClick={p.onConnections}>{p.connections ? <EyeOff size={16}/> : <Eye size={16}/>}{p.connections ? '隐藏连线' : '显示连线'}</button>
      {phone && <>{theme}{help}{!error && sync}</>}
      <Link to="/app"><ArrowLeft size={16}/>返回工作台</Link>
    </div>}
    {!phone && <>{tools}{view}
      <div className="board-help">{help}<button title="快捷键" aria-label="快捷键" onClick={p.onHelp}><Keyboard size={18}/></button></div>
      {theme}
    </>}
    {phone && !p.panel && !p.hasSelection && <nav className="board-dock" aria-label="手机画布操作">
      <button onClick={p.onImport} disabled={p.importing}><Plus size={20}/>添加素材</button>
      <button onClick={() => p.onAdd('text')}><Type size={19}/>文字</button>
      <button className="board-primary" onClick={p.onCreate}><Sparkles size={18}/>创作</button>
      <button aria-expanded={menu.open} onClick={e => menu.toggle(e.currentTarget)}>{menu.open ? <X size={19}/> : <Ellipsis size={19}/>}{menu.open ? '收起' : '更多'}</button>
    </nav>}
  </div>;
}
