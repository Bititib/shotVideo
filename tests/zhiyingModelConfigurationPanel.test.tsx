// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ZhiyingModelConfigurationPanel from '../client/src/components/ZhiyingModelConfigurationPanel';
import { defaultRoutingLimits } from '../shared/modelRouting';

const api = vi.hoisted(() => ({ list: vi.fn(), catalog: vi.fn(), save: vi.fn(), preview: vi.fn(), rename: vi.fn() }));
vi.mock('../client/src/api/admin', () => ({ adminApi: { getZhiyingModelConfigurations: api.list, getZhiyingModelCatalog: api.catalog,
  saveZhiyingModel: api.save, previewZhiyingModel: api.preview, renameZhiyingModel: api.rename } }));
const limits = { ...defaultRoutingLimits(), defaultSeconds: 5, maxReferences: 30,
  duration: { mode: 'options' as const, min: 5, max: 10, step: 1, values: [5, 10] } };
beforeEach(() => {
  vi.resetAllMocks(); api.list.mockResolvedValue([]);
  api.catalog.mockResolvedValue({ options: [{ id: 'real-upstream', profile: { limits, promptMax: 20000 } },
    { id: 'unverified-upstream', reason: '协议未确认' }], warnings: [] });
  api.preview.mockResolvedValue({ path: '/v1/generations', body: { model: 'real-upstream' } });
  api.save.mockImplementation(async (_id, draft) => ({ ...draft, version: 'saved', editable: true }));
});
afterEach(cleanup);

it.each([
  { modelId: 'Lx-Seedance2.6', oldName: 'Lx-Seedance2.6' },
  { modelId: 'sd-2.5-fullblood', oldName: 'Lx-Seedance2.5-1' },
])('renames $modelId without contacting the catalog and uses the new version on later edits', async ({ modelId, oldName }) => {
  const source = { modelId, upstreamModel: 'real-upstream', limits, enabled: true, routeEnabled: true, editable: true, version: 'before' };
  const renamed = { ...source, publicName: 'Lx-Movie-1', version: 'after' };
  api.list.mockResolvedValue([source]);
  api.rename.mockResolvedValue(renamed);
  const onSaved = vi.fn();
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(oldName) }));
  const name = screen.getByLabelText('本站名称 / API 模型 ID');
  expect(name).toBeEnabled();
  expect(name).toHaveValue(oldName);
  expect(screen.getByText('保存名称')).toBeDisabled();
  fireEvent.change(name, { target: { value: renamed.publicName } });
  expect(screen.getByText('更换上游 / 刷新参数')).toBeDisabled();
  fireEvent.click(screen.getByText('保存名称'));
  await screen.findByText(/名称已保存.*旧 API ID 仍可调用/);
  expect(api.rename).toHaveBeenCalledExactlyOnceWith(4, { modelId, version: 'before', publicName: renamed.publicName });
  expect(api.catalog).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  expect(onSaved).toHaveBeenCalledOnce();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: new RegExp(oldName) })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Lx-Movie-1/ })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue(renamed.publicName);
  expect(screen.getByLabelText('已保存的智赢上游 ID')).toHaveValue(source.upstreamModel);
  fireEvent.click(screen.getByText('更换上游 / 刷新参数'));
  await screen.findByRole('option', { name: 'real-upstream' });
  fireEvent.click(screen.getByText('校验并保存'));
  await screen.findByText(/配置已保存/);
  expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({ modelId, upstreamModel: source.upstreamModel }), 'after');
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue(renamed.publicName);
});

