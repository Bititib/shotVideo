import type { ZhiyingTransport } from '../../shared/zhiyingModelConfiguration.js';

const standard = '/v1/generations';

// The directory authorizes a route family, never a host, query string, or arbitrary URL.
// Dedicated routes must declare a matching status template.
export function zhiyingTransport(createPath: unknown = standard, status?: unknown, content?: unknown, pollMs = 8000): ZhiyingTransport {
  if (typeof createPath !== 'string' || !/^\/v1\/(?:[a-z0-9][a-z0-9._-]{0,95}\/)?generations$/.test(createPath)
    || !Number.isSafeInteger(pollMs) || pollMs < 8000 || pollMs > 300000)
    throw new Error('目录未确认支持的智赢视频协议或查询间隔无效');
  const queryPath = createPath + '/{task_id}';
  if ((status !== undefined || createPath !== standard) && status !== queryPath)
    throw new Error('目录查询接口与提交协议不匹配');
  if (content !== undefined && content !== queryPath + '/content')
    throw new Error('目录成片接口与查询协议不匹配');
  return { createPath, queryPath, ...(content ? { contentPath: queryPath + '/content' } : {}), pollMs };
}

// Orders created before the migration always used the unified API.
export function originalZhiyingTransport(saved?: ZhiyingTransport) {
  if (saved === undefined) return zhiyingTransport();
  if (!saved?.createPath || !saved.queryPath) throw new Error('智赢原任务缺少接口快照');
  return zhiyingTransport(saved.createPath, saved.queryPath, saved.contentPath, saved.pollMs);
}
