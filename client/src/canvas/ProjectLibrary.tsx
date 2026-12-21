import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowDownAZ, AudioLines, Check, ChevronDown, Copy, Download, Ellipsis, FileText,
  Folder, FolderInput, FolderPlus, Image, LayoutGrid, Link2, List, LocateFixed, PanelLeftClose,
  Search, SlidersHorizontal, Upload, Video, X,
} from 'lucide-react';
import { ImageThumbnail, VideoPoster } from '../components/MediaPreview';
import { assetFolder, DEFAULT_ASSET_FOLDERS, type CanvasDocument, type CanvasNode, type NodeKind } from './model';
import { connectionError } from './videoInputs';
import { isAvailableAsset, writeLibraryDrag } from './libraryDrag';
import './ProjectLibrary.css';

type Props = {
  document: CanvasDocument;
  projects: CanvasDocument[];
  selected?: CanvasNode;
  targetKind?: NodeKind;
  phone?: boolean;
  references?: CanvasNode[];
  onClose: () => void;
  onFocus: (node: CanvasNode) => void;
  onReuse: (project: CanvasDocument, node: CanvasNode) => void;
  onReference: (project: CanvasDocument, node: CanvasNode) => void;
  onReferenceMany?: (assets: CanvasNode[]) => void;
  onMove: (id: string, folder: string) => void;
  onCreateFolder: (name: string) => void;
  onUpload: (files: File[], folder?: string) => void;
  importing?: boolean;
  onDownload: (node: CanvasNode) => void;
};

type LibraryProject = Pick<CanvasDocument, 'id' | 'title' | 'nodes' | 'assetFolders'>;
type Entry = { project: LibraryProject; node: CanvasNode; folder: string };
type Picked = { projectId: string; node: CanvasNode };
const types = { all: '全部', image: '图片', video: '视频', audio: '音频', text: '文字' };
const icons = { image: Image, video: Video, audio: AudioLines, text: FileText };
const pageSize = 60;

function indexLibrary(source: LibraryProject[]) {
  const folders = new Map<string, Entry[]>();
  for (const name of DEFAULT_ASSET_FOLDERS) folders.set(name, []);
  for (const project of source) {
    for (const name of project.assetFolders ?? []) if (!folders.has(name)) folders.set(name, []);
  }
  const entries: Entry[] = [];
  for (const project of source) {
    for (const node of project.nodes) {
      const folder = assetFolder(node);
      const entry = { project, node, folder };
      entries.push(entry);
      const group = folders.get(folder);
      if (group) group.push(entry);
      else folders.set(folder, [entry]);
    }
  }
  return { folders, entries };
}

const assetKey = (projectId: string, nodeId: string) => JSON.stringify([projectId, nodeId]);

const Thumbnail = memo(function Thumbnail({ node }: { node: CanvasNode }) {
  const Icon = icons[node.kind];
  return <span className="shelf-thumb">
    <Icon size={22}/>
    {node.src && node.kind === 'image' && <ImageThumbnail src={node.src} alt="" draggable={false}/>}
    {node.src && node.kind === 'video' && <VideoPoster src={node.src}/>}
    {node.kind === 'video' && node.src && <small><Video size={12}/>{node.settings?.seconds ? node.settings.seconds + 's' : ''}</small>}
  </span>;
});

// A position change may replace the board's node array, but must not rebuild
// every folder option in every visible card.
const FolderOptions = memo(function FolderOptions({ names }: { names: string[] }) {
  return <>{names.map(name => <option key={name} value={name}>{name}</option>)}</>;
}, (previous, next) => previous.names.length === next.names.length &&
  previous.names.every((name, i) => name === next.names[i]));