it('validates public names, reports conflicts, and protects unsaved names from navigation', async () => {
  api.list.mockResolvedValue([{ modelId: 'Lx-Original', publicName: 'Lx-Current', upstreamModel: 'existing', limits,
    enabled: true, routeEnabled: true, editable: true, version: 'old', removal: { count: 1, version: 'remove-old' } }]);
  api.rename.mockRejectedValue(new Error('名称已被其他模型使用'));
  const close = vi.fn(), saved = vi.fn();
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={close} onSaved={saved} />);
  fireEvent.click(await screen.findByRole('button', { name: /Lx-Current/ }));
  const name = screen.getByLabelText('本站名称 / API 模型 ID');
  expect(name).toHaveValue('Lx-Current');
  fireEvent.change(name, { target: { value: 'Lx-中文' } });
  expect(screen.getByText('保存名称')).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Lx-');
  expect(screen.getByText('解除关联')).toBeDisabled();
  expect(screen.getByText('删除自定义模型')).toBeDisabled();
  fireEvent.change(name, { target: { value: 'Lx-InUse' } });
  fireEvent.click(screen.getByText('保存名称'));
  await screen.findByText('名称已被其他模型使用');
  expect(name).toHaveValue('Lx-InUse');
  expect(screen.getByRole('button', { name: /Lx-Current/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(screen.getByRole('alertdialog')).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('继续编辑'));
  fireEvent.click(screen.getByText('还原名称'));
  expect(name).toHaveValue('Lx-Current');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(api.catalog).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(close).toHaveBeenCalledOnce();
});

it('reads only local configurations when opening and switching rows, and discards stale catalog responses', async () => {
  const row = { upstreamModel: 'stored', limits, enabled: true, routeEnabled: true, editable: true, version: 'old' };
  api.list.mockResolvedValue([{ ...row, modelId: 'Lx-First' }, { ...row, modelId: 'Lx-Second', editable: false, reason: '保留原配置' }]);
  let finish!: (value: any) => void;
  api.catalog.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<React.StrictMode><ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} /></React.StrictMode>);
  fireEvent.click(await screen.findByRole('button', { name: /Lx-First/ }));
  expect(screen.getByLabelText('已保存的智赢上游 ID')).toHaveValue('stored');
  expect(screen.getByLabelText('默认时长')).toBeDisabled();
  expect(screen.getByText(/生成时使用已保存的规格/)).toBeVisible();
  expect(api.catalog).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('更换上游 / 刷新参数'));
  expect(api.catalog).toHaveBeenCalledTimes(1);
  const signal = api.catalog.mock.calls[0][1];
  fireEvent.click(screen.getByRole('button', { name: /Lx-Second/ }));
  expect(signal.aborted).toBe(true);
  expect(screen.getByText('保留原配置')).toBeVisible();
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toBeDisabled();
  expect(screen.queryByText('保存名称')).not.toBeInTheDocument();
  expect(screen.queryByText('更换上游 / 刷新参数')).not.toBeInTheDocument();
  expect(api.catalog).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByRole('option', { name: 'real-upstream' });
  finish({ options: [{ id: 'stale' }], warnings: [] });
  await waitFor(() => expect(screen.getByRole('option', { name: 'real-upstream' })).toBeEnabled());
  expect(screen.queryByRole('option', { name: 'stale' })).not.toBeInTheDocument();
  expect(api.catalog).toHaveBeenCalledTimes(2);
});

it('does not carry pending catalog requests or unsaved mappings to another channel', async () => {
  api.catalog.mockImplementationOnce(() => new Promise(() => {}));
  const props = { onClose: vi.fn(), onSaved: vi.fn() };
  const { rerender } = render(<ZhiyingModelConfigurationPanel {...props} channelId={4} />);
  fireEvent.click(screen.getByText('添加新模型'));
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-Draft' } });
  const signal = api.catalog.mock.calls[0][1];
  rerender(<ZhiyingModelConfigurationPanel {...props} channelId={5} />);
  await screen.findByText('0 个');
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText('正在读取上游目录…')).not.toBeInTheDocument();
  expect(api.catalog).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByRole('option', { name: 'real-upstream' });
  expect(api.catalog).toHaveBeenLastCalledWith(5, expect.any(AbortSignal));
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('');
});

it('keeps the public 720p selection when explicitly replacing the missing 2.6 line', async () => {
  const modelId='Lx-Seedance2.6', upstreamModel='seedance-2.6-line1-full';
  const transport={createPath:'/v1/seedance26-line1-full/generations',queryPath:'/v1/seedance26-line1-full/generations/{task_id}',pollMs:8000};
  api.list.mockResolvedValue([{modelId,upstreamModel:'seedance-2.6-line1',version:'old',editable:true,enabled:true,routeEnabled:true,
    limits:{...limits,resolutions:['720p'],maxReferences:50}}]);
  api.catalog.mockResolvedValue({options:[{id:upstreamModel,profile:{transport,promptMax:45000,
    limits:{...limits,resolutions:['720p','1080p','2k','4k'],maxReferences:30}}}],warnings:[]});
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Lx-Seedance2.6/ }));
  fireEvent.click(screen.getByText('更换上游 / 刷新参数'));
  await screen.findByRole('option',{name:upstreamModel});
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('智赢上游型号'),{target:{value:upstreamModel}});
  expect(screen.getByText(/默认保留新上游支持的原有规格/)).toBeVisible();
  fireEvent.click(screen.getByText('校验并保存'));
  await waitFor(()=>expect(api.save).toHaveBeenCalledWith(4,expect.objectContaining({modelId,upstreamModel,
    expectedPath:transport.createPath, limits:expect.objectContaining({resolutions:['720p'],maxReferences:30})}),'old'));
});

