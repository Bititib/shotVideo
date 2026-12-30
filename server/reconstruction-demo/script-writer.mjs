import { patchScript } from './screenplay-edits.mjs';
import { syncScriptDelivery } from './script-delivery.mjs';

export function scriptWriter({sql, project, error, assertRenderIdle}) {
  function assertScriptWritable(id, plan, version, story = false) {
    if (!story && (plan?.screenplay || plan?.storyWorkflow)) throw error('请从剧情改编编辑分场剧本',409);
    if (!plan) throw error('请先完成视频拉片分析', 422);
    if (version !== undefined && version !== plan.deliveryVersion) throw error('剧本版本已变化，请重新载入后再修改');
    assertRenderIdle(id);
    if (sql.prepare("SELECT 1 FROM tasks WHERE project=? AND kind IN ('analysis','director') AND status IN ('queued','running','needs_review','result_error') LIMIT 1").get(id)) {
      throw error('拉片或导演稿仍在生成或待核实，请先核对原任务');
    }
  }
  // Every script writer commits both views in one transaction. A provider
  // callback must never overwrite an intervening edit or a newer binding.
  function saveScript(id, plan, next, mode) {
    if (plan.delivery) {
      const current = sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=?').get(id,plan.deliveryVersion);
      if (!current) throw error('找不到对应的拉片版本，请重新载入');
      const doc = JSON.parse(current.body);
      if (syncScriptDelivery(doc,plan,next,mode)) {
        next.deliveryVersion = doc.version;
        sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)').run(id,doc.version,JSON.stringify(doc));
      }
    }
    // The table and text are projections of one script. Keeping a second
    // free-standing string would resurrect stale words on refresh.
    delete next.scriptText;
    sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(next), id);
    return project(id);
  }
  function commitRewrite(id, expected, rewritten, mode = 'model') {
    return sql.transaction(() => {
      const {plan} = project(id);
      assertScriptWritable(id,plan,expected.deliveryVersion);
      if (JSON.stringify(expected) !== JSON.stringify(plan)) throw error('改写期间剧本或资产已有变化，未覆盖新版本');
      if (rewritten.shots.length !== plan.shots.length || rewritten.shots.some((s,i) =>
        s.id !== plan.shots[i].id || s.start !== plan.shots[i].start || s.end !== plan.shots[i].end)) {
        throw error('改写后的分镜数、镜号或时码与原片不一致，未覆盖原稿', 422);
      }
      const originals = new Map(plan.characters.map(r => [r.id,r]));
      const characters = rewritten.characters.map(role => {
        const prior = originals.get(role.id);
        if (!prior) return role;
        if (['kind','name','appearance'].every(k => prior[k] === role[k])) return prior;
        return {...prior,...role,assetRevision:(prior.assetRevision || 0)+1};
      });
      const originalPlan = plan.originalPlan || {title:plan.title, duration:plan.duration, hook:plan.hook,
        continuity:plan.continuity, characters:plan.characters, shots:plan.shots};
      const next = {...plan, title:rewritten.title, hook:rewritten.hook, continuity:rewritten.continuity, characters,
        shots:rewritten.shots.map((s,i) => ({...plan.shots[i],...s})), originalPlan};
      if (mode === 'restore') delete next.originalPlan;
      return saveScript(id,plan,next,mode);
    }).immediate();
  }
  function updateScript(id, body) {
    return sql.transaction(() => {
      const {plan} = project(id);
      assertScriptWritable(id,plan,body?.version);
      return saveScript(id,plan,patchScript(plan,body),'manual');
    }).immediate();
  }
  function rewriteScript(_id, _body) {
    throw error('本地模拟不支持 AI 改写，请选择已接入的文本模型或手动修改剧本',422);
  }
  return {assertScriptWritable, commitRewrite, updateScript, rewriteScript};
}
