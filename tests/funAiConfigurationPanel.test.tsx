// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Panel from '../client/src/components/ChannelModelConfigurationPanel';
import type { ChannelModelDraft } from '../shared/channelModelConfiguration';
import { defaultRoutingLimits } from '../shared/modelRouting';

const api = vi.hoisted(() => ({
  getChannelModelConfigurations: vi.fn(), getAuthorizedChannelModels: vi.fn(),
  saveChannelModelConfiguration: vi.fn(), previewChannelModelRequest: vi.fn(), syncChannelModels: vi.fn(),
}));
vi.mock('../client/src/api/admin', () => ({ adminApi: api }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const config = { funai: true, canAdd: true, canSync: true, version: 'before', models: [] };
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const toggle = (label: string) => fireEvent.click(screen.getByLabelText(label));

async function openDraft(upstream: string) {
  api.getChannelModelConfigurations.mockResolvedValue(config);
  api.saveChannelModelConfiguration.mockImplementation(async (_: number, draft: ChannelModelDraft) => ({
    ...config, version: 'after', models: [{ ...draft, capabilities: [draft.kind], enabled: false, editable: true, custom: true }],
  }));
  render(<Panel channelId={23} channelName="QQ-Fecher" channelType="funai" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: '添加新模型' }));
  expect(screen.queryByRole('option', { name: '文本' })).toBeNull();
  expect(screen.queryByText('读取已授权的上游型号')).toBeNull();
  change('本站 API 模型 ID', 'new-model');
  change('显示名称', '新型号');
  change('上游模型 ID', upstream);
}

it('previews and saves a manual video, including independent frames, without requiring an authorized catalog', async () => {
  await openDraft('new-video');
  expect(screen.queryByLabelText('最多参考音频')).toBeNull();
  expect(screen.queryByLabelText('最多参考视频')).toBeNull();
  change('可选分辨率', '720p,1080p');
  change('可选比例', '16:9，9:16');
  change('最多参考图', '2');
  change('时长规则', 'options');
  change('可选时长', '5,10');
  expect(screen.getByLabelText('独立尾帧')).toBeDisabled();
  toggle('独立首帧');
  toggle('独立尾帧');
  click('请求体样例');
  toggle('样例首帧');
  toggle('样例尾帧');
  change('样例时长', '10');
  api.previewChannelModelRequest.mockResolvedValue({ method: 'POST', path: '/v1/videos', body: { model: 'new-video', seconds: 10 } });
  click('生成请求体样例');
  await screen.findByText('/v1/videos');
  const expected = {
    modelId: 'new-model', upstreamModel: 'new-video', kind: 'video', funai: { protocol: 'videos' },
    limits: expect.objectContaining({
      maxImages: 2, maxVideos: 0, maxAudios: 0, firstFrame: true, lastFrame: true,
      ratios: ['16:9', '9:16'], resolutions: ['720p', '1080p'],
      duration: { mode: 'options', min: 5, max: 10, step: 1, values: [5, 10] },
    }),
  };
  expect(api.previewChannelModelRequest).toHaveBeenCalledWith(23, expect.objectContaining(expected), { firstFrame: true, lastFrame: true, seconds: 10 });
  click('参数与媒体');
  click('添加模型');
  await screen.findByText('已停用');
  expect(api.saveChannelModelConfiguration).toHaveBeenCalledWith(23, expect.objectContaining(expected), 'before');
  expect(api.getAuthorizedChannelModels).not.toHaveBeenCalled();
  expect(screen.getByLabelText('独立尾帧')).toBeChecked();
  expect(screen.getByLabelText('可选时长')).toHaveValue('5,10');
  expect(screen.getByRole('button', { name: '同步已接入模型' })).toBeEnabled();
});