it('refreshes the same upstream ID and keeps compatible limits, the public ID and route settings', async () => {
  const modelId = 'Lx-Project', upstreamModel = 'new-video';
  const transport = { createPath: '/v1/new-video/generations', queryPath: '/v1/new-video/generations/{task_id}', pollMs: 8000 };
  api.list.mockResolvedValue([{ modelId, upstreamModel, version: 'old', editable: true, routeEnabled: false, enabled: true,
    expectedPath: '/v1/generations', promptMax: 12000,
    limits: { ...limits, ratios: ['9:16','16:9'], maxImages: 3, maxVideos: 4, maxReferences: 7 } }]);
  api.catalog.mockResolvedValue({ options: [{ id: upstreamModel, profile: { transport, promptMax: 45000, adaptiveRequiresVideo: true,
    durationsByResolution: { '720p': [5,15], '1080p': [5,10] },
    limits: { ...limits, resolutions: ['1080p','720p'], ratios: ['16:9', '9:16','adaptive'], maxImages: 10, maxVideos: 2,
      duration: { ...limits.duration, max: 15, values: [5,10,15] } } } }], warnings: [] });
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Lx-Project/ }));
  fireEvent.click(screen.getByText('更换上游 / 刷新参数'));
  await screen.findByText('720p · 5、15 秒');
  expect(screen.getByText('1080p · 5、10 秒')).toBeVisible();
  expect(screen.getByText(/adaptive 比例时需要参考视频/)).toBeVisible();
  expect(screen.getByLabelText(/可选秒数/)).toHaveValue('5,10');
  fireEvent.click(screen.getByText('按原规格刷新参数'));
  expect(screen.getByLabelText(/可选秒数/)).toHaveValue('5');
  expect(screen.getByLabelText(/清晰度（/)).toHaveValue('720p');
  expect(screen.getByLabelText(/比例（/)).toHaveValue('9:16,16:9');
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('校验并保存'));
  await screen.findByText(/配置已保存/);
  expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({ modelId, upstreamModel, expectedPath: transport.createPath,
    promptMax: 12000, enabled: true, routeEnabled: false,
    limits: expect.objectContaining({ maxImages: 3, maxVideos: 2, maxReferences: 7, defaultSeconds: 5 }) }), 'old');
  expect(api.catalog).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('默认时长')).toBeDisabled();
});

it('does not silently expand incompatible sales options on an arbitrary model change', async () => {
  api.list.mockResolvedValue([{ modelId: 'Lx-Video', upstreamModel: 'old', version: 'old', editable: true, enabled: true,
    routeEnabled: true, limits: { ...limits, resolutions: ['480p'], ratios: ['4:3'], defaultSeconds: 7,
      duration: { mode: 'fixed', min: 7, max: 7, step: 1, values: [] } } }]);
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Lx-Video/ }));
  expect(screen.getByLabelText(/可选秒数/)).toHaveValue('7');
  fireEvent.click(screen.getByText('更换上游 / 刷新参数'));
  await screen.findByRole('option', { name: 'real-upstream' });
  fireEvent.change(screen.getByLabelText('智赢上游型号'), { target: { value: 'real-upstream' } });
  expect(screen.getByText(/请补全清晰度/)).toBeVisible();
  expect(screen.getByLabelText(/清晰度（/)).toHaveValue('');
  expect(screen.getByLabelText('默认时长')).toHaveValue(null);
  expect(screen.getByText('校验并保存')).toBeDisabled();
  fireEvent.click(screen.getByText('使用上游全部参数'));
  expect(screen.getByLabelText(/清晰度（/)).toHaveValue('720p');
  expect(screen.getByLabelText('默认时长')).toHaveValue(5);
  expect(screen.getByText('校验并保存')).toBeEnabled();
  expect(api.save).not.toHaveBeenCalled();
});

