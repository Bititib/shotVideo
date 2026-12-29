import { describe, expect, it } from 'vitest';
import { newDocument, newNode, parseDocument, type CanvasDocument, type GenerationDraft } from '../client/src/canvas/model';
import { currentAssets, planSmartReferences, smartLimits } from '../client/src/canvas/smartReferences';
import { resolveReferenceMentions } from '../client/src/canvas/referenceMentions';
import { LOCAL_ASSET_PROJECT, matchAssets, prepareSelection, projectAssets } from '../client/src/utils/smartReferences';
import { defaultRoutingLimits } from '../shared/modelRouting';

const at = { x: 0, y: 0 };
const target = { ...newNode('video', at), generator: true };
const first = { ...newNode('image', at), title:'春天.png', src:'/spring.png' };
const last = { ...newNode('image', at), title:'冬天.jpg', src:'/winter.jpg' };
const draft: GenerationDraft = { kind:'video', model:'wan3.0th', prompt:'从春天 @春天 变到冬天 @冬天。', videoMode:'frames',
  ratio:'16:9', resolution:'720p', seconds:5 };
const limits = smartLimits('video', 'frames', {id:draft.model, name:'test', description:'', available:true});
const doc = { ...newDocument(), nodes:[target, first, last] };
function match(current: CanvasDocument, d = draft, projects: CanvasDocument[] = []) {
  const plan = matchAssets(d.prompt, [], projectAssets(projects, current, target.id), limits);
  return prepareSelection(plan, plan.groups.map(group => group.candidates[0]));
}