it.each(['images', 'gemini'])('saves and reopens the %s image protocol without leaking video or incompatible image options', async protocol => {
  await openDraft('new-image');
  toggle('独立首帧');
  change('生成类型', 'image');
  expect(screen.queryByLabelText('独立首帧')).toBeNull();
  toggle('high');
  if (protocol === 'gemini') {
    change('接入协议', 'gemini');
    expect(screen.queryByLabelText('high')).toBeNull();
  }
  change('可选分辨率', '1K,2K,4K');
  change('可选比例', '1:1,3:2');
  change('最多参考图', '3');
  change('最多输出图片', '4');
  click('添加模型');
  await screen.findByText('已停用');
  const originalDraft = api.saveChannelModelConfiguration.mock.calls[0][1];
  expect(originalDraft).not.toHaveProperty('originalModelId');
  expect(originalDraft).toMatchObject({
    kind: 'image', funai: { protocol }, upstreamModel: 'new-image', modelId: 'new-model',
    limits: { firstFrame: false, maxImages: 3, maxOutputs: 4, resolutions: ['1K', '2K', '4K'], qualities: protocol === 'gemini' ? [] : ['high'] },
  });
  expect(screen.getByLabelText('接入协议')).toHaveValue(protocol);
  expect(screen.getByLabelText('生成类型')).toBeDisabled();
  expect(screen.getByLabelText('本站 API 模型 ID')).toHaveAttribute('readonly');
  change('显示名称', '改名');
  click('保存配置');
  await waitFor(() => expect(api.saveChannelModelConfiguration).toHaveBeenLastCalledWith(23,
    expect.objectContaining({ ...originalDraft, displayName: '改名', originalModelId: originalDraft.modelId }), 'after'));
  await screen.findByText('模型配置已保存。');
  click('添加新模型');
  change('本站 API 模型 ID', originalDraft.modelId);
  change('上游模型 ID', 'another-provider-model');
  change('显示名称', '其他型号');
  change('可选分辨率', '720p');
  change('可选比例', '16:9');
  click('添加模型');
  expect(await screen.findByRole('alert')).toHaveTextContent('本站 API 模型 ID 已存在');
  expect(api.saveChannelModelConfiguration).toHaveBeenCalledTimes(2);
  expect(api.getAuthorizedChannelModels).not.toHaveBeenCalled();
});

it('applies known upstream specifications only on request and resets old multimedia fields when switching to a Gemini preset', async () => {
  await openDraft('minimax-h3');
  change('最多参考图', '1');
  expect(screen.getByLabelText('最多参考图')).toHaveValue(1);
  click('填入该型号规格');
  expect(screen.getByLabelText('最多参考音频')).toHaveValue(3);
  expect(screen.getByLabelText('独立尾帧')).toBeChecked();
  expect(screen.getByLabelText('可选分辨率')).toHaveValue('1440p');
  change('上游模型 ID', 'nano-banana-pro');
  expect(screen.getByLabelText('可选分辨率')).toHaveValue('1440p');
  click('填入该型号规格');
  expect(screen.getByLabelText('生成类型')).toHaveValue('image');
  expect(screen.getByLabelText('接入协议')).toHaveValue('gemini');
  expect(screen.getByLabelText('最多参考图')).toHaveValue(14);
  click('添加模型');
  await screen.findByText('已停用');
  expect(api.saveChannelModelConfiguration.mock.calls[0][1]).toMatchObject({
    kind: 'image', modelId: 'new-model', upstreamModel: 'nano-banana-pro', funai: { protocol: 'gemini' },
    limits: { firstFrame: false, lastFrame: false, maxAudios: 0, maxVideos: 0, qualities: [] },
  });
});

it('keeps synchronized models read-only while allowing the admin to add a separate public model', async () => {
  const builtin = { modelId: 'funai-veo-3.1', displayName: 'Veo', upstreamModel: 'veo-3.1', capabilities: ['video'], editable: false, limits: defaultRoutingLimits() };
  api.getChannelModelConfigurations.mockResolvedValue({ ...config, models: [builtin] });
  api.syncChannelModels.mockResolvedValue({ count: 1, added: 0 });
  render(<Panel channelId={23} channelName="QQ-Fecher" channelType="funai" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()} />);
  await screen.findByRole('button', { name: '同步已接入模型' });
  expect(screen.queryByLabelText('上游模型 ID')).toBeNull();
  click('同步已接入模型');
  await screen.findByText('已同步 1 个，新增 0 个。');
  expect(api.syncChannelModels).toHaveBeenCalledWith(23);
  click('添加新模型');
  expect(screen.getByLabelText('上游模型 ID')).toHaveValue('');
  expect(screen.getByLabelText('本站 API 模型 ID')).not.toHaveAttribute('readonly');
});