it('keeps lengthy catalog diagnostics collapsed with the video selection and add form available', async () => {
  const warnings = Array.from({ length: 12 }, (_, i) => `HTTP 200 request_id=req-${i} 已接入型号 ${i} 暂不可用`);
  api.catalog.mockResolvedValue({ options: [{ id: 'real-upstream', profile: { limits, promptMax: 20000 } }], warnings });
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByText('目录已读取，可选择 1 个视频型号。');
  const summary = screen.getByText('已接入型号有 12 条目录提示（展开查看）');
  const details = summary.closest('details')!;
  expect(details).not.toHaveAttribute('open');
  expect(screen.getByText(warnings[0])).not.toBeVisible();
  expect(screen.getByText('添加新模型')).toBeEnabled();
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-Clean' } });
  fireEvent.change(screen.getByLabelText('智赢上游型号'), { target: { value: 'real-upstream' } });
  fireEvent.click(summary);
  expect(details).toHaveAttribute('open');
  expect(screen.getByText(warnings[0])).toBeVisible();
  expect(screen.getByText(warnings[11])).toBeVisible();
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('Lx-Clean');
  fireEvent.click(screen.getByText('校验并保存'));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({ modelId: 'Lx-Clean', upstreamModel: 'real-upstream' }), null));
});
it('loads the authorized catalog, fills limits, previews and saves one public/API name with an independent mapping', async () => {
  const onSaved = vi.fn(); render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByRole('option', { name: 'real-upstream' });
  await waitFor(() => expect(screen.getByText('校验并保存').closest('fieldset')).not.toBeDisabled());
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-Seedance2.5-3' } });
  fireEvent.change(screen.getByLabelText('智赢上游型号'), { target: { value: 'real-upstream' } });
  expect(screen.getByLabelText('默认时长')).toHaveValue(5);
  expect(screen.getByRole('option', { name: /unverified-upstream/ })).toBeDisabled();
  fireEvent.click(screen.getByText('预览上游请求'));
  await waitFor(() => expect(api.preview).toHaveBeenCalledWith(4, expect.objectContaining({ modelId: 'Lx-Seedance2.5-3', upstreamModel: 'real-upstream', limits })));
  await screen.findByText(/以下为本地预览/);
  fireEvent.click(screen.getByText('校验并保存'));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({ modelId: 'Lx-Seedance2.5-3', upstreamModel: 'real-upstream' }), null));
  await screen.findByText(/默认停用/); expect(onSaved).toHaveBeenCalledOnce();
});
it('keeps edits when a save fails and asks before discarding them', async () => {
  api.save.mockRejectedValue(new Error('授权查询期间配置已变化'));
  const close = vi.fn(); render(<ZhiyingModelConfigurationPanel channelId={4} onClose={close} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByRole('option', { name: 'real-upstream' });
  await waitFor(() => expect(screen.getByText('校验并保存').closest('fieldset')).not.toBeDisabled());
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-New' } });
  fireEvent.change(screen.getByLabelText('智赢上游型号'), { target: { value: 'real-upstream' } });
  fireEvent.click(screen.getByText('校验并保存')); await screen.findByRole('alert');
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('Lx-New');
  fireEvent.click(screen.getByText('添加新模型')); await screen.findByRole('alertdialog');
  expect(close).not.toHaveBeenCalled(); fireEvent.click(screen.getByText('继续编辑'));
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('Lx-New');
});

it('keeps local models and manual creation available when the upstream catalog fails', async () => {
  api.list.mockResolvedValue([{ modelId: 'Lx-Existing', upstreamModel: 'existing-upstream', limits,
    enabled: true, routeEnabled: true, editable: true, version: 'original' }]);
  api.catalog.mockRejectedValue(new Error('getaddrinfo ENOTFOUND zhiyingai.xyz'));
  api.save.mockRejectedValue(new Error('上游连接失败，未保存'));
  const onSaved = vi.fn(); render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(await screen.findByRole('button', { name: /Lx-Existing/ }));
  fireEvent.click(screen.getByText('更换上游 / 刷新参数'));
  await screen.findByText('getaddrinfo ENOTFOUND zhiyingai.xyz');
  expect(screen.getByText('1 个')).toBeInTheDocument();
  expect(screen.getByLabelText('智赢上游 ID（手动填写）')).toHaveValue('existing-upstream');
  expect(screen.getByLabelText('默认时长')).toHaveValue(5);
  expect(screen.getByText('添加新模型')).toBeEnabled();
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByText('getaddrinfo ENOTFOUND zhiyingai.xyz');
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-New' } });
  fireEvent.change(screen.getByLabelText('智赢上游 ID（手动填写）'), { target: { value: 'manual-upstream' } });
  fireEvent.change(screen.getByLabelText('清晰度（逗号分隔）'), { target: { value: '720p' } });
  fireEvent.change(screen.getByLabelText('比例（逗号分隔）'), { target: { value: '16:9' } });
  fireEvent.change(screen.getByLabelText('可选秒数（逗号分隔）'), { target: { value: '5,10' } });
  fireEvent.change(screen.getByLabelText('默认时长'), { target: { value: '5' } });
  fireEvent.click(screen.getByText('校验并保存'));
  await screen.findByText('上游连接失败，未保存');
  expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({ modelId: 'Lx-New', upstreamModel: 'manual-upstream',
    limits: expect.objectContaining({ resolutions: ['720p'], ratios: ['16:9'], defaultSeconds: 5, duration: expect.objectContaining({ values: [5,10] }) }) }), null);
  expect(screen.getByLabelText('智赢上游 ID（手动填写）')).toHaveValue('manual-upstream');
  expect(onSaved).not.toHaveBeenCalled();
});

