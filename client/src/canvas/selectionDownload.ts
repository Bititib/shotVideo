import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import type { CanvasNode } from './model';

export const hasDownload = (n: CanvasNode) => Boolean(n.kind === 'text' ? n.text.trim() : n.src);

const mediaExtensions: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg',
  'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac',
};
const defaultExtension = { text: 'txt', video: 'mp4', audio: 'wav', image: 'png' };

function fileName(node: CanvasNode, mime = '') {
  const title = node.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/^\.+|[. ]+$/g, '');
  const stem = title.replace(/\.(?:txt|jpg|jpeg|webp|gif|png|avif|mp4|webm|mov|mkv|wav|mp3|ogg|m4a|aac|flac)$/i, '');
  return (stem.slice(0, 72) || '素材') + '.' + (mediaExtensions[mime] || defaultExtension[node.kind]);
}

async function readFile(node: CanvasNode, token: string | null) {
  if (node.kind === 'text') return { name: fileName(node), content: node.text, type: 'text/plain;charset=utf-8' };
  const src = node.src!;
  let endpoint = src;
  // Images and video use the original-file endpoints, never a thumbnail or player URL.
  if (!/^(data:|blob:|\/api\/media\/)/i.test(src)) {
    if (/^\/(?:api\/)?uploads\/history-assets\//.test(src)) endpoint = src.replace(/^\/uploads\//, '/api/uploads/');
    else if (node.kind !== 'audio') {
      const route = node.kind === 'image' ? 'image-gen' : 'video';
      endpoint = '/api/' + route + '/download?url=' + encodeURIComponent(src) + '&filename=' + encodeURIComponent(fileName(node));
    }
  }
  const request = endpoint.startsWith('/api/') && token ? { headers: { Authorization: 'Bearer ' + token } } : {};
  const response = await fetch(endpoint, { ...request, signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() || '';
  if (type && type !== 'application/octet-stream' && !type.startsWith(node.kind + '/')) {
    throw new Error('返回的文件类型与素材不符');
  }
  const content = await response.arrayBuffer();
  if (!content.byteLength) throw new Error('文件为空');
  return { name: fileName(node, type), content, type };
}

function saveFile(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.appendChild(link);
  try { link.click(); }
  finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 15000);
  }
}

export async function downloadSelection(selection: CanvasNode[], onNotice: (message: string) => void) {
  const session = getAuthSession();
  const items = selection.filter(hasDownload);
  if (!items.length) { onNotice('选区内没有可下载的素材或文本。'); return; }
  const skipped = selection.length - items.length;
  const errors: string[] = [];
  let count = 0;
  const checkSession = () => {
    if (!isCurrentAuthSession(session)) throw new Error('登录状态已变化，已停止下载。');
  };
  try {
    const zip = items.length > 1 ? new (await import('jszip')).default() : null;
    // Sequential reads limit simultaneous full-size video requests. Numbered files
    // preserve the canvas order and keep repeated titles from overwriting each other.
    for (const [index, node] of items.entries()) {
      checkSession();
      if (zip) onNotice('正在打包素材 ' + (index + 1) + ' / ' + items.length);
      let file: Awaited<ReturnType<typeof readFile>>;
      try { file = await readFile(node, session.token); }
      catch (error) {
        const reason = error instanceof TypeError ? '网络读取失败' : error instanceof Error ? error.message : '读取失败';
        errors.push('「' + node.title.slice(0, 28) + '」' + reason);
        continue;
      }
      checkSession();
      if (zip) zip.file(String(index + 1).padStart(3, '0') + '-' + file.name, file.content);
      else saveFile(new Blob([file.content], { type: file.type }), file.name);
      count++;
    }
    checkSession();
    if (zip && count) {
      const archive = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
      checkSession();
      saveFile(archive, '画布素材.zip');
    }
    const status = count ? '已发起 ' + count + ' 项下载。' : '';
    const failed = errors.length ? errors.length + ' 项失败，' + errors[0] + '。' : '';
    onNotice(status + failed + (skipped ? '跳过 ' + skipped + ' 个空节点。' : ''));
  } catch {
    onNotice(isCurrentAuthSession(session) ? '无法打包或保存文件，请减少单次下载数量后重试。' : '登录状态已变化，已停止下载。');
  }
}
