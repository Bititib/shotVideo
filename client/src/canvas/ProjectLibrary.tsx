import { ImageThumbnail } from '../components/MediaPreview';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Folder, Search, Plus, List, LayoutGrid, X, ArrowLeft, Upload, SlidersHorizontal } from 'lucide-react';
import { assetFolder, DEFAULT_ASSET_FOLDERS, type CanvasDocument, type CanvasNode } from './model';
import { connectionError } from './videoInputs';
type Props={document:CanvasDocument;projects:CanvasDocument[];selected?:CanvasNode;onClose:()=>void;onFocus:(n:CanvasNode)=>void;onReuse:(p:CanvasDocument,n:CanvasNode)=>void;onReference:(p:CanvasDocument,n:CanvasNode)=>void;onMove:(id:string,folder:string)=>void;onCreateFolder:(name:string)=>void;onUpload:(files:File[],folder?:string)=>void;onDownload:(n:CanvasNode)=>void};
type LibraryProject = Pick<CanvasDocument, 'id' | 'title' | 'nodes' | 'assetFolders'>;
type Entry = { project: LibraryProject; node: CanvasNode; folder: string };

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

export default function ProjectLibrary(props: Props) {
  const { document, projects, selected, onClose, onCreateFolder, onUpload } = props;
  const [scope,setScope]=useState('local'),[folder,setFolder]=useState<string|null>(null),[query,setQuery]=useState(''),[grid,setGrid]=useState(false),[filter,setFilter]=useState('all'),[filters,setFilters]=useState(false),[adding,setAdding]=useState(false),[name,setName]=useState(''),[sort,setSort]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  // Panning changes document.view and the toolbar callbacks on every frame.
  // Only the fields shown in the library should invalidate its rows.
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
    if (!folder && !query && filter === 'all') return null;
    const source = folder ? index.folders.get(folder) ?? [] : index.entries;
    const search = query.toLowerCase();
    const matches = source.filter(({ node, project }) => (filter === 'all' || node.kind === filter) &&
      (!search || (node.title + ' ' + node.text + ' ' + project.title).toLowerCase().includes(search)));
    return sort ? matches.sort((a, b) => a.node.title.localeCompare(b.node.title, 'zh-CN')) : matches;
  }, [index, folder, query, filter, sort]);
  const content = useMemo(() => {
    if (!items) return folders.map(name => <button className="project-library-folder" key={name} onClick={() => setFolder(name)}>
      <Folder size={28}/><strong>{name}</strong><small>{index.folders.get(name)!.length}</small>
    </button>);
    if (!items.length) return <p>暂无符合条件的素材</p>;
    return items.map(({ project, node, folder: directory }) => {
      const here = project.id === id;
      const ready = node.job?.status !== 'running' && Boolean(node.src || (node.kind === 'text' && node.text.trim()));
      const currentProject = () => here ? actions.current.document : actions.current.projects.find(p => p.id === project.id)!;
      return <article key={project.id + ':' + node.id} className={here && selected?.id === node.id ? 'selected' : ''}>
        <button className="project-library-asset" title={here ? '定位画布节点' : '复制到当前画布'}
          onClick={() => here ? actions.current.onFocus(node) : actions.current.onReuse(currentProject(), node)}>
          {node.kind === 'image' && node.src ? <ImageThumbnail src={node.src} alt=""/> :
            <span className="project-library-kind">{node.kind === 'text' ? '文' : node.kind === 'video' ? '▶' : node.kind === 'audio' ? '♫' : '▧'}</span>}
          <span><strong>{node.title}</strong><small>{!here ? project.title : ready ? '可用素材' : node.job?.status === 'running' ? '生成中' : '待添加内容'}</small></span>
        </button>
        <div className="project-library-actions">
          <button disabled={!ready || !selected || Boolean(connectionError(node, selected)) || node.id === selected.id}
            onClick={() => actions.current.onReference(currentProject(), node)} title={selected ? '引用到 ' + selected.title : '请先选中生成节点'}>引用</button>
          {node.src && <button onClick={() => actions.current.onDownload(node)}>下载</button>}
          {here && <select aria-label={'移动素材 ' + node.title} value={directory} disabled={node.job?.status === 'running'}
            onChange={e => actions.current.onMove(node.id, e.target.value)}>
            {folders.map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
        </div>
      </article>;
    });
  }, [items, folders, index, selected, id]);
  return <aside className="studio-library project-library" aria-label="项目素材库" data-canvas-ui>
    <header><h2>素材库</h2><div><button aria-label="网格视图" aria-pressed={grid} onClick={()=>setGrid(true)}><LayoutGrid size={15}/></button><button aria-label="列表视图" aria-pressed={!grid} onClick={()=>setGrid(false)}><List size={15}/></button><button aria-label="关闭素材列表" onClick={onClose}><X size={16}/></button></div></header>
    <nav aria-label="素材项目范围">{[['local','本项目'],['cross','跨项目']].map(([id,label])=><button key={id} aria-pressed={scope===id} onClick={()=>{setScope(id);setFolder(null);setAdding(false);}}>{label}</button>)}</nav>
    <div className="project-library-search"><label><Search size={14}/><input aria-label="搜索画布素材" placeholder="搜索素材" value={query} onChange={e=>setQuery(e.target.value)}/></label><button aria-label="筛选素材类型" aria-expanded={filters} onClick={()=>setFilters(!filters)}><SlidersHorizontal size={15}/></button>{scope==='local'&&<button aria-label="新建素材文件夹" aria-expanded={adding} onClick={()=>setAdding(!adding)}><Plus size={17}/></button>}</div>
    {filters&&<select aria-label="素材类型筛选" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部类型</option><option value="image">图片</option><option value="video">视频</option><option value="audio">音频</option><option value="text">文字</option></select>}
    {adding&&<form onSubmit={e=>{e.preventDefault();const value=name.trim().slice(0,40);if(!value)return;onCreateFolder(value);setFolder(value);setName('');setAdding(false);}}><input autoFocus aria-label="文件夹名称" maxLength={40} value={name} onChange={e=>setName(e.target.value)} placeholder="文件夹名称"/><button type="submit" disabled={!name.trim()}>创建</button></form>}
    <div className="project-library-path">{folder?<button onClick={()=>setFolder(null)}><ArrowLeft size={13}/>{folder}</button>:<strong>{query||filter!=='all'?'搜索结果':'全部'}</strong>}<button aria-label="按名称排序" aria-pressed={sort} onClick={()=>setSort(!sort)}>A↓Z</button></div>
    <div className={'project-library-content'+(grid?' is-grid':'')}>
      {content}
    </div>
    {scope==='local'&&<footer><button onClick={()=>input.current?.click()}><Upload size={14}/>上传到{folder||'素材库'}</button><small>选中生成节点后，可引用素材</small></footer>}
    <input ref={input} type="file" multiple hidden aria-label="上传到素材文件夹" accept="image/*,video/mp4,video/webm,audio/*" onChange={e=>{onUpload(Array.from(e.target.files||[]),folder||undefined);e.target.value='';}}/>
  </aside>;
}
