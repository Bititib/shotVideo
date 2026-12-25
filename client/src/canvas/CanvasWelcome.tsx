import { ArrowUpRight, ChevronRight, Image, LayoutTemplate, Loader2, MousePointerClick, Upload, Video } from 'lucide-react';
import BrandMark from '../components/BrandMark';

const templates = [
  { id: 'story', title: '短片分镜', description: '规划镜头与运镜' },
  { id: 'product', title: '产品视觉', description: '搭建产品展示场景' },
  { id: 'mood', title: '灵感情绪板', description: '收集色彩与质感' },
] as const;

interface CanvasWelcomeProps {
  phone: boolean;
  importing: boolean;
  onCreate: (kind: 'image' | 'video' | 'text') => void;
  onImport: () => void;
  onTemplate: (type: typeof templates[number]['id']) => void;
}

export default function CanvasWelcome({ phone, importing, onCreate, onImport, onTemplate }: CanvasWelcomeProps) {
  const Arrow = phone ? ChevronRight : ArrowUpRight;
  return <section className="canvas-welcome" data-canvas-ui aria-label="开始创作"
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    <div className="canvas-welcome-logo"><BrandMark size={77} /></div>
    <h1>今天，想创作什么？</h1>
    <p className="canvas-welcome-intro">
      <button type="button" aria-label="记下一个想法" title="记下一个想法" onClick={() => onCreate('text')}>
        {phone ? '从一个想法出发' : '用文字'}
      </button>{phone ? '，或导入已有素材' : '生成图片和视频，或从已有素材开始'}
    </p>
    <div className="canvas-welcome-actions">
      <button type="button" className="start-image" onClick={() => onCreate('image')}>
        <Image size={phone ? 24 : 21} />生成图片
      </button>
      <button type="button" className="start-video" onClick={() => onCreate('video')}>
        <Video size={phone ? 26 : 23} />生成视频
      </button>
      <button type="button" onClick={onImport} disabled={importing} aria-busy={importing}>
        {importing ? <Loader2 className="studio-spin" size={phone ? 24 : 20} /> : <Upload size={phone ? 24 : 20} />}
        {importing ? '导入中…' : '导入素材'}
      </button>
    </div>
    <h2><LayoutTemplate size={16} />从模板开始</h2>
    <div className="canvas-welcome-templates">
      {templates.map(({ id, title, description }) =>
        <button key={id} type="button" onClick={() => onTemplate(id)}>
          <img src={`/brand/canvas-${id}.webp`} alt="" width={560} height={371} draggable={false} />
          <span><strong>{title}</strong><small>{description}</small></span>
          <Arrow size={18} />
        </button>)}
    </div>
    {!phone && <p className="canvas-welcome-hint">
      <MousePointerClick size={15} />双击空白处添加节点 · 左键框选 · 按住空格拖动画布
    </p>}
  </section>;
}
