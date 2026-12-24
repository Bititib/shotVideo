import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { R2StorageConfig } from './r2StorageService.js';

export type EdgeBucket = Pick<R2StorageConfig,
  'accountId'|'bucket'|'accessKeyId'|'secretAccessKey'|'keyPrefix'|'publicBaseUrl'>;

const read = ['HeadObject','GetObject'];
const write = [...read,'PutObject','DeleteObject'];
const multipart = ['CreateMultipartUpload','UploadPart','CompleteMultipartUpload','AbortMultipartUpload'];

// https://developers.cloudflare.com/r2/examples/authenticate-r2-temp-credentials/
// Only the site holds the parent key. Read tickets are visible to browsers,
// so seal the scoped bearer token separately from the outer request signature.
export function r2Session(config: EdgeBucket, secret: string, mode: 'read'|'write'|'probe', path: string) {
  const {accountId, bucket, accessKeyId, secretAccessKey} = config;
  if (!path || !accessKeyId || !secretAccessKey) throw Error('R2 临时凭据缺少对象路径或访问密钥');
  const actions = mode === 'read' ? read : mode === 'probe' ? write : [...write, ...multipart];
  // The write path ends at a fresh, server-issued UUID and a dot. The Worker
  // selects the extension only after sniffing the upstream stream.
  if (mode === 'write' && !/_[a-f0-9-]{36}\.$/.test(path)) throw Error('R2 写入路径缺少独立任务编号');
  const paths = mode === 'write' ? {prefixPaths:[path], objectPaths:[]} : {prefixPaths:[], objectPaths:[path]};
  const token = jwt.sign({bucket, actions, paths}, secretAccessKey, {
    algorithm:'HS256', subject:accountId, issuer:accessKeyId,
    audience: accountId+'.r2.cloudflarestorage.com',
    expiresIn: mode === 'read' ? 3600 : mode === 'probe' ? 90 : 600,
  });
  const key = createHmac('sha256',secret).update('r2-edge-session-v1').digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(accountId+'/'+bucket));
  return Buffer.concat([iv,cipher.update(token,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
