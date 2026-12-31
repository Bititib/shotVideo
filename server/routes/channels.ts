import { configureSunoChannel } from '../services/musicModelRegistry.js';
import { SunoError } from '../services/sunoMusicAdapter.js';
import { listMinikeyModelConfigurations, listMinikeyCatalogOptions, previewMinikeyModelRequest, saveMinikeyModelConfiguration } from '../services/minikeyModelConfigurationService.js';
import { MegabyApiError } from '../services/megabyVideoAdapter.js';
import { Router, Response } from 'express';
import { HussApiError } from '../services/hussVideoAdapter.js';
import { FunAiApiError } from '../services/funAiAdapter.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { adminMiddleware } from '../middleware/admin.js';
import { ChannelService } from '../services/channelService.js';
import { VideoRoutingStatsService, type VideoRoutingStatsPeriod } from '../services/videoRoutingStatsService.js';
import { listV6kModelConfigurations, previewV6kModelRequest, saveV6kModelConfiguration } from '../services/v6kModelConfigurationService.js';
import { listSiYueTianModelConfigurations, listSiYueTianVideoCatalog,
  previewSiYueTianModelRequest, saveSiYueTianModelConfiguration } from '../services/siYueTianModelConfigurationService.js';
import { withPanelActions, removeChannelModelConfiguration, listAuthorizedChannelModels, listChannelModelConfigurations, previewAuthorizedChannelModelRequest, saveChannelModelConfiguration } from '../services/channelModelConfigurationService.js';

import { listZhiyingModelConfigurations, listZhiyingCatalogOptions, previewZhiyingModelRequest, renameZhiyingModel, saveZhiyingModelConfiguration } from '../services/zhiyingModelConfigurationService.js';

const router = Router();
router.use(authMiddleware, adminMiddleware);

router.get('/:id/minikey-models', (req,res) => {
  try { res.json(withPanelActions(Number(req.params.id), listMinikeyModelConfigurations(Number(req.params.id)))); } catch (e) { channelOperationError(res,e); }
});
router.get('/:id/minikey-models/catalog', async (req,res) => {
  try { res.json(await listMinikeyCatalogOptions(Number(req.params.id))); } catch (e) { channelOperationError(res,e); }
});
router.post('/:id/minikey-models/preview', async (req,res) => {
  try { res.json(await previewMinikeyModelRequest(Number(req.params.id),req.body?.draft)); } catch (e) { channelOperationError(res,e); }
});
router.put('/:id/minikey-models', async (req,res) => {
  try { res.json(withPanelActions(Number(req.params.id), await saveMinikeyModelConfiguration(Number(req.params.id),req.body?.draft,req.body?.version))); } catch (e) { channelOperationError(res,e); }
});

// 获取渠道列表
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    res.json(ChannelService.getChannels());
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// 高频刷新只读取并发运行态，不重复传输完整渠道配置。
router.get('/runtime-status', (req: AuthRequest, res: Response) => {
  try {
    res.json(ChannelService.getRuntimeStatus());
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取渠道运行状态失败' });
  }
});

// 仅管理员可见的视频分流渠道统计。
router.get('/routing-stats', (req: AuthRequest, res: Response) => {
  try {
    const requestedPeriod = String(req.query.period || 'all');
    const period: VideoRoutingStatsPeriod = ['all', '24h', '7d', '30d'].includes(requestedPeriod)
      ? requestedPeriod as VideoRoutingStatsPeriod
      : 'all';
    res.json(VideoRoutingStatsService.getStats(period));
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取分流渠道统计失败' });
  }
});

