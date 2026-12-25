import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { edgeEnabled, transferMedia, edgeRecord, existingTransfer } from './r2Edge.js';
import { mediaFetch, edgeTransport } from './mediaTransport.js';
import { fetchHussVideoContent } from './hussVideoAdapter.js';
import { fetchMuyeContent } from './muyeAdapter.js';
import type { ZhiyingTransport } from '../../shared/zhiyingModelConfiguration.js';
import { isMinikeyChannel, fetchMinikeyFile, minikeyCredential } from './minikeyAdapter.js';
import { isHussChannel } from './hussVideoAdapter.js';
import { downloadYinhe, matchesYinheCredential } from './yinheVideoAdapter.js';
import { fetchPokooVideoContent, isPokooChannel } from './pokooAdapter.js';
import { fetchMaxforaiVideoContent, isMaxforaiChannel } from './maxforaiAdapter.js';
import { fetchXdealContent, isXdealChannel } from './xdealAdapter.js';
import { fetchZhiyingVideoContent } from './zhiyingVideoAdapter.js';
import { isConfiguredZhiyingModel as isZhiyingVideoModel } from './zhiyingModelRegistry.js';
import { assertZhiyingOriginalChannel } from './zhiyingVideoExecution.js';
import { responseDiagnostic } from './upstreamDiagnostic.js';
import { isApipathChannel } from './apipathAdapter.js';
import { fetchApipathVideoContent } from './apipathVideoContent.js';
import { isMegabyChannel, megabyContentUrl, fetchMegabyVideoContent, readMegabyJson } from './megabyVideoAdapter.js';
import { zonghengTaskUrl } from './zonghengAdapter.js';
import { fetchV6kVideoContent } from './v6kVideoContent.js';
import { isAsyncVideoChannel, resolveAsyncVideoUrl } from './asyncVideoAdapter.js';
import { isFunAiChannel, shouldSendFunAiAuthorization, funAiTaskUrl } from './funAiAdapter.js';
import { isZonghengChannel } from './zonghengAdapter.js';
import { isHayaChannel, shouldSendHayaAuthorization, hayaTaskUrl } from './hayaVideoAdapter.js';
import crypto from 'crypto';
import { matchesWanfengCredential, fetchWanfengVideoContent } from './wanfengVideoAdapter.js';
import fs from 'fs';
import path from 'path';
import { saveHussVideo, checkHussDownloadResponse, type HussDownloadProgress } from './hussResumableDownload.js';
import { prepareVideoForDelivery } from './videoCompatibilityService.js';
import { createMediaPreview } from './mediaPreviewService.js';
import { ChannelService } from './channelService.js';
import { isHmStudioChannel, shouldSendHmStudioAuthorization } from './hmStudioAdapter.js';
import { isLongxiaChannel } from './longxiaVideoAdapter.js';
import { isMiaowuChannel, shouldSendMiaowuAuthorization } from './miaowuVideoAdapter.js';
import { isWxHaidiYueChannel, shouldSendWxHaidiYueAuthorization } from './wxHaidiYueAdapter.js';
import { siYueTianVideoCredential, siYueTianVideoOrigin } from './siYueTianMinimaxAdapter.js';
import { fetchSnumomVideoContent, isSnumomWanChannel, snumomContentUrl } from './snumomWanAdapter.js';

