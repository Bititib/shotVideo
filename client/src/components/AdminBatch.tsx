import { useState } from 'react';
import { adminApi } from '../api/admin';
import { priceSummary, scalePricing } from '../utils/adminPricing';

export default function AdminBatch({ items, kind, onDone, onBusy, hideWhenEmpty = false, onClear }: { items: any[]; kind: 'models' | 'pricing'; onDone: () => void | Promise<void>; onBusy?: (busy: boolean) => void; hideWhenEmpty?: boolean; onClear?: () => void }) {
  const [plan, setPlan] = useState<any[] | null>(null);
  const [percent, setPercent] = useState('10');
  const [mode, setMode] = useState('scale');
  const [amount, setAmount] = useState('');
  const [output, setOutput] = useState('');
  const [billingType, setBillingType] = useState('per_call');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Array<{ name: string; error?: string }>>([]);
  const [error, setError] = useState('');
  const preview = (active?: number) => {
    setError(''); setResults([]);
    try {
      if (kind === 'pricing' && mode === 'fixed' && (!amount.trim() || !Number.isFinite(Number(amount)) || Number(amount) < 0 || (billingType === 'per_token' && (!output.trim() || !Number.isFinite(Number(output)) || Number(output) < 0)))) throw Error('请填写非负的有效单价；Token 计费需同时填写输出价格');
      if (kind === 'pricing' && mode === 'scale' && items.some(item => !item.configured && !item.inherited)) throw Error('未配置价格的模型请使用“设置统一价格”');
      setPlan(items.map(item => ({ id: item.id, model: item.modelPattern, name: item.displayName || item.modelId, before: kind === 'models' ? (item.isActive ? '启用' : '停用') : priceSummary(item), payload: kind === 'models' ? { isActive: active } : mode === 'scale' ? scalePricing(item, percent.trim() ? Number(percent) : NaN) : { modelPattern: item.modelPattern, billingType, inputPrice: Number(amount), outputPrice: billingType === 'per_token' ? Number(output) : 0, extraParams: { category: item.category } } })));
    }
    catch (e: any) { setError(e.message); }
  };
  const execute = async () => {
    if (!plan || busy) return;
    setBusy(true); onBusy?.(true); setResults([]);
    const outcomes: Array<{ name: string; error?: string }> = [];
    try {
      for (const row of plan) {
        try { if (kind === 'models') await adminApi.updateModel(row.id, row.payload); else if (row.id === null) await adminApi.createPricing(row.payload); else await adminApi.updatePricing(row.id, row.payload); outcomes.push({ name: row.name }); }
        catch (e: any) { outcomes.push({ name: row.name, error: e.message || '请求失败，请检查实际状态后重试' }); }
        setResults([...outcomes]);
      }
      setPlan(null); await onDone();
    } finally { setBusy(false); onBusy?.(false); }
  };
  if (hideWhenEmpty && items.length === 0 && !plan && !results.length && !error) return null;
  return <section className="admin-panel px-3.5 py-2 mb-3 text-xs border-[var(--earth-primary)]/30" aria-label="批量操作">
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[var(--lx-muted)] tabular-nums">已选 <strong className="text-[var(--earth-primary)]">{items.length}</strong> 条</span>
        {kind === 'models' ? <><button type="button" className="admin-btn-primary admin-compact-btn px-2.5 py-1 text-xs" disabled={!items.length || busy} onClick={() => preview(1)}>批量启用</button><button type="button" className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs" disabled={!items.length || busy} onClick={() => preview(0)}>批量停用</button></> : <>
          <select aria-label="批量价格操作" className="admin-input admin-compact-btn px-2.5 py-1 text-xs" disabled={busy} value={mode} onChange={e => { setMode(e.target.value); setPlan(null); }}><option value="scale">按比例调整</option><option value="fixed">设置统一价格</option></select>
          {mode === 'scale' ? <label className="inline-flex items-center gap-1.5 text-[var(--lx-muted)]">价格调整 % <input aria-label="价格调整百分比" className="admin-input admin-compact-btn w-20 px-2 py-1 text-xs" type="number" value={percent} disabled={busy} onChange={e => { setPercent(e.target.value); setPlan(null); }} /></label> : <><select aria-label="批量计费方式" className="admin-input admin-compact-btn px-2.5 py-1 text-xs" value={billingType} disabled={busy} onChange={e => { setBillingType(e.target.value); setPlan(null); }}><option value="per_call">元/次</option><option value="per_second">元/秒</option><option value="per_token">元/百万 Token</option><option value="per_character">元/字</option></select><input aria-label="批量单价" placeholder="单价" type="number" min="0" value={amount} disabled={busy} onChange={e => { setAmount(e.target.value); setPlan(null); }} className="admin-input admin-compact-btn w-24 px-2 py-1 text-xs" />{billingType === 'per_token' && <input aria-label="批量输出价格" placeholder="输出单价" type="number" min="0" value={output} disabled={busy} onChange={e => { setOutput(e.target.value); setPlan(null); }} className="admin-input admin-compact-btn w-24 px-2 py-1 text-xs" />}</>}
          <button type="button" className="admin-btn-primary admin-compact-btn px-3 py-1 text-xs" disabled={!items.length || busy} onClick={() => preview()}>预览批量调价</button><span className="text-[11px] text-[var(--lx-muted)]">{mode === 'scale' ? '输入、输出及规格价格同比调整；继承规则将创建独立价格' : '替换计费方式、单价并清空规格价；未配置模型将创建独立价格'}</span>
        </>}
      </div>
      {onClear && items.length > 0 && <button type="button" disabled={busy} onClick={onClear} className="admin-btn-ghost admin-compact-btn px-2.5 py-1 text-xs">取消选择</button>}
    </div>
    {error && <p role="alert" className="mt-2 rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs text-red-400">{error}</p>}
    {plan && <div className="mt-3 admin-panel-subtle p-3.5">
      <p className="font-medium text-[var(--lx-text)]">即将修改以下 {plan.length} 条，确认后立即生效：</p>
      {plan.some(row => row.model === '*') && <p className="mt-1 text-amber-500">包含全局默认规则，将影响继承该规则的模型。</p>}
      <ul className="max-h-52 overflow-auto my-2.5 space-y-1 text-[var(--lx-muted)]">{plan.map(row => <li key={row.model || row.id}><span className="text-[var(--lx-text)]">{row.name}</span>：{row.before} → {kind === 'models' ? (row.payload.isActive ? '启用' : '停用') : priceSummary({ ...row.payload, configured: true })}</li>)}</ul>
      <div className="flex items-center gap-2"><button type="button" className="admin-btn-primary admin-compact-btn px-3 py-1 text-xs" disabled={busy} onClick={() => void execute()}>{busy ? `执行中 ${results.length}/${plan.length}` : '确认执行'}</button><button type="button" className="admin-btn-ghost admin-compact-btn px-3 py-1 text-xs" disabled={busy} onClick={() => setPlan(null)}>取消</button></div>
    </div>}
    {results.length > 0 && <div role="status" className="mt-2.5 admin-panel-subtle px-3 py-2 text-xs"><p>成功 {results.filter(row => !row.error).length} 条，失败 {results.filter(row => row.error).length} 条</p>{results.some(row => row.error) && <ul className="mt-1 space-y-0.5 text-red-400">{results.filter(row => row.error).map((row, index) => <li key={index}>{row.name}：{row.error}</li>)}</ul>}</div>}
  </section>;
}
