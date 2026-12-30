import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { assetFrame, matchingSources } from './asset-frame.mjs';
import { videoFrameFile } from './video-frame.mjs';
import { previewSegment, segmentFilm, segmentReferenceFiles } from './segment-media.mjs';
import { runAutomatic, runDirectorRewrite } from './automatic.mjs';
import { scheduleLocalRecovery, isolatePausedDialogue } from './director-recovery.mjs';
import { styles, mockAnalysis } from './fixtures.mjs';
import { animateFrame, assemble, ffmpeg, fixtureFrame } from './media.mjs';
import { analyzeGemini, redact } from './gemini-analysis.mjs';

export { videoFrameFile };
export const fixtureRoot = fileURLToPath(new URL('./fixtures/', import.meta.url));
export const taskFile = (store, task) => path.join(store.root, task.project, task.id + (['video', 'film'].includes(task.kind) ? '.mp4' : '.png'));

// Local simulation only: each candidate shifts its crop and tone so variants are visibly different.
const VARIANT_SHIFTS = [[0, 0], [-0.12, 0.03], [0.12, -0.02], [-0.06, 0.05], [0.07, 0.04], [-0.1, -0.03]];
async function variantCrop(file, crop, variant = 0) {
  const { width, height } = await sharp(file).metadata();
  const [fx, fy] = VARIANT_SHIFTS[(variant || 0) % VARIANT_SHIFTS.length];
  const w = Math.min(crop.width, width);
  const h = Math.min(crop.height, height);
  const left = Math.max(0, Math.min(width - w, Math.round(crop.left + fx * crop.width)));
  const top = Math.max(0, Math.min(height - h, Math.round(crop.top + fy * crop.height)));
  return { left, top, width: w, height: h };
}
const variantTone = (variant = 0) => [
  { brightness: 1, saturation: 1 }, { brightness: 1.04, saturation: 0.92 }, { brightness: 0.96, saturation: 1.08 },
  { brightness: 1.02, saturation: 1.04, hue: 6 }, { brightness: 0.98, saturation: 0.95, hue: -6 }, { brightness: 1.05, saturation: 1 },
][(variant || 0) % 6];