function isSameOriginAsChannel(url: string, baseUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

export function originalVideoPathFor(filePath: string): string {
  const extension = path.extname(filePath);
  return extension ? `${filePath.slice(0, -extension.length)}.original${extension}` : `${filePath}.original`;
}

// Prefer H.264; a valid original remains available if conversion fails.
export const preferredVideoDownloadPath = prepareVideoForDelivery;

function localVideoUrl(filePath: string): string {
  // Prepare the card cover without delaying completion or making users download video for a preview.
  void createMediaPreview(filePath, 'poster').catch(() => {});
  const url = '/uploads/' + path.relative(path.resolve('data/uploads'), filePath).split(path.sep).join('/');
  return url;
}

/** Persist the completed task once, keeping its stable website path. */
export async function downloadAndLocalizeVideo(
  url: string,
  videoId: string,
  model: string,
  channelId?: number | null,
  channelApiKeyId?: number | null,
  onProgress?: (progress: HussDownloadProgress) => void,
  originalCredential?: string,
  originalMinikeyCredential?: string,
  originalSiYueTianCredential?: string,
  originalWanfengCredential?: string,
  originalYinheCredential?: string,
  zhiyingTransport?: ZhiyingTransport,
  destination?: string | {deliveryOnly:true},
): Promise<string> {
  const stagingDir = typeof destination === 'string' ? destination : undefined;
  const deliveryOnly = typeof destination === 'object' && destination.deliveryOnly;
  if (stagingDir && !/^https?:\/\//i.test(url)) throw new Error("Invalid original delivery URL");
  const originalZhiying = Boolean(originalCredential) || isZhiyingVideoModel(model);
  if (!url && !originalZhiying) throw new Error('Upstream completed without a video URL');
  if (url?.startsWith('/uploads/') && !originalZhiying && !originalMinikeyCredential && !originalSiYueTianCredential) {
    if (edgeRecord(url.slice(1))) return url;
    await (await import('./r2WorkingFiles.js')).ensureWorkingFile(url);
    const { resolveBatchArchiveFile } = await import('./videoBatchArchive.js');
    return localVideoUrl(await prepareVideoForDelivery(resolveBatchArchiveFile(url, path.resolve('data/uploads'))));
  }

  const exactChannel = channelId ? ChannelService.getChannelRaw(channelId, channelApiKeyId) : null;
  if ((originalYinheCredential || exactChannel?.type === 'yinhe') && !matchesYinheCredential(exactChannel, originalYinheCredential || ''))
    throw new Error('银河原渠道或 Key 已变化，停止下载');
  if (originalWanfengCredential && (!exactChannel || !matchesWanfengCredential(exactChannel, originalWanfengCredential))) {
    throw new Error('晚风原渠道或 Key 已变化，停止下载');
  }
  if (originalMinikeyCredential && (!exactChannel || !isMinikeyChannel(exactChannel) || minikeyCredential(exactChannel)!==originalMinikeyCredential)) throw new Error('miniKey 原任务渠道或凭据已变化，停止下载');
  if (originalSiYueTianCredential && (!exactChannel || siYueTianVideoCredential(exactChannel) !== originalSiYueTianCredential))
    throw new Error('四月天原任务渠道或凭据已变化，停止下载');
  if (originalZhiying && exactChannel?.type !== 'zhiying') throw new Error('智赢原任务渠道不可用，停止下载原结果');
  if (stagingDir && (!exactChannel || (channelApiKeyId && exactChannel.apiKeyId !== channelApiKeyId))) throw new Error("Original channel unavailable");
  const channel = exactChannel || ChannelService.findChannelForModel(model);
  if (channel?.type === 'zhiying') assertZhiyingOriginalChannel(channel, { channelId, zhiyingCredential:originalCredential });
  const snumomContent = channel && isSnumomWanChannel(channel) && url === snumomContentUrl(channel.baseUrl,videoId);
  const authenticatedV6kContent = channel && isZonghengChannel(channel) && url === zonghengTaskUrl(channel.baseUrl, videoId) + '/content';
  const headers: Record<string, string> = {};
  const maySendAuthorization = channel?.type === 'muye' || channel?.type === 'yinhe' || isPokooChannel(channel) || isMaxforaiChannel(channel) || isXdealChannel(channel) ? false : originalSiYueTianCredential
    ? url === siYueTianVideoOrigin(exactChannel!.baseUrl) + '/v1/videos/' + encodeURIComponent(videoId) + '/content'
    : isApipathChannel(channel) ? false : channel?.type === 'wanfeng' ? false : channel?.type==='image2pro' ? false : isMinikeyChannel(channel) ? false : channel?.type === 'zhiying' ? false : isHussChannel(channel) ? false : isMegabyChannel(channel) ? false : isAsyncVideoChannel(channel) ? false : isFunAiChannel(channel) ? shouldSendFunAiAuthorization(url, channel.baseUrl) : isZonghengChannel(channel) ? Boolean(authenticatedV6kContent) : isHayaChannel(channel) ? shouldSendHayaAuthorization(url, channel.baseUrl) : isHmStudioChannel(channel)
    ? shouldSendHmStudioAuthorization(url, channel.baseUrl)
    : isWxHaidiYueChannel(channel)
      ? shouldSendWxHaidiYueAuthorization(url, channel.baseUrl)
      : isSnumomWanChannel(channel)
        ? false
        : (isMiaowuChannel(channel) || isLongxiaChannel(channel))
          ? shouldSendMiaowuAuthorization(url, channel.baseUrl)
          : isSameOriginAsChannel(url, channel?.baseUrl || '');
  if (channel?.apiKey && maySendAuthorization) headers.Authorization = `Bearer ${channel.apiKey}`;

  const publish = stagingDir || deliveryOnly ? (file:string) => file : localVideoUrl;
  const uploadDir = stagingDir || (deliveryOnly ? path.resolve('data/video_cache') : path.resolve('data/uploads/videos'));


  const safeId = channel?.type === 'yinhe'
    ? 'yinhe_' + channel.id + '_' + crypto.createHash('sha256').update(JSON.stringify([originalYinheCredential, videoId])).digest('hex')
    : channel?.type === 'wanfeng'
    ? 'wanfeng_' + channel.id + '_' + crypto.createHash('sha256').update(JSON.stringify([originalWanfengCredential, videoId])).digest('hex')
    : channel?.type === 'zhiying'
    ? 'zhiying_' + channel.id + '_' + crypto.createHash('sha256').update(JSON.stringify(zhiyingTransport && zhiyingTransport.createPath !== '/v1/generations' ? [originalCredential, zhiyingTransport.createPath, videoId] : [originalCredential, videoId])).digest('hex')
    : `${model}_${videoId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 160);
  const identity=JSON.stringify([channelId ?? channel?.id,channelApiKeyId,model,videoId,safeId]);
  if (!stagingDir) {
    const saved=existingTransfer({kind:'video',identity});
    if (saved) return '/'+saved;
  }
  // A GET of an older upstream link may need provider-specific authentication.
  // Share only a disposable cache across its Range requests, never a new history asset.
  const stem = deliveryOnly ? crypto.createHash('sha256').update(JSON.stringify([identity,url])).digest('hex') : 'video_'+safeId;
  for (const extension of ['mp4', 'webm']) {
    const existingName = stem+'.'+extension;
    const existingPath = path.join(uploadDir, existingName);
    if (fs.existsSync(existingPath) && fs.statSync(existingPath).size > 0) {
      return publish(await prepareVideoForDelivery(existingPath));
    }
  }

  const viaWorker=!stagingDir && !deliveryOnly && edgeEnabled();
  if (viaWorker) {
    return '/'+await transferMedia({kind:'video',identity,prefix:'uploads/videos/video_'+safeId,
      max:channel?.type==='zhiying'?256*1024**2:undefined,
      fallback:async()=>{
        fs.mkdirSync(uploadDir,{recursive:true});
        return (await download()).slice(1);
      }},download);
  }
  fs.mkdirSync(uploadDir, { recursive: true });
  return download();

  async function download() {
    const remote=!!edgeTransport.getStore();
    if (isHussChannel(channel)) {
      if (remote) {
        const response=await fetchHussVideoContent(channel,videoId);
        await checkHussDownloadResponse(response,channel);
        return '';
      }
      return publish(await saveHussVideo({ ...channel, id: channelId || undefined, apiKeyId: channelApiKeyId }, videoId,
        path.join(uploadDir, `video_${safeId}`), onProgress));
    }
    let buffer: Buffer;
    let contentType = '';
    if (channel?.type === 'zhiying') {
      buffer = await fetchZhiyingVideoContent(channel, videoId, url, model, zhiyingTransport);
      if (remote) return '';
    } else {
      let response = snumomContent ? await fetchSnumomVideoContent(channel!, videoId)
        : channel?.type === 'muye' ? await fetchMuyeContent(channel,videoId,url)
        : channel?.type === 'yinhe' ? await downloadYinhe(channel, videoId) : isXdealChannel(channel) ? await fetchXdealContent(channel!, videoId, url) : isMaxforaiChannel(channel) ? await fetchMaxforaiVideoContent(channel!, videoId, url) : isPokooChannel(channel) ? await fetchPokooVideoContent(channel!, videoId, url) : isApipathChannel(channel) ? await fetchApipathVideoContent(channel!,videoId,url) : channel?.type === 'wanfeng' ? await fetchWanfengVideoContent(channel, videoId, url) : isMinikeyChannel(channel) ? await fetchMinikeyFile(channel, 'videos', videoId) : authenticatedV6kContent ? await fetchV6kVideoContent(channel, videoId) : isMegabyChannel(channel) ? await fetchMegabyVideoContent(channel, url, videoId) : await mediaFetch(url, { headers, signal: AbortSignal.timeout(300_000),
        ...(originalSiYueTianCredential && headers.Authorization ? { redirect: 'error' } : {}) });
      if (isMegabyChannel(channel) && [401, 403, 404].includes(response.status) && url !== megabyContentUrl(channel.baseUrl, videoId)) response = await fetchMegabyVideoContent(channel, megabyContentUrl(channel.baseUrl, videoId), videoId);
      if (!response.ok && isMegabyChannel(channel)) await readMegabyJson(channel, response, 'query');
      if (isAsyncVideoChannel(channel) && [401, 403, 404].includes(response.status)) {
        const freshUrl = await resolveAsyncVideoUrl(channel, videoId);
        response = await mediaFetch(freshUrl, { signal: AbortSignal.timeout(300_000), redirect: 'error' });
      }
      // Expired signatures are not failed generations. Retry the authenticated content endpoint.
      if (isHayaChannel(channel) && [401, 403, 409].includes(response.status)) {
        response = await mediaFetch(hayaTaskUrl(channel.baseUrl, videoId) + '/content', {
          headers: { Authorization: 'Bearer ' + channel.apiKey }, signal: AbortSignal.timeout(300_000),
        });
      }
      if (isFunAiChannel(channel) && [401, 403, 404].includes(response.status) && url !== funAiTaskUrl(channel.baseUrl, videoId) + '/content') {
        response = await mediaFetch(funAiTaskUrl(channel.baseUrl, videoId) + '/content', {
          headers: { Authorization: 'Bearer ' + channel.apiKey }, signal: AbortSignal.timeout(300_000), redirect: 'error',
        });
      }
      let primaryFailure = '';
      if (isSnumomWanChannel(channel) && [400, 401, 403, 404, 410].includes(response.status) && !snumomContent) {
        const snippet = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        primaryFailure = `primary ${response.status} ${response.statusText}${snippet ? ` (${snippet})` : ''}`;
        response = await fetchSnumomVideoContent(channel!, videoId);
      }
      if (!response.ok && isApipathChannel(channel)) throw new Error(await responseDiagnostic('通联', '成品下载', response, channel.apiKey));
      if (!response.ok) {
        const snippet = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        const detail = `${response.status} ${response.statusText}${snippet ? ` (${snippet})` : ''}`;
        throw new Error(`Failed to fetch video from upstream: ${primaryFailure ? `${primaryFailure}; fallback ${detail}` : detail}`);
      }

      if ((stagingDir || deliveryOnly || (!remote && viaWorker)) && (response.status !== 200 || response.headers.has("content-range"))) {
        await response.body?.cancel(); throw new Error("Incomplete upstream response");
      }
      if (remote) return '';
      if (viaWorker) {
        const max=1024**3;
        const length=Number(response.headers.get('content-length'));
        if (!response.body || length>max) {
          await response.body?.cancel();
          throw Error('视频为空或超过保存上限');
        }
        const tmp=path.join(uploadDir,stem+'.'+crypto.randomUUID()+'.part');
        try {
          let header=Buffer.alloc(0), size=0;
          await pipeline(Readable.fromWeb(response.body as any),async function*(chunks){
            for await (const chunk of chunks) {
              size+=chunk.length;
              if (size>max) throw Error('视频超过保存上限');
              if (header.length<12) header=Buffer.concat([header,chunk.subarray(0,12-header.length)]);
              yield chunk;
            }
          },fs.createWriteStream(tmp,{flags:'wx'}));
          if (size<12 || (length && size!==length)) throw Error('视频下载不完整');
          const ext=header.toString('ascii',4,8)==='ftyp'?'mp4':
            header.readUInt32BE(0)===0x1a45dfa3?'webm':null;
          if (!ext) throw Error('成品不是有效视频');
          const file=path.join(uploadDir,stem+'.'+ext);
          await fs.promises.rename(tmp,file);
          return publish(await prepareVideoForDelivery(file));
        } finally { await fs.promises.rm(tmp,{force:true}); }
      }
      buffer=Buffer.from(await response.arrayBuffer());
      contentType = (response.headers.get('content-type') || '').toLowerCase();
    }
    if (buffer.length === 0) throw new Error('Upstream returned an empty video file');
    const isMp4 = buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    const isWebm = buffer.length >= 4
      && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    if ((viaWorker || !contentType.startsWith('video/')) && !isMp4 && !isWebm) {
      throw new Error(`Upstream response is not a video (${contentType || 'unknown content type'})`);
    }

    const extension = isWebm && !isMp4 ? 'webm' : 'mp4';
    const filename = stem+'.'+extension;
    const finalPath = path.join(uploadDir, filename);
    const tempPath = `${finalPath}.${crypto.randomUUID()}.part`;
    try {
      fs.writeFileSync(tempPath, buffer);
      fs.renameSync(tempPath, finalPath);
      const compatiblePath = await prepareVideoForDelivery(finalPath);
      return publish(compatiblePath);
    } finally {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    }

  }
}
