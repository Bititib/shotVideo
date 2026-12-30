import { getStoryDraft, saveStoryDraft } from './story-draft.mjs';
import { buildStoryAssets, setAssetMode } from './story-assets.mjs';
import { saveDirection } from './story-direction.mjs';

export function installStory(router, prefix, store, wrap, authorize, runStoryModel, editing) {
  const base = prefix + '/projects/:id/story';
  function open(req) {
    const project = store.project(req.params.id);
    authorize?.(project, req);
    if (req.method !== 'GET' && editing.has(project.id)) throw store.error('正在修订原片分段，请稍后再保存', 409);
    return project;
  }
  // Only the selected revision carries the full scene/shot tree. Listing
  // history must not multiply a long film's payload by its revision count.
  function withHistory(id, report) {
    const history = store.sql.prepare(
      "SELECT version,created,json_extract(body,'$.confirmed') AS confirmed FROM story_draft_versions "+
      "WHERE project=? AND version>0 AND coalesce(json_extract(body,'$.sourceDefault'),0)=0 ORDER BY version DESC"
    ).all(id).map(row=>({...row,confirmed:!!row.confirmed}));
    return {...report,history};
  }
  router.get(base, wrap((req, res) => {
    const {id}=open(req);
    res.json(withHistory(id,getStoryDraft(store,id)));
  }));
  router.get(base + '/versions/:version', wrap((req,res)=>{
    const {id}=open(req);
    const version=Number(req.params.version);
    if (!Number.isSafeInteger(version) || version<1) throw store.error('请选择有效的剧本版本',422);
    const row=store.sql.prepare('SELECT body FROM story_draft_versions WHERE project=? AND version=?').get(id,version);
    if(!row)throw store.error('找不到这个剧本版本',404);
    res.json(withHistory(id,getStoryDraft(store,id,JSON.parse(row.body))));
  }));
  router.post(base, wrap(async (req, res) => {
    const project = open(req);
    const runModel = runStoryModel && (args => runStoryModel(args, req, project));
    const result = await saveStoryDraft(store, project.id, req.body, { runModel, buildAssets:buildStoryAssets });
    res.json(req.body.action === 'suggest' ? result : withHistory(project.id,result));
  }));
  router.post(base + '/assets', wrap((req, res) => res.json(setAssetMode(store, open(req).id, req.body))));
  router.post(base + '/direction', wrap((req, res) => res.json(saveDirection(store, open(req).id, req.body))));
}
