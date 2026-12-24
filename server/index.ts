import { startR2Maintenance } from './services/r2Maintenance.js';
import { monitorDiskCapacity } from './services/diskCapacity.js';
import { initGenerationUndo } from './services/generationUndo.js';
import { resumeUndoWindows } from './services/generationUndoRecovery.js';
import { cleanupVideoUploads } from './routes/videoUploads.js';
import { cleanupReferenceImageUploads } from './routes/referenceImages.js';
import { startMusicWorker } from './services/musicGenerationService.js';
import { startImageAnalysisWorker } from './services/imageAnalysisJobs.js';
import { startUpstreamPriceMonitorScheduler } from './services/priceMonitorService.js';
import { startR2UsageCalibrationScheduler } from './services/r2StorageService.js';
import { migrateHussChannelA } from './services/hussChannelAMigration.js';
import { migrateZonghengModelPrefix } from './services/zonghengPrefixMigration.js';
import { retireBlobDrawChannels } from './services/blobDrawRetirementMigration.js';
import { env } from './config/env.js';
import { initDatabase } from './db/seed.js';
import { createApp } from './app.js';

async function main() {
  console.log('🚀 正在启动服务器...');

  // 初始化数据库
  await initDatabase();
  initGenerationUndo();
  migrateZonghengModelPrefix();
  const retiredChannels = retireBlobDrawChannels();
  migrateHussChannelA();
  if (retiredChannels) console.log(`已将 ${retiredChannels} 个 BlobDraw 渠道切换为待配置的 HUSS 渠道`);

  // 创建 Express 应用
  const app = await createApp();

  // 启动
  const server = app.listen(env.PORT, '0.0.0.0', async () => {
    console.log(`✅ 服务器运行于 http://localhost:${env.PORT}`);
    console.log(`📦 环境: ${env.NODE_ENV}`);

    const { startVideoBatchWorker } = await import('./services/videoBatchService.js');
    resumeUndoWindows();
    startVideoBatchWorker();
    startMusicWorker();
    startImageAnalysisWorker();
    startUpstreamPriceMonitorScheduler();
    startR2UsageCalibrationScheduler();
    startR2Maintenance();
    monitorDiskCapacity();
    const { resumeWebImageResults } = await import('./services/webImageResults.js');
    void resumeWebImageResults();
    setInterval(() => { void resumeWebImageResults(); }, 30_000);
    const { resumePidoiImages } = await import('./services/pidoiImageWorker.js');
    void resumePidoiImages().catch(error => console.error('[pidoi-image-recover]', error.message));
    setInterval(() => { void resumePidoiImages().catch(error => console.error('[pidoi-image-recover]', error.message)); }, 10_000);

    // 监听端口后再恢复队列，确保 HM 能访问本站托管的参考素材。
    try {
      const { resumeAllPendingVideoTasks } = await import('./routes/video.js');
      resumeAllPendingVideoTasks();
      setInterval(() => {
        resumeAllPendingVideoTasks();
      }, 60_000);
      const { ComicDramaQueueService } = await import('./services/comicDramaQueueService.js');
      ComicDramaQueueService.resumePending();
      setInterval(() => ComicDramaQueueService.resumePending(), 60_000);
    } catch (e: any) {
      console.error('⚠️ [video-recover] 恢复视频任务失败:', e.message);
    }
  });
  // Requests are bounded per chunk. Legacy direct multipart clients also get a finite transfer window.
  server.requestTimeout = 2 * 60 * 60_000;
  const cleanInbox = () => cleanupVideoUploads().catch(e => console.error('[upload-cleanup]', e.message));
  void cleanInbox();
  setInterval(cleanInbox, 3600_000).unref();
  const cleanImages = () => cleanupReferenceImageUploads().catch(e => console.error('[image-upload-cleanup]', e.message));
  void cleanImages();
  setInterval(cleanImages, 5 * 60_000).unref();
}

main().catch(err => {
  console.error('❌ 启动失败:', err);
  process.exit(1);
});
