import { describe, expect, it } from 'vitest';
import { newDocument, newNode, parseDocument, type CanvasDocument, type GenerationDraft } from '../client/src/canvas/model';
import { currentAssets, planSmartReferences, smartLimits } from '../client/src/canvas/smartReferences';
import { resolveReferenceMentions } from '../client/src/canvas/referenceMentions';
import { matchAssets, prepareSelection, projectAssets } from '../client/src/utils/smartReferences';
import { defaultRoutingLimits } from '../shared/modelRouting';

const at = { x: 0, y: 0 };
const target = { ...newNode('video', at), generator: true };
const first = { ...newNode('image', at), title:'春天.png', src:'/spring.png' };
const last = { ...newNode('image', at), title:'冬天.jpg', src:'/winter.jpg' };
const draft: GenerationDraft = { kind:'video', model:'wan3.0th', prompt:'从春天变到冬天。', videoMode:'frames',
  ratio:'16:9', resolution:'720p', seconds:5 };
const limits = smartLimits('video', 'frames', {id:draft.model, name:'test', description:'', available:true});
const doc = { ...newDocument(), nodes:[target, first, last] };
function match(current: CanvasDocument, d = draft, projects: CanvasDocument[] = []) {
  const plan = matchAssets(d.prompt, [], projectAssets(projects, current, target.id), limits);
  return prepareSelection(plan, plan.groups.map(group => group.candidates[0]));
}

describe('canvas smart reference planning', () => {
  it('preserves both frame roles after saving and reordering the attached nodes', () => {
    const planned = planSmartReferences(doc, [], target, [], draft, match(doc), limits, at);
    const stored = parseDocument(JSON.parse(JSON.stringify(planned.next))).drafts![target.id];
    expect(stored).toMatchObject({firstFrameId:first.id,lastFrameId:last.id,videoMode:'frames'});
    expect(resolveReferenceMentions(stored.prompt, stored.referenceBindings!, [last, first], stored))
      .toEqual({prompt:'从春天 首帧参考图片 变到冬天 尾帧参考图片。',error:''});
    expect(doc.edges).toEqual([]);
  });

  it('validates model limits, total caps and mode-specific media restrictions before modifying the canvas', () => {
    const model = { id:'managed', name:'test', description:'', available:true,
      routingLimits:{...defaultRoutingLimits(),maxImages:9,maxVideos:3,maxAudios:3,maxReferences:1,firstFrame:true,lastFrame:false} };
    expect(smartLimits('video','frames',model)).toMatchObject({image:1,video:0,audio:0});
    expect(smartLimits('video','edit',model)).toMatchObject({image:9,video:1,audio:0});
    expect(smartLimits('image',undefined,model)).toMatchObject({image:9,video:0,audio:0});
    expect(smartLimits('audio',undefined,model)).toMatchObject({image:0,video:0,audio:0});
    const selected = match(doc);
    for (const max of [{ ...limits,image:1 },{ ...limits,total:1 }]) {
      expect(() => planSmartReferences(doc,[],target,[],draft,selected,max,at)).toThrow('超过');
    }
    expect(doc.edges).toEqual([]); expect(doc.drafts).toBeUndefined();
  });

  it('rejects newly cyclic, stale, expired and conflicting selections without leaving partial attachments', () => {
    const selected = match(doc);
    const cyclic = {...doc,edges:[{id:'out',from:target.id,to:last.id}]};
    expect(() => planSmartReferences(cyclic,[],target,[],draft,selected,limits,at)).toThrow('循环');
    const replaced = {...doc,nodes:[target,first,{...last,src:'/changed.png'}]};
    expect(() => planSmartReferences(replaced,[],target,[],draft,selected,limits,at)).toThrow('已变化');
    expect(() => planSmartReferences(doc,[],target,[],draft,{ ...selected,isCurrent:()=>false },limits,at)).toThrow('已变化');
    const conflict = {...draft,prompt:'手写 @Image1 保留，春天。'};
    expect(() => planSmartReferences(doc,[],target,[],conflict,match(doc,conflict),limits,at)).toThrow('手写编号');
    expect(doc.edges).toEqual([]); expect(doc.nodes).toHaveLength(3);
  });

  it('reuses an imported asset with its original identity after renaming and never duplicates its connection', () => {
    const remote = {...newDocument('远程项目'),nodes:[first]};
    const copy = {...first,id:'local-copy',title:'本地别名',origin:{projectId:remote.id,nodeId:first.id,title:remote.title}};
    const local = {...newDocument(),nodes:[target,copy]};
    const d: GenerationDraft = {...draft,prompt:'春天。',videoMode:'text'};
    const selected = match(local,d,[remote]);
    const planned = planSmartReferences(local,[remote],target,[],d,selected,limits,at);
    expect(planned.next.nodes).toHaveLength(2);
    expect(planned.next.edges).toMatchObject([{from:copy.id,to:target.id}]);
    expect(planned.draft).toMatchObject({videoMode:'reference',referenceBindings:{图片1:copy.id}});
    const current = currentAssets([copy],planned.draft.referenceBindings!,local.id);
    const nextPlan = matchAssets('春天。',current,projectAssets([remote],planned.next,target.id),limits);
    const repeat = prepareSelection(nextPlan,[nextPlan.groups[0].candidates[0]]);
    const repeated = planSmartReferences(planned.next,[remote],target,[copy],d,repeat,limits,at);
    expect(repeated.next.edges).toEqual(planned.next.edges);
    expect(repeated.draft.prompt).toBe('春天 @Image1。');
  });
});