it('does not block creation or closing while a catalog request is pending', async () => {
  let finish!: (value: any) => void;
  api.catalog.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const close = vi.fn(); render(<ZhiyingModelConfigurationPanel channelId={4} onClose={close} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByText('添加新模型'));
  expect(screen.getByText('正在读取上游目录…')).toBeVisible();
  expect(screen.getByRole('button', { name: '关闭' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('手动填写上游 ID'));
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-Pending' } });
  fireEvent.change(screen.getByLabelText('智赢上游 ID（手动填写）'), { target: { value: 'my-model' } });
  finish({ options: [], warnings: [] });
  await screen.findByText('重新读取上游目录');
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('Lx-Pending');
  expect(screen.getByLabelText('智赢上游 ID（手动填写）')).toHaveValue('my-model');
});

it('retries the upstream catalog without losing a manually entered draft', async () => {
  api.catalog.mockRejectedValueOnce(new Error('DNS failed'));
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByText('DNS failed');
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-Manual' } });
  fireEvent.change(screen.getByLabelText('智赢上游 ID（手动填写）'), { target: { value: 'real-upstream' } });
  fireEvent.change(screen.getByLabelText('默认时长'), { target: { value: '7' } });
  fireEvent.click(screen.getByText('重新读取上游目录'));
  await screen.findByText('填入该型号的上游参数');
  expect(screen.queryByText('DNS failed')).not.toBeInTheDocument();
  expect(screen.getByLabelText('默认时长')).toHaveValue(7);
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('Lx-Manual');
  fireEvent.click(screen.getByText('填入该型号的上游参数'));
  expect(screen.getByLabelText('默认时长')).toHaveValue(5);
  fireEvent.click(screen.getByText('校验并保存'));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({ modelId: 'Lx-Manual', upstreamModel: 'real-upstream', limits }), null));
});

it('distinguishes a local configuration read failure from an empty model list and allows retry', async () => {
  api.list.mockRejectedValueOnce(new Error('本地列表读取失败'));
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText('读取失败');
  expect(screen.queryByText('0 个')).not.toBeInTheDocument();
  expect(screen.getByText('添加新模型')).toBeEnabled();
  fireEvent.click(screen.getByText('添加新模型'));
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'), { target: { value: 'Lx-Retry' } });
  fireEvent.click(screen.getByText('重试已有配置'));
  await screen.findByText('0 个');
  expect(screen.getByLabelText('本站名称 / API 模型 ID')).toHaveValue('Lx-Retry');
});

it('shows dedicated paths and supports local prompt limits without retaining them on a model change',async()=>{
  const transport={createPath:'/v1/sample/generations',queryPath:'/v1/sample/generations/{task_id}',pollMs:8000};
  api.catalog.mockResolvedValue({options:[
    {id:'muse',profile:{limits,promptMax:20000,localPromptLimit:true}},
    {id:'sample',profile:{limits,promptMax:4000,transport}}
  ],warnings:[]});
  render(<ZhiyingModelConfigurationPanel channelId={4} onClose={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByText('添加新模型'));
  await screen.findByRole('option',{name:'muse'});
  fireEvent.change(screen.getByLabelText('本站名称 / API 模型 ID'),{target:{value:'Lx-Sample'}});
  const select=screen.getByLabelText('智赢上游型号');
  fireEvent.change(select,{target:{value:'muse'}});
  expect(screen.getByText(/上游未声明提示词上限/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/本站提示词上限/),{target:{value:'25000'}});
  fireEvent.click(screen.getByText('预览上游请求'));
  await waitFor(()=>expect(api.preview).toHaveBeenCalledWith(4,expect.objectContaining({promptMax:25000})));
  fireEvent.change(select,{target:{value:'sample'}});
  expect(screen.getByText('GET '+transport.queryPath)).toBeVisible();
  expect(screen.getByLabelText(/本站提示词上限/)).toHaveValue(4000);
  fireEvent.click(screen.getByText('校验并保存'));
  await waitFor(()=>expect(api.save).toHaveBeenCalledWith(4,expect.objectContaining({expectedPath:transport.createPath,promptMax:4000}),null));
});