// 新增渠道
router.post('/', async (req: AuthRequest, res: Response) => {
  try {
    const id = ChannelService.createChannel(req.body);
    res.json({ message: '创建成功', id });
  } catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

// 编辑渠道
router.put('/:id', async (req: AuthRequest, res: Response) => {
  try {
    ChannelService.updateChannel(parseInt(req.params.id), req.body);
    res.json({ message: '更新成功' });
  } catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

// 手动启动或停止 HM Studio 渠道下的单个 API Key
router.put('/:id/api-keys/:keyId/status', async (req: AuthRequest, res: Response) => {
  try {
    ChannelService.setHmStudioKeyStatus(
      parseInt(req.params.id),
      parseInt(req.params.keyId),
      Number(req.body?.status) === 1 ? 1 : 0,
    );
    res.json({ message: Number(req.body?.status) === 1 ? 'API Key 已启动' : 'API Key 已停止' });
  } catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

// 删除渠道
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    ChannelService.deleteChannel(parseInt(req.params.id));
    res.json({ message: '删除成功' });
  } catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

// Upstream authentication is independent of the administrator's website session.
function channelOperationError(res: Response, error: any) {
  if (error instanceof SunoError) return res.status(502).json({ error: error.message });
  if (error instanceof MegabyApiError) return res.status(502).json({ error: error.message, code: error.code, upstreamStatus: error.upstreamStatus });
  if (error instanceof FunAiApiError) {
    return res.status(502).json({ error: error.message, code: 'UPSTREAM_ERROR', upstreamStatus: error.status });
  }
  if (error instanceof HussApiError) {
    return res.status(502).json({ error: error.message, code: 'UPSTREAM_ERROR', upstreamStatus: error.status });
  }
  return res.status(error.status || 500).json({ error: error.message });
}

router.get('/:id/model-configurations', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try { res.json(listChannelModelConfigurations(Number(req.params.id))); }
  catch (error) { channelOperationError(res, error); }
});

router.get('/:id/model-configurations/catalog', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try { res.json(await listAuthorizedChannelModels(Number(req.params.id))); }
  catch (error) { channelOperationError(res, error); }
});
router.post('/:id/model-configurations/preview', async (req, res) => {
  try { res.json(await previewAuthorizedChannelModelRequest(Number(req.params.id), req.body?.draft, req.body?.sample)); }
  catch (error) { channelOperationError(res, error); }
});

router.post('/:id/model-configurations/remove', (req, res) => {
  try {
    res.json(removeChannelModelConfiguration(Number(req.params.id), req.body?.modelId, req.body?.action, req.body?.version));
  } catch (error) { channelOperationError(res, error); }
});

router.put('/:id/model-configurations', async (req, res) => {
  try { res.json(await saveChannelModelConfiguration(Number(req.params.id), req.body?.draft, req.body?.version)); }
  catch (error) { channelOperationError(res, error); }
});

router.get('/:id/siyuetian-models', (req, res) => {
  try { res.json(withPanelActions(Number(req.params.id), listSiYueTianModelConfigurations(Number(req.params.id)))); }
  catch (error) { channelOperationError(res, error); }
});
router.get('/:id/siyuetian-models/catalog', async (req, res) => {
  try { res.json(await listSiYueTianVideoCatalog(Number(req.params.id))); }
  catch (error) { channelOperationError(res, error); }
});
router.post('/:id/siyuetian-models/preview', (req, res) => {
  try { res.json(previewSiYueTianModelRequest(Number(req.params.id), req.body?.draft, req.body?.sample)); }
  catch (error) { channelOperationError(res, error); }
});
router.put('/:id/siyuetian-models', async (req, res) => {
  try { res.json(withPanelActions(Number(req.params.id), await saveSiYueTianModelConfiguration(Number(req.params.id), req.body?.draft, req.body?.version, req.body?.originalModelId))); }
  catch (error) { channelOperationError(res, error); }
});

router.get('/:id/v6k-models', (req, res) => {
  try { res.json(withPanelActions(Number(req.params.id), listV6kModelConfigurations(Number(req.params.id)))); }
  catch (error) { channelOperationError(res, error); }
});

router.post('/:id/v6k-models/preview', (req, res) => {
  try { res.json(previewV6kModelRequest(Number(req.params.id), req.body?.draft, req.body?.sample)); }
  catch (error) { channelOperationError(res, error); }
});

router.put('/:id/v6k-models', async (req, res) => {
  try { res.json(withPanelActions(Number(req.params.id), await saveV6kModelConfiguration(Number(req.params.id), req.body?.draft, req.body?.version))); }
  catch (error) { channelOperationError(res, error); }
});

router.get('/:id/zhiying-models', (req, res) => {
  try { res.json(withPanelActions(Number(req.params.id), listZhiyingModelConfigurations(Number(req.params.id)))); }
  catch (error) { channelOperationError(res, error); }
});
router.get('/:id/zhiying-models/catalog', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await listZhiyingCatalogOptions(Number(req.params.id))); }
  catch (error) { channelOperationError(res, error); }
});
router.post('/:id/zhiying-models/preview', async (req, res) => {
  try { res.json(await previewZhiyingModelRequest(Number(req.params.id), req.body?.draft)); }
  catch (error) { channelOperationError(res, error); }
});
router.put('/:id/zhiying-models/name', (req, res) => {
  try {
    const channelId = Number(req.params.id);
    const { modelId, publicName, version } = req.body ?? {};
    res.json(withPanelActions(channelId, renameZhiyingModel(channelId, modelId, publicName, version)));
  } catch (error) { channelOperationError(res, error); }
});
router.put('/:id/zhiying-models', async (req, res) => {
  try { res.json(withPanelActions(Number(req.params.id), await saveZhiyingModelConfiguration(Number(req.params.id), req.body?.draft, req.body?.version))); }
  catch (error) { channelOperationError(res, error); }
});

router.put('/:id/suno-setup', async (req, res) => {
  try {
    const result = await configureSunoChannel(Number(req.params.id), req.body?.apiKey);
    res.setHeader('Cache-Control', 'no-store').json(result);
  } catch (error) {
    channelOperationError(res, error);
  }
});

// 测试渠道连通性
router.post('/:id/test', async (req: AuthRequest, res: Response) => {
  try {
    const result = await ChannelService.testChannel(parseInt(req.params.id));
    res.json(result);
  } catch (err: any) { channelOperationError(res, err); }
});

// 从上游同步当前可用模型
router.post('/:id/sync-models', async (req: AuthRequest, res: Response) => {
  try {
    const result = await ChannelService.syncModels(parseInt(req.params.id));
    res.json(result);
  } catch (err: any) { channelOperationError(res, err); }
});

export default router;