export default function ProjectLibrary(props: Props) {
  const { document, projects, selected, targetKind, phone, references, onClose, onCreateFolder, onUpload } = props;
  const [scope, setScope] = useState('local');
  const [folder, setFolder] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [grid, setGrid] = useState(true);
  const [filter, setFilter] = useState('all');
  const [filters, setFilters] = useState(false);
  const [adding, setAdding] = useState(false);
  const [browseFolders, setBrowseFolders] = useState(false);
  const [name, setName] = useState('');
  const [sort, setSort] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [menu, setMenu] = useState('');
  const [picks, setPicks] = useState<Picked[]>([]);
  const [warning, setWarning] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Panning changes document.view and the toolbar callbacks on every frame.
  // Only fields shown in the library should invalidate its rows.
  const actions = useRef(props);
  useLayoutEffect(() => { actions.current = props; });
  const { id, title, nodes, assetFolders } = document;
  const local = useMemo(() => scope === 'local' ? { id, title, nodes, assetFolders } : null,
    [scope, id, title, nodes, assetFolders]);
  const otherProjects = scope === 'cross' ? projects : null;
  const index = useMemo(() => indexLibrary(local ? [local] : otherProjects!.filter(p => p.id !== id)),
    [local, otherProjects, id]);
  const folders = useMemo(() => {
    const names = [...index.folders.keys()];
    return sort ? names.sort((a, b) => a.localeCompare(b, 'zh-CN')) : names;
  }, [index, sort]);
  const items = useMemo(() => {
    const source = folder ? index.folders.get(folder) ?? [] : index.entries;
    const search = query.trim().toLowerCase();
    if (!search && filter === 'all' && !sort) return source;
    const matches = source.filter(({ node, project }) => (filter === 'all' || node.kind === filter) &&
      (!search || (node.title + ' ' + node.text + ' ' + project.title).toLowerCase().includes(search)));
    return sort ? matches.sort((a, b) => a.node.title.localeCompare(b.node.title, 'zh-CN')) : matches;
  }, [index, folder, query, filter, sort]);
  const groups = useMemo(() => {
    const visible = items.slice(0, limit);
    if (!grid || filter !== 'all' || sort || query || folder) return [{ label: '', entries: visible }];
    return [
      { label: '图片与视频', entries: visible.filter(e => e.node.kind === 'image' || e.node.kind === 'video') },
      { label: '音频', entries: visible.filter(e => e.node.kind === 'audio') },
      { label: '文字', entries: visible.filter(e => e.node.kind === 'text') },
    ].filter(group => group.entries.length);
  }, [items, limit, grid, filter, sort, query, folder]);
  const target = useMemo(() => selected && targetKind && targetKind !== selected.kind
    ? { ...selected, kind: targetKind } : selected, [selected, targetKind]);
  const multi = !!props.onReferenceMany && !!target && target.kind !== 'text' && target.job?.status !== 'running';
  const linked = useMemo(() => {
    const ids = new Set<string>();
    for (const ref of references ?? []) {
      ids.add(assetKey(id, ref.id));
      if (ref.origin && ref.origin.projectId !== id) ids.add(assetKey(ref.origin.projectId, ref.origin.nodeId));
    }
    return ids;
  }, [references, id]);
  useLayoutEffect(() => {
    setMenu('');
    setLimit(pageSize);
    if (content.current) content.current.scrollTop = 0;
  }, [id, scope, query, filter, folder, sort]);
  useLayoutEffect(() => {
    setPicks([]);
    setWarning('');
  }, [id, target?.id, target?.kind, multi]);

  const referencePicked = () => {
    if (!multi || !picks.length || !props.onReferenceMany) return;
    const assets: CanvasNode[] = [];
    // Resolve the current project on confirmation. Never silently submit a changed
    // file or a partial selection, and preserve the user's pick order across scopes.
    for (const pick of picks) {
      const project = pick.projectId === id ? document : projects.find(p => p.id === pick.projectId);
      const node = project?.nodes.find(n => n.id === pick.node.id);
      if (!node || node.src !== pick.node.src || node.kind !== pick.node.kind ||
          (node.kind === 'text' && node.text !== pick.node.text) || !isAvailableAsset(node) ||
          connectionError(node, target) || linked.has(assetKey(project.id, node.id))) {
        setWarning('所选素材已变化或已连接，请重新选择。');
        setPicks([]);
        return;
      }
      assets.push({ ...node, origin: { projectId: project.id, nodeId: node.id, title: project.title } });
    }
    props.onReferenceMany(assets);
    setPicks([]);
  };

  const cards = useMemo(() => {
    const picked = new Map(picks.map(({projectId, node}, i) => [assetKey(projectId, node.id), i + 1]));
    function card({ project, node, folder: directory }: Entry) {
      const here = project.id === id;
      const ready = isAvailableAsset(node);
      const key = assetKey(project.id, node.id);
      const currentProject = () => here ? actions.current.document : actions.current.projects.find(p => p.id === project.id);
      const already = linked.has(key);
      const allowed = !already && ready && !!target && !(here && node.id === target.id) && !connectionError(node, target);
      const order = picked.get(key);
      const Icon = icons[node.kind];
      const open = () => {
        const source = currentProject();
        if (here) actions.current.onFocus(node);
        else if (source) actions.current.onReuse(source, node);
      };
      const toggle = () => {
        setWarning('');
        setPicks(current => order
          ? current.filter(p => p.projectId !== project.id || p.node.id !== node.id)
          : [...current, { projectId: project.id, node }]);
      };
      const selecting = (phone || picks.length > 0) && multi;
      const openLabel = here ? '定位画布节点' : '复制到当前画布';
      const status = !ready ? node.job?.status === 'running' ? '生成中' : '待添加内容'
        : here ? '' : project.title;
      const audio = node.kind === 'audio';
      const toggleMenu = () => setMenu(menu === key ? '' : key);
      const choose = allowed ? toggle : toggleMenu;
      const chooseLabel = allowed ? '点选引用' : already ? '已引用' : '查看素材操作';
      return <article key={key} className={'shelf-item' + (audio ? ' shelf-sound' : '')}
        data-linked={already || !!order || undefined} data-active={here && selected?.id === node.id || undefined}
        data-options={menu === key || undefined}>
        <button className="shelf-asset" title={selecting ? chooseLabel : openLabel}
          draggable={ready && !phone}
          onDragStart={event => {
            if (!ready || phone) { event.preventDefault(); return; }
            writeLibraryDrag(event.dataTransfer, project.id, node.id);
          }}
          onClick={selecting ? choose : open}>
          <Thumbnail node={node}/>
          <span className="shelf-caption">
            <span>{!audio && <Icon size={14}/>}<strong>{node.title}</strong></span>
            {status && <small>{status}</small>}
          </span>
        </button>
        {already ? <span className="shelf-mark" title="已引用"><Check size={13}/></span>
          : multi && allowed && <button className="shelf-mark" aria-pressed={!!order} aria-label={'选择素材 ' + node.title} onClick={toggle}>{order}</button>}
        <button className="shelf-more" aria-label="素材操作" aria-expanded={menu === key}
          onClick={toggleMenu}><Ellipsis size={16}/></button>
        <div className="shelf-actions">
          {selecting && <button aria-label={openLabel} onClick={open}>{here ? <LocateFixed size={15}/> : <Copy size={15}/>}</button>}
          <button disabled={!allowed} aria-label="引用" title={already ? '已引用' : selected ? '引用到 ' + selected.title : '请先选中生成节点'}
            onClick={() => {
              const source = currentProject();
              if (source) actions.current.onReference(source, node);
            }}><Link2 size={16}/></button>
          {node.src && <button aria-label="下载" title="下载" onClick={() => actions.current.onDownload(node)}><Download size={15}/></button>}
          {here && <label title="移动到文件夹"><FolderInput size={15}/>
            <select aria-label={'移动素材 ' + node.title} value={directory} disabled={node.job?.status === 'running'}
              onChange={e => actions.current.onMove(node.id, e.target.value)}>
              <FolderOptions names={folders}/>
            </select>
          </label>}
        </div>
      </article>;
    }
    return groups.map(({ label, entries }) => <div key={label} className="shelf-section">
      {label && <h3>{label}<small>{entries.length}</small></h3>}
      <div className={grid ? 'shelf-grid' : 'shelf-list'}>{entries.map(card)}</div>
    </div>);
  }, [groups, folders, grid, selected, target, id, picks, phone, multi, menu, linked]);

  const directories = useMemo(() => <div className="shelf-section">
    <h3>文件夹</h3>
    <div className="shelf-folders" aria-label="素材文件夹">
      {folders.map(name => <button key={name} onClick={() => {
        setFolder(name); setBrowseFolders(false);
      }}>
        <Folder size={13}/><span>{name}</span><small>{index.folders.get(name)!.length}</small>
      </button>)}
    </div>
  </div>, [folders, index]);
  const localScope = scope === 'local';
  return <aside className="studio-library project-library shelf" aria-label="项目素材库" data-canvas-ui
    onKeyDown={event => {
      // Keep Delete and other global canvas shortcuts out of focused library controls.
      event.stopPropagation();
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        if (menu) setMenu('');
        else if (adding) setAdding(false);
        else onClose();
      }
    }}>
    <div className="shelf-head">
      <Folder size={19}/><h2>素材库</h2>
      <button aria-label="网格视图" aria-pressed={grid} onClick={() => setGrid(true)}><LayoutGrid size={16}/></button>
      <button aria-label="列表视图" aria-pressed={!grid} onClick={() => setGrid(false)}><List size={17}/></button>
      <button aria-label="关闭素材列表" onClick={onClose}>{phone ? <X size={19}/> : <PanelLeftClose size={17}/>}</button>
    </div>
    <div className="shelf-scroll" ref={content}>
      <div className="shelf-scope" role="group" aria-label="素材项目范围">
        {[['local', '本项目'], ['cross', '跨项目']].map(([key, label]) =>
          <button key={key} aria-pressed={scope === key} onClick={() => {
            setScope(key); setFolder(null); setAdding(false); setBrowseFolders(false);
          }}>{label}</button>)}
      </div>
      <div className="shelf-search">
        <Search size={16}/>
        <input aria-label="搜索画布素材" placeholder="搜索素材名称" value={query} onChange={e => setQuery(e.target.value)}/>
        <button aria-label="筛选素材类型" aria-expanded={filters} onClick={() => setFilters(!filters)}><SlidersHorizontal size={15}/></button>
        <button aria-label="浏览素材文件夹" title="浏览素材文件夹" aria-expanded={browseFolders} onClick={() => setBrowseFolders(!browseFolders)}><Folder size={16}/></button>
        {localScope && <button aria-label="新建素材文件夹" title="新建素材文件夹" aria-expanded={adding} onClick={() => setAdding(!adding)}><FolderPlus size={17}/></button>}
      </div>
      {filters && <select className="shelf-filter" aria-label="素材类型筛选" value={filter} onChange={e => setFilter(e.target.value)}>
        {Object.entries(types).map(([key, label]) => <option key={key} value={key}>{key === 'all' ? '全部类型' : label}</option>)}
      </select>}
      {adding && <form className="shelf-new" onSubmit={e => {
        e.preventDefault();
        const value = name.trim().slice(0, 40);
        if (!value) return;
        onCreateFolder(value); setFolder(value); setName(''); setAdding(false); setBrowseFolders(false);
      }}>
        <input autoFocus aria-label="文件夹名称" maxLength={40} value={name} onChange={e => setName(e.target.value)} placeholder="文件夹名称"/>
        <button type="submit" disabled={!name.trim()}>创建</button>
      </form>}
      <div className="shelf-types">
        {Object.entries(types).map(([key, label]) =>
          <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
        <button aria-label="按名称排序" title="按名称排序" aria-pressed={sort} onClick={() => setSort(!sort)}><ArrowDownAZ size={16}/></button>
      </div>
      {folder && <button className="shelf-back" onClick={() => setFolder(null)}><ArrowLeft size={15}/>{folder}</button>}
      {browseFolders && directories}
      {!items.length && <p>暂无符合条件的素材</p>}
      {cards}
      {items.length > limit && <button className="shelf-load" onClick={() => setLimit(limit + pageSize)}>查看更多素材<ChevronDown size={16}/></button>}
      {!browseFolders && !folder && !query && filter === 'all' && directories}
    </div>
    {warning && <p role="alert">{warning}</p>}
    {(localScope || multi) && <div className="shelf-bottom">
      {localScope && <button className="shelf-upload" disabled={props.importing} title={'上传到' + (folder || '素材库')} onClick={() => input.current?.click()}>
        <Upload size={16}/><span>{props.importing ? '导入中…' : multi && (phone || !!picks.length) ? '上传素材' : '上传到' + (folder || '素材库')}</span>
      </button>}
      {multi && (phone || !!picks.length) && <button className="shelf-confirm" disabled={!picks.length}
        onClick={referencePicked}>引用已选素材{picks.length > 0 && ' · ' + picks.length}</button>}
    </div>}
    <input ref={input} type="file" multiple hidden aria-label="上传到素材文件夹" accept="image/*,video/mp4,video/webm,audio/*"
      onChange={e => { onUpload(Array.from(e.target.files || []), folder || undefined); e.target.value = ''; }}/>
  </aside>;
}
