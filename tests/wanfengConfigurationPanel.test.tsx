// @vitest-environment jsdom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Panel from '../client/src/components/ChannelModelConfigurationPanel';
import { defaultRoutingLimits } from '../shared/modelRouting';

const api = vi.hoisted(() => ({
  getChannelModelConfigurations: vi.fn(), getAuthorizedChannelModels: vi.fn(), saveChannelModelConfiguration: vi.fn(),
}));
vi.mock('../client/src/api/admin', () => ({ adminApi: api }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const existing = { modelId: 'local', upstreamModel: 'mapped', displayName: '本站视频', capabilities: ['video'],
  editable: true, enabled: true, limits: defaultRoutingLimits() };
const config = { canAdd: true, canSync: true, protocol: 'wanfeng', version: '123', models: [existing] };
const limits = { ...defaultRoutingLimits(), resolutions: ['1080p', '4k'], ratios: ['21:9'], maxImages: 25, maxVideos: 8 };
function openPanel() {
  api.getChannelModelConfigurations.mockResolvedValue(config);
  api.saveChannelModelConfiguration.mockResolvedValue(config);
  render(<Panel channelId={71} channelName="晚风" channelType="wanfeng" onClose={vi.fn()} onSaved={vi.fn()} onManage={vi.fn()} />);
}

it('reads live limits for an existing mapping without silently applying or saving them', async () => {
  api.getAuthorizedChannelModels.mockResolvedValueOnce([{ id: 'mapped', limits }])
    .mockResolvedValueOnce([{ id: 'next', limits }]).mockRejectedValueOnce(new Error('读取目录失败'));
  openPanel();
  fireEvent.click(await screen.findByText('同步已接入模型'));
  expect(await screen.findByText(/上游当前参数/)).toHaveTextContent('1080p / 4k');
  expect(screen.getByLabelText('可选分辨率')).toHaveValue('720p');
  expect(api.saveChannelModelConfiguration).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('应用最新参数'));
  expect(screen.getByLabelText('可选分辨率')).toHaveValue('1080p,4k');
  expect(screen.getByLabelText('最多参考视频')).toHaveValue(8);
  fireEvent.submit(document.querySelector('#channel-model-form')!);
  await waitFor(() => expect(api.saveChannelModelConfiguration).toHaveBeenCalledWith(71,
    expect.objectContaining({ modelId: 'local', upstreamModel: 'mapped', displayName: '本站视频', limits }), '123'));
  fireEvent.click(screen.getByText('读取晚风公开型号'));
  expect(await screen.findByText(/当前公开目录未列出/)).toBeVisible();
  expect(screen.getByLabelText('上游模型 ID')).toHaveValue('mapped');
  expect(screen.getByRole('option', { name: 'next' })).toBeEnabled();
  fireEvent.click(screen.getByText('读取晚风公开型号'));
  expect(await screen.findByText('读取目录失败')).toBeVisible();
  expect(screen.queryByRole('option', { name: 'next' })).toBeNull();
});

it('lists new and mapped IDs together and uses the selected upstream limits for a new mapping', async () => {
  api.getAuthorizedChannelModels.mockResolvedValue([{ id: 'mapped', limits }, { id: 'new-video', limits },
    { id: 'partial', unavailableReason: '缺少画幅' }]);
  openPanel();
  fireEvent.click(await screen.findByText('添加新模型'));
  fireEvent.click(screen.getByText('读取晚风公开型号'));
  expect(await screen.findByRole('option', { name: 'mapped（已映射）' })).toBeDisabled();
  expect(screen.getByRole('option', { name: 'partial（暂不可配置）' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('上游模型 ID'), { target: { value: 'new-video' } });
  expect(screen.getByLabelText('本站 API 模型 ID')).toHaveValue('new-video');
  expect(screen.getByLabelText('可选比例')).toHaveValue('21:9');
  expect(screen.getByLabelText('最多参考图')).toHaveValue(25);
  expect(api.saveChannelModelConfiguration).not.toHaveBeenCalled();
});