describe('canvas smart reference planning', () => {
  it('preserves both frame roles after saving and reordering the attached nodes', () => {
    const planned = planSmartReferences(doc, target, [], draft, match(doc), limits, at);
    const stored = parseDocument(JSON.parse(JSON.stringify(planned.next))).drafts![target.id];
    expect(stored).toMatchObject({firstFrameId:first.id,lastFrameId:last.id,videoMode:'frames'});
    expect(resolveReferenceMentions(stored.prompt, stored.referenceBindings!, [last, first], stored))
      .toEqual({prompt:'从春天 首帧参考图片 变到冬天 尾帧参考图片。',error:''});
    expect(doc.edges).toEqual([]);
  });

  it('does not silently turn an unused connected image back into a tail frame when matching', () => {
    const refs = [last,first];
    const local = {...doc,edges:refs.map(node=>({id:'edge-'+node.id,from:node.id,to:target.id}))};
    const d = {...draft, prompt:'春天 @春天。', firstFrameId:first.id, lastFrameId:''};
    const planned = planSmartReferences(local,target,refs,d,match(local,d),limits,at);
    expect(planned.draft).toMatchObject({firstFrameId:first.id,lastFrameId:'',prompt:d.prompt,namedReferences:[{labels:['图片2']}]});
    expect(planned.next.edges).toBe(local.edges);
    const unused = {...d,prompt:'冬天 @冬天。'};
    expect(()=>planSmartReferences(local,target,refs,unused,match(local,unused),limits,at)).toThrow('首帧或尾帧');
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
      expect(() => planSmartReferences(doc,target,[],draft,selected,max,at)).toThrow('超过');
    }
    expect(doc.edges).toEqual([]); expect(doc.drafts).toBeUndefined();
  });

  it('rejects newly cyclic, stale, expired and conflicting selections without leaving partial attachments', () => {
    const selected = match(doc);
    const cyclic = {...doc,edges:[{id:'out',from:target.id,to:last.id}]};
    expect(() => planSmartReferences(cyclic,target,[],draft,selected,limits,at)).toThrow('循环');
    const replaced = {...doc,nodes:[target,first,{...last,src:'/changed.png'}]};
    expect(() => planSmartReferences(replaced,target,[],draft,selected,limits,at)).toThrow('已变化');
    expect(() => planSmartReferences(doc,target,[],draft,{ ...selected,isCurrent:()=>false },limits,at)).toThrow('已变化');
    const conflict = {...draft,prompt:'手写 @Image1 保留，春天 @春天。'};
    expect(() => planSmartReferences(doc,target,[],conflict,match(doc,conflict),limits,at)).toThrow('手写编号');
    expect(doc.edges).toEqual([]); expect(doc.nodes).toHaveLength(3);
  });

  it('reuses an imported asset with its original identity after renaming and never duplicates its connection', () => {
    const remote = {...newDocument('远程项目'),nodes:[first]};
    const copy = {...first,id:'local-copy',title:'本地别名',origin:{projectId:remote.id,nodeId:first.id,title:remote.title}};
    const local = {...newDocument(),nodes:[target,copy]};
    const d: GenerationDraft = {...draft,prompt:'春天 @春天。',videoMode:'text'};
    const selected = match(local,d,[remote]);
    const planned = planSmartReferences(local,target,[],d,selected,limits,at);
    expect(planned.next.nodes).toHaveLength(2);
    expect(planned.next.edges).toMatchObject([{from:copy.id,to:target.id}]);
    expect(planned.draft).toMatchObject({videoMode:'reference',referenceBindings:{图片1:copy.id}});
    const current = currentAssets([copy],planned.draft.referenceBindings!,local.id);
    const nextPlan = matchAssets('春天 @春天。',current,projectAssets([remote],planned.next,target.id),limits);
    const repeat = prepareSelection(nextPlan,[nextPlan.groups[0].candidates[0]]);
    const repeated = planSmartReferences(planned.next,target,[copy],d,repeat,limits,at);
    expect(repeated.next.edges).toEqual(planned.next.edges);
    expect(repeated.draft.prompt).toBe(d.prompt);
    expect(repeated.draft.namedReferences).toEqual([{start:3,text:'@春天',labels:['图片1']}]);
  });
  it('reuses the exact unedited local import after cloud sync changes its URL, never a changed copy', () => {
    const asset = {...first,id:'local-image',src:'data:image/png;base64,AA=='};
    const source = {...newDocument('本地资产库'),id:LOCAL_ASSET_PROJECT,nodes:[asset]};
    const copy = {...first,id:'copy',src:'/api/media/9c55effb-8499-4a8b-aa41-65ad53e7b19d',
      origin:{projectId:source.id,nodeId:asset.id,title:source.title}};
    const local = {...doc,nodes:[target,copy]};
    const d: GenerationDraft = {...draft,prompt:'春天 @春天。',videoMode:'reference'};
    const library = projectAssets([source],local,target.id);
    const plan = matchAssets(d.prompt,[],library,limits);
    expect(plan.groups[0].candidates.map(a=>a.id)).toEqual([copy.id]);
    // A local copy is eligible. A selection that still points to the
    // account library is rejected even if a copy happens to exist.
    const single = matchAssets(d.prompt,[],library.slice(1),limits);
    const selected = prepareSelection(single,[single.groups[0].candidates[0]]);
    expect(() => planSmartReferences(local,target,[],d,selected,limits,at)).toThrow(/本项目缺少素材/);
    const localSelection = prepareSelection(plan, [plan.groups[0].candidates[0]]);
    const planned = planSmartReferences(local,target,[],d,localSelection,limits,at);
    expect(planned.next.nodes).toHaveLength(2);
    expect(planned.next.edges).toMatchObject([{from:copy.id,to:target.id}]);
    for (const changed of [
      {...copy,src:'/another.png'},
      {...copy,origin:{...copy.origin,nodeId:'different'}},
      {...copy,versions:[{id:'edited',src:copy.src,createdAt:1,prompt:'edit'}]},
      {...copy,generator:true},
    ]) {
      const updated = {...local,nodes:[target,changed]};
      expect(matchAssets(d.prompt,[],projectAssets([source],updated,target.id),limits).groups[0].candidates).toHaveLength(2);
    }
  });

  it('keeps a named connected node distinct when two imported copies still have identical media bytes', () => {
    const copy = {...last, src:first.src};
    const refs = [first, copy];
    const local = {...doc,nodes:[target,...refs],edges:refs.map(n => ({id:'edge-'+n.id,from:n.id,to:target.id}))};
    const d: GenerationDraft = {...draft,prompt:'冬天 @冬天 雪景',videoMode:'reference',referenceBindings:{图片1:first.id,图片2:copy.id}};
    const current = currentAssets(refs,d.referenceBindings!,local.id);
    const m = matchAssets(d.prompt,current,projectAssets([],local,target.id),limits);
    const selection = prepareSelection(m,m.groups.map(g => g.candidates[0]));
    const result = planSmartReferences(local,target,refs,d,selection,limits,at);
    expect(result.draft.prompt).toBe(d.prompt);
    expect(result.next.edges).toEqual(local.edges);
    const replaced = {...copy,src:'/changed.png'};
    expect(resolveReferenceMentions(result.draft.prompt, result.draft.referenceBindings!, [replaced,first], result.draft))
      .toEqual({prompt:'冬天 @Image1 雪景',error:''});
  });
  it.each([false,true])('connects the named local node even when its URL is shared with another node, linked=%s', linked => {
    const copy = {...last,src:first.src};
    const refs = linked ? [first] : [];
    const local = {...doc,nodes:[target,first,copy],edges:refs.map(n=>({id:'in',from:n.id,to:target.id}))};
    const d: GenerationDraft = {...draft,prompt:'冬天 @冬天。',videoMode:'reference',referenceBindings:linked ? {图片1:first.id} : {}};
    const current = currentAssets(refs,d.referenceBindings!,local.id);
    const m = matchAssets(d.prompt,current,projectAssets([],local,target.id),limits);
    const selected = prepareSelection(m,m.groups.map(g=>g.candidates[0]));
    expect(selected.additions.map(asset=>asset.id)).toEqual([copy.id]);
    const planned = planSmartReferences(local,target,refs,d,selected,limits,at);
    expect(planned.next.edges.map(edge=>edge.from)).toEqual(linked ? [first.id,copy.id] : [copy.id]);
    expect(planned.draft.prompt).toBe(d.prompt);
    expect(planned.draft.namedReferences?.[0].labels).toEqual([linked ? '图片2' : '图片1']);
    expect(planned.draft.referenceBindings?.[linked ? '图片2' : '图片1']).toBe(copy.id);
  });
  it('rejects even an explicit foreign candidate in the automatic planner without mutating the graph', () => {
    const a = {...newDocument('甲项目'),nodes:[first]};
    const b = {...newDocument('乙项目'),nodes:[{...first}]};
    const local = {...newDocument(),nodes:[target]};
    const d: GenerationDraft = {...draft,prompt:'春天 @春天。',videoMode:'reference'};
    const m = matchAssets(d.prompt,[],projectAssets([a,b],local,target.id),limits);
    expect(m.groups[0].candidates.map(asset=>asset.projectId)).toEqual([a.id,b.id]);
    const selected = prepareSelection(m,[m.groups[0].candidates[1]]);
    expect(()=>planSmartReferences(local,target,[],d,selected,limits,at)).toThrow(/本项目缺少素材「春天.png」/);
    expect(local.nodes).toEqual([target]);
    expect(local.edges).toEqual([]);
    const ordinary = matchAssets(d.prompt,[],projectAssets([a,b]),limits);
    expect(ordinary.groups[0].candidates).toHaveLength(1);
  });
  it.each(['@Image1','@参考图片1','@1'])('protects unseen %s in connected text from an accidental new binding', token => {
    const text = {...newNode('text',at),text:'继续使用 '+token+' 的人物'};
    const local = {...doc,nodes:[target,text,first],edges:[{id:'in',from:text.id,to:target.id}]};
    const d: GenerationDraft = {...draft,prompt:'春天 @春天。',videoMode:'reference'};
    const planned = planSmartReferences(local,target,[text],d,match(local,d),limits,at);
    expect(planned.draft.referenceBindings).toEqual({图片2:first.id});
    expect(planned.next.edges.map(e=>e.from)).toEqual([text.id,first.id]);
    expect(resolveReferenceMentions(text.text,planned.draft.referenceBindings!,[text,first],d).error).toContain(token);
    expect(resolveReferenceMentions(planned.draft.prompt,planned.draft.referenceBindings!,[text,first],planned.draft))
      .toEqual({prompt:'春天 @Image1。',error:''});
    expect(local.edges).toHaveLength(1);
    expect(text.text).toBe('继续使用 '+token+' 的人物');
  });

  it('auto-links reused (· 引用) and category-prefixed (角色：/场景：) canvas nodes when referenced with @名称', () => {
    const actor = { ...newNode('image', at), title: '角色：海波东.png · 引用', src: '/haibodong.png' };
    const scene = { ...newNode('image', at), title: '场景：铁锁城门.jpg', src: '/gate.jpg' };
    const local = { ...newDocument(), nodes: [target, actor, scene] };
    const d: GenerationDraft = { ...draft, prompt: '人物：@海波东、场景：@铁锁城门。', videoMode: 'reference' };
    const wideLimits = { image: 9, video: 3, audio: 3 };
    const plan = matchAssets(d.prompt, [], projectAssets([], local, target.id), wideLimits, { mentionsOnly:true });
    expect(plan.groups.map(g => g.candidates[0].id)).toEqual([actor.id, scene.id]);
    const selected = prepareSelection(plan, plan.groups.map(g => g.candidates[0]));
    const planned = planSmartReferences(local, target, [], d, selected, wideLimits, at);
    expect(planned.next.edges.map(e => ({ from: e.from, to: e.to }))).toEqual([
      { from: actor.id, to: target.id },
      { from: scene.id, to: target.id },
    ]);
    // Keep the exact name in the editable draft. Only the request uses ordinals.
    expect(planned.draft.prompt).toBe(d.prompt);
    expect(resolveReferenceMentions(d.prompt, planned.draft.referenceBindings!, [actor,scene], planned.draft).prompt)
      .toBe('人物：@Image1、场景：@Image2。');
    expect(planned.draft.referenceBindings).toEqual({ 图片1:actor.id, 图片2:scene.id });
  });
  it('only links the marked occurrence, even next to plain text and existing numbered references', () => {
    const actor = {...first, title:'角色：林夏.png'};
    const other = {...last, title:'林夏雨.jpg'};
    const shot = {...newNode('image', at), title:'镜头.png', src:'/shot.png'};
    const background = {...newNode('image', at), title:'背景', src:'/background.png'};
    const library = projectAssets([], {...doc,nodes:[actor,other,shot]},target.id);
    const current = currentAssets([background], {图片1:background.id}, doc.id);
    const select = (text:string) => {
      const plan = matchAssets(text, current, library, limits, {mentionsOnly:true});
      return prepareSelection(plan, plan.groups.map(group => group.candidates[0]));
    };
    const plain = '镜头二：林夏看向林夏雨，参考林夏雨.jpg，背景 @Image1。';
    expect(select(plain).matched).toEqual([]);
    expect(select(plain + '＠林夏雨转身。').prompt).toBe(plain + '@Image2转身。');
    expect(select('@林夏').additions.map(a=>a.id)).toEqual([actor.id]);
    expect(select('林夏经过@林夏，林夏雨。').prompt).toBe('林夏经过@Image2，林夏雨。');
  });
  it('requires an exact, unique current-project title for numbered images, audio, video and scenes', () => {
    const nodes = [
      {...newNode('image',at),title:'角色：图片2',src:'/alias.png'},
      {...newNode('image',at),title:'图片2 · 副本',src:'/copy.png'},
      {...newNode('image',at),title:'图片2',src:'/actor.png'},
      {...newNode('image',at),title:'场景',src:'/short.png'},
      {...newNode('video',at),title:'视频2',src:'/dance.mp4'},
      {...newNode('audio',at),title:'音频4',src:'/voice.wav'},
      {...newNode('audio',at),title:'音频4',src:'/another.wav'},
      {...newNode('image',at),title:'医生',src:'/a.png'},
      {...newNode('image',at),title:'医生',src:'/b.png'},
    ];
    const local = {...newDocument(),nodes};
    const remote = {...newDocument(),nodes:[{...newNode('image',at),title:'场景4',src:'/foreign.png'}]};
    const prompt = '@图片2（Charles），@场景4（Shop），@视频2，@音频4，@医生。';
    const plan = matchAssets(prompt,[],projectAssets([remote],local),{image:5,audio:2,video:2},{
      canvasId:local.id,mentionsOnly:true,unboundReferences:[0,prompt.indexOf('@视频2'),prompt.indexOf('@音频4')],
    });
    expect(plan.groups.map(group=>group.candidates.map(item=>item.src))).toEqual([['/actor.png'],['/dance.mp4']]);
    expect(plan.missing).toEqual(['场景4']);
    expect(plan.ambiguous).toEqual(['音频4','医生']);
  });
  it('ranks current-project filenames by full name then unique stem within the requested media type', () => {
    const nodes = [
      {...newNode('image',at),title:'图片2.PNG',src:'/actor.png'},
      {...newNode('image',at),title:'图片20.png',src:'/wrong.png'},
      {...newNode('video',at),title:'视频2.mp4',src:'/dance.mp4'},
      {...newNode('audio',at),title:'音频4.wav',src:'/voice.wav'},
      {...newNode('image',at),title:'场景4.webp',src:'/shop.webp'},
      {...newNode('image',at),title:'张三.png',src:'/file.png'},
      {...newNode('image',at),title:'张三',src:'/exact.png'},
      {...newNode('video',at),title:'图片2',src:'/wrong-kind.mp4'},
      {...newNode('image',at),title:'角色：图片2.jpg',src:'/alias.jpg'},
      {...newNode('image',at),title:'图片2 · 副本.png',src:'/copy.png'},
    ];
    const local = {...newDocument(),nodes};
    const remote = {...newDocument(),nodes:[{...newNode('image',at),title:'图片2',src:'/remote.png'}]};
    const prompt = '图片2 张三.png，@图片2，＠视频2，@音频4，@场景4，@张三，@张三.png，@图片2.jpg。';
    const plan = matchAssets(prompt,[],projectAssets([remote],local),{image:9,audio:2,video:2},{
      canvasId:local.id,mentionsOnly:true,unboundReferences:['@图片2','＠视频2','@音频4','@图片2.jpg'].map(s=>prompt.indexOf(s)),
    });
    expect(plan.groups.map(g=>g.candidates.map(a=>a.src))).toEqual([
      ['/actor.png'],['/dance.mp4'],['/voice.wav'],['/shop.webp'],['/exact.png'],['/file.png'],
    ]);
    expect(plan.missing).toEqual(['图片2.jpg']);
    expect(plan.ambiguous).toEqual([]);
  });
  it('never fills missing names by position, alias, partial number, copy suffix or unknown extension', () => {
    const nodes = ['图片20.png','任意图片','角色：图片2.png','图片2 · 副本','图片2.png · 引用','图片2.zip','图片2.jpg.png']
      .map(title=>({...newNode('image',at),title,src:'/'+title}));
    const local = {...newDocument(),nodes};
    const plan = matchAssets('@图片2',currentAssets(nodes.slice(0,2),{},local.id),projectAssets([],local),{image:9},{
      canvasId:local.id,mentionsOnly:true,unboundReferences:[0],
    });
    expect(plan.groups).toEqual([]);
    expect(plan.missing).toEqual(['图片2']);
  });
  it('does not turn literal text, legacy placeholders or unmarked canvas numbers into new edges', () => {
    const library = ['Fox', '考图片4', 'ref_0]', '小红'].map(title => ({...first, id:title, title, src:'/'+title}));
    const text = 'fox@Fox.com https://example.com/@Fox @@Fox ＠＠小红 @ 小红 [ref_0] 参考图片4';
    const plan = matchAssets(text, [], library, limits, {mentionsOnly:true});
    expect(plan.groups).toEqual([]);
    expect(plan.reserved).toEqual(new Set([]));
  });
  it('lists only explicit missing names, once per asset, excluding URLs, email, escapes and numbered markers', () => {
    const text = 'Charles @Charles，＠Sato走进房间。@charles，@花园.png。a@b.test https://a.test/@fox @@Fox @Image1 @图片2 @Video1 @音频9 参考图片4 @';
    const plan = matchAssets(text, [], [], limits, {mentionsOnly:true});
    expect(plan.missing).toEqual(['Charles','Sato','花园.png']);
  });
});
