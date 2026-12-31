import { adminApi } from '../api/admin';

type Props = {
  channelId: number;
  selected: {modelId:string; publicName?:string; removal?:{version:string; count:number}} | null;
  disabled: boolean;
  setBusy: (value:boolean)=>void;
  setError: (message:string)=>void;
  setNotice: (message:string)=>void;
  onRemoved: () => Promise<void>;
};

export default function PanelModelActions({channelId,selected,disabled,setBusy,setError,setNotice,onRemoved}:Props) {
  if (!selected?.removal) return null;
  const {modelId,removal} = selected;
  const label = selected.publicName || modelId;
  async function remove(action:'delete'|'detach') {
    const prompt = action === 'delete'
      ? `确定全局删除「${label}」？将移除全部 ${removal.count} 个渠道的关联、规格、价格和访问权限。历史任务和流水保留，重新添加后需重新定价和启用。`
      : `确定解除「${label}」与当前渠道的关联？保留模型、价格和其他渠道。解除最后一个关联后模型将停用。`;
    if (disabled || !window.confirm(prompt)) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await adminApi.removeChannelModelConfiguration(channelId,modelId,action,removal.version);
      const done = action === 'delete' ? `已删除「${label}」，可重新添加相同 ID。` : `已解除「${label}」与当前渠道的关联。`;
      try { await onRemoved(); setNotice(done); }
      catch { setNotice(done + ' 模型列表刷新失败，请重新打开面板。'); }
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap gap-2">
    <button type="button" className="v6k-button" disabled={disabled} onClick={()=>void remove('detach')}>解除关联</button>
    <button type="button" className="v6k-button" style={{color:'var(--v6k-danger, #c24135)'}} disabled={disabled} onClick={()=>void remove('delete')}>删除自定义模型</button>
  </div>;
}
