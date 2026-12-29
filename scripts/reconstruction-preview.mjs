// Simulation by default. A separate, explicitly configured preview process may use Gemini2API.
import { previewGemini } from '../server/reconstruction-demo/preview-gemini.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDemo } from '../server/reconstruction-demo/app.mjs';
import { mockAnalysis } from '../server/reconstruction-demo/fixtures.mjs';

const directory = path.resolve('.runtime/demo');
const previewAnalysis=process.env.RECON_PREVIEW_GEMINI_URL ? previewGemini({
  baseUrl:process.env.RECON_PREVIEW_GEMINI_URL, key:process.env.RECON_PREVIEW_GEMINI_KEY,
  model:process.env.RECON_PREVIEW_GEMINI_MODEL,
}) : undefined;
const app = await createDemo({ directory, port: 4187, previewAnalysis });
try {
  const name = '本地拉片示例';
  let id = app.store.sql.prepare('SELECT id FROM projects WHERE name=? AND preset=? LIMIT 1').get(name, 'duo')?.id;
  if (!id) {
    id = app.store.create(name, 'duo');
    await fs.copyFile(path.join(directory, 'sample-reference.mp4'), path.join(directory, id, 'source.mp4'));
    app.store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(mockAnalysis('duo')), id);
  }
  console.log(app.url + '/app/video-reconstruction?mode=auto');
  console.log(app.url + '/app/video-reconstruction/project/' + id + '/script?view=delivery');
  process.once('SIGINT', () => void app.close());
} catch (error) {
  await app.close();
  throw error;
}