export function createWorker(store, { settings, analysisTransport, externalExecutor, requestModel } = {}) {
  const inFlight = new Set();
  const MAX_CONCURRENCY = 3;
  let timer;
  async function execute(task) {
    const input = JSON.parse(task.input);
    const directory = path.join(store.root, task.project);
    const output = taskFile(store, task);
    const temp = output.replace(/\.(png|mp4)$/, '.part.$1');
    const state = store.project(task.project);
    try {
      if (task.kind === 'director') {
        await runDirectorRewrite({ task,input,state,store,directory },requestModel);
      } else if (task.kind === 'analysis' && input.automatic) {
        await runAutomatic({ task,input,state,store,directory },requestModel);
      } else if (externalExecutor && await externalExecutor({ task, input, state, directory, output, temp, store })) {
        // Handled by real website channel executor
      } else if (task.kind === 'analysis') {
        const source = path.join(directory, 'source.mp4');
        let plan;
        if (input.mode === 'real') {
          const receipt = path.join(directory, task.id + '.receipt.json');
          const result = await analyzeGemini({ input, source, receipt,
            apiKey: existsSync(receipt) ? '' : settings.credentials(input), transport: analysisTransport,
            markSending() { store.sql.prepare("INSERT INTO analysis_attempts(task_id,phase) VALUES (?,'sending') ON CONFLICT(task_id) DO UPDATE SET phase='sending'").run(task.id); } });
          plan = result.plan;
          store.sql.prepare("UPDATE analysis_attempts SET phase='received',evidence=? WHERE task_id=?").run(JSON.stringify(result.evidence), task.id);
        } else plan = mockAnalysis(state.preset);
        for (const shot of plan.shots) {
          await ffmpeg(['-ss', String(shot.start), '-i', source, '-frames:v', '1', '-vf', 'scale=360:-2',
            '-threads', '1', path.join(directory, 'original-' + shot.id + '.png')]);
        }
        store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), task.project);
      } else if (task.kind === 'role') {
        const reference = input.referenceTask && store.sql.prepare("SELECT * FROM tasks WHERE id=? AND project=? AND slot=? AND kind='role' AND status='completed'").get(input.referenceTask, task.project, input.referenceRoleId || task.slot);
        if (input.referenceRoleId && (!reference?.confirmed || !state.assets.role[input.referenceRoleId]?.confirmed ||
            state.assets.role[input.referenceRoleId].id !== reference.id)) throw store.error('上一阶段人物图已改变，请重新生成');
        const matched = state.plan.delivery && matchingSources(state.plan, input.roleId)[0];
        const source = reference ? taskFile(store, reference) : matched && await assetFrame(directory, matched);
        if (source) {
          // Local simulation only. Show an actual bound frame or upload instead of unrelated demo art.
          await sharp(source).resize(576, 720, { fit: 'inside' }).png().toFile(temp);
        } else {
          const style = styles.find(style => style.id === input.style);
          const roleIndex = Math.max(0, state.plan?.characters?.findIndex(c => c.id === input.roleId) ?? 0);
          const crop = roleIndex === 0
            ? { left: 340, top: 50, width: 820, height: 900 }
            : roleIndex === 1
              ? { left: 160, top: 110, width: 720, height: 840 }
              : { left: 520, top: 110, width: 720, height: 840 };
          let pipeline = sharp(path.join(fixtureRoot, style.image + '.webp')).extract(await variantCrop(path.join(fixtureRoot, style.image + '.webp'), crop, input.variant));
          if (roleIndex === 1) pipeline = pipeline.modulate({ brightness: 0.94, saturation: 0.85, hue: 14 });
          else if (roleIndex > 1) pipeline = pipeline.modulate({ brightness: 1.03, saturation: 0.88, hue: -14 });
          await pipeline.resize(576, 720, { fit: 'cover' }).modulate(variantTone(input.variant)).png().toFile(temp);
        }
      } else if (task.kind === 'frame') {
        // The selected role asset supplies the pixels for character shots.
        const roleTask = input.roles[0]?.taskId;
        const file = roleTask ? taskFile(store, store.sql.prepare('SELECT * FROM tasks WHERE id=?').get(roleTask))
          : input.allowPartialAssets && input.original && state.hasSource ? videoFrameFile(store, task, { frameSource: 'original' })
          : path.join(fixtureRoot, styles.find(style => style.id === input.style).image + '.webp');
        const crop = input.allowPartialAssets ? null : roleTask ? input.roleCrop : input.crop;
        await fixtureFrame(file, temp, crop ? await variantCrop(file, crop, input.variant) : crop, state.aspectRatio);
      } else if (task.kind === 'video' && input.segment === true) {
        if (input.real) throw store.error('当前未接入该剧情段的真实视频生成服务');
        await segmentReferenceFiles(store, task, input);
        await previewSegment(path.join(directory, 'source.mp4'), temp, input);
      } else if (task.kind === 'video') {
        const file = videoFrameFile(store, task, input);
        await animateFrame(file, temp, input.duration, input.variant, input.camera, state.aspectRatio);
      } else if (task.kind === 'film') {
        const segment = input.segment === true;
        const { files, plan } = segment ? segmentFilm(store, task, input, state.plan?.shots, state.plan?.screenplay) : {
          files: input.clips.map(id => taskFile(store, store.sql.prepare('SELECT * FROM tasks WHERE id=?').get(id))),
          plan: state.plan,
        };
        await assemble(files, temp, plan, {
          audioMode: input.audioMode || state.audioMode,
          sourceFile: path.join(directory, 'source.mp4'),
          timeline: segment ? input.timeline : undefined,
        });
      }
      if (!['analysis','director'].includes(task.kind)) await fs.rename(temp, output);
      store.sql.prepare("UPDATE tasks SET status='completed',error=NULL WHERE id=?").run(task.id);
    } catch (error) {
      if(scheduleLocalRecovery(store.sql,task,input,error))return;
      const sent = store.sql.prepare('SELECT phase FROM analysis_attempts WHERE task_id=?').get(task.id);
      const savedInput = JSON.parse(store.sql.prepare('SELECT input FROM tasks WHERE id=?').get(task.id)?.input || '{}');
      const interrupted = savedInput.real && (savedInput.dispatchStarted || savedInput.contentId);
      const taskStatus = error.taskStatus || (sent
        ? (sent.phase === 'sending' ? 'needs_review' : 'result_error')
        : interrupted ? 'needs_review' : 'failed');
      const message = input.automatic && /Command failed|ENOENT|[A-Z]:\\/i.test(error.message)
        ? '媒体读取或转码失败，检查 FFmpeg、原片和存储空间'
        : redact(String(error.message || error).replace(/data:image\/\S*/gi,'[参考图已隐藏]'));
      store.sql.prepare("UPDATE tasks SET status=?,error=?,input=json_set(input,'$.progressMessage',?,'$.progressPercent',null) WHERE id=?")
        .run(taskStatus,message,taskStatus==='needs_review'?'模型请求待核实，已暂停':'处理已停止，请查看任务详情',task.id);
      console.error('[reconstruction-demo]', task.id, message);
    } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  }
  async function tick() {
    if (!store.sql.open) return;
    while (inFlight.size < MAX_CONCURRENCY) {
      const task = store.sql.transaction(() => {
        const row = store.sql.prepare("SELECT * FROM tasks WHERE status='queued' ORDER BY rowid LIMIT 1").get();
        if (row) store.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(row.id);
        return row;
      }).immediate();
      if (!task) break;
      const p = execute(task).finally(() => {
        inFlight.delete(p);
        if (timer) void tick().catch(console.error);
      });
      inFlight.add(p);
    }
    if (inFlight.size) await Promise.race([...inFlight]);
  }
  return {
    start() {
      isolatePausedDialogue(store.sql,requestModel);
      for (const task of store.sql.prepare("SELECT * FROM tasks WHERE status='running'").all()) {
        const input = JSON.parse(task.input);
        const sent = store.sql.prepare('SELECT phase FROM analysis_attempts WHERE task_id=?').get(task.id);
        const receipt = path.join(store.root, task.project, task.id + '.receipt.json');
        // A revision-2 director job can rebuild a delivery from saved
        // prefixes in recovery-only mode. The session blocks all new sends.
        const recoverPartial=task.kind==='director' && input.directorRevision===2 &&
          store.sql.prepare("SELECT 1 FROM precision_steps WHERE task=? AND result IS NOT NULL AND status IN ('sending','received')").get(task.id);
        const unknown = (input.automatic && !recoverPartial && store.sql.prepare("SELECT 1 FROM precision_steps WHERE task=? AND status='sending'").get(task.id))
          || (input.mode === 'website-text' && sent)
          || (input.mode === 'real' && sent && !existsSync(receipt))
          || (input.real && input.dispatchStarted && !input.contentId);
        if(!unknown && input.automatic && input.director?.quality===true){
          const saved=store.sql.prepare("SELECT COUNT(*) AS n FROM precision_steps WHERE task=? AND status='received'").get(task.id);
          store.sql.prepare("UPDATE tasks SET status='queued',error=NULL,input=json_set(input,'$.progressMessage',?) WHERE id=? AND status='running'")
            .run('已恢复 '+saved.n+' 份回执，正在继续处理',task.id);
          continue;
        }
        store.sql.prepare("UPDATE tasks SET status=?,error=?,input=CASE WHEN ? THEN json_set(input,'$.progressMessage','模型请求待核实，已暂停','$.progressPercent',null) ELSE input END WHERE id=?")
          .run(unknown ? 'needs_review' : 'queued',
          unknown ? '进程中断：原任务已开始发送，请核对原回执及结算，不会自动重发' : null, Number(Boolean(input.automatic && unknown)), task.id);
      }
      timer = setInterval(() => void tick().catch(console.error), 160);
      timer.unref();
      void tick();
    },
    tick,
    stop() { clearInterval(timer); timer = null; },
    async idle() { while (inFlight.size) await Promise.allSettled([...inFlight]); },
  };
}

export async function prepareReference(root) {
  const destination = path.join(root, 'sample-reference.mp4');
  try { await fs.stat(destination); return destination; } catch {}
  const plan = mockAnalysis();
  const parts = [];
  for (const shot of plan.shots) {
    const frame = path.join(root, 'sample-frame-' + shot.id + '.png');
    const clip = path.join(root, 'sample-video-' + shot.id + '.mp4');
    await fixtureFrame(path.join(fixtureRoot, 'cinematic.webp'), frame, shot.crop);
    await animateFrame(frame, clip, shot.end - shot.start);
    parts.push(clip);
  }
  await assemble(parts, destination, plan);
  return destination;
}
