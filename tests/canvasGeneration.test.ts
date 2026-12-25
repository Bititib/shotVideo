import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyGenerationEvent, applyPendingGeneration, streamGeneration } from '../client/src/canvas/generation';
import { newNode } from '../client/src/canvas/model';
afterEach(() => vi.unstubAllGlobals());
describe('canvas generation lifecycle', () => {
  it('refreshes stale 90 percent from polling without claiming a saved video is ready', () => {
    const node = { ...newNode('video', { x: 0, y: 0 }), job: { status: 'running' as const, contentId: 12, message: '90%', progress: 90 } };
    const updated = applyPendingGeneration(node, { status: 'processing', metadata: JSON.stringify({ progress: 100, progressText: '视频已生成，正在保存到本站存储' }) });
    expect(updated.job).toMatchObject({ status: 'running', progress: 100, message: '视频已生成，正在保存到本站存储' });
    expect(updated.src).toBeUndefined();
    expect(applyPendingGeneration(updated, { metadata: { progress: 100, progressText: updated.job!.message } })).toBe(updated);
    const completed = applyGenerationEvent(updated, { type: 'complete', videoUrl: '/uploads/video.mp4' });
    expect(completed.job?.status).toBe('done');
    expect(completed.src).toBe('/uploads/video.mp4');
  });
  it('keeps the same accepted job through query and storage recovery without duplicating versions',()=>{
    const node={...newNode('image',{x:0,y:0}),job:{status:'running' as const,contentId:20313,requestId:'one',message:''}};
    const query=applyPendingGeneration(node,{status:'review',metadata:{reviewKind:'query'}});
    expect(query.job?.message).toContain('同步原任务');
    const saving={requiresReview:true,upstreamGenerated:true,resultSaveError:'503'};
    const pending=applyPendingGeneration(query,{metadata:saving});
    expect(pending.job).toMatchObject({contentId:20313,status:'running',requestId:'one'});
    expect(pending.job?.message).toContain('保存');
    expect(applyPendingGeneration(pending,{metadata:saving})).toBe(pending);
    const complete={type:'complete',imageUrls:['/uploads/one.png']};
    const done=applyGenerationEvent(pending,complete);
    expect(done.job?.status).toBe('done');
    expect(applyGenerationEvent(done,complete).versions).toHaveLength(1);
    expect(applyPendingGeneration(node,{status:'review',metadata:{reviewKind:'settlement'}}).job?.message).toContain('结算');
    expect(applyPendingGeneration(node,{status:'review'}).job?.message).toContain('提交结果待核实');
  });
  it('tolerates malformed metadata and leaves completed tasks alone', () => {
    const node = { ...newNode('video', { x: 0, y: 0 }), job: { status: 'running' as const, message: '', progress: 90 } };
    expect(applyPendingGeneration(node, { metadata: 'bad json' }).job?.progress).toBe(90);
    const done = applyGenerationEvent(node, { type: 'complete', videoUrl: '/done.mp4' });
    expect(applyPendingGeneration(done, { metadata: { progress: 1 } })).toBe(done);
  });
  it('retains all batch results, deduplicates terminal URLs and keeps previous runs', () => {
    let node = { ...newNode('image', { x: 0, y: 0 }), job: { status: 'running' as const, requestId: 'batch', expectedCount: 4, message: '' } } as import('../client/src/canvas/model').CanvasNode;
    node = applyGenerationEvent(node, { type: 'image_ready', imageUrl: '/a.png' });
    expect(node.job?.status).toBe('running');
    node = applyGenerationEvent(node, { type: 'image_ready', imageUrl: '/b.png' });
    node = applyGenerationEvent(node, { type: 'complete', imageUrls: ['/a.png', '/b.png', '/c.png', '/d.png'], contentId: 21 });
    expect(node.versions?.map(v => v.src)).toEqual(['/a.png', '/b.png', '/c.png', '/d.png']);
    expect(node.src).toBe('/a.png'); expect(node.job?.status).toBe('done');
    node = applyGenerationEvent({ ...node, src: undefined, job: { status: 'running', requestId: 'next', message: '' } }, { type: 'image_ready', imageUrl: '/next.png' });
    expect(node.versions).toHaveLength(5); expect(node.src).toBe('/next.png');
  });
  it('parses split streaming lines and the final event without a newline', async () => {
    vi.stubGlobal('localStorage', { getItem: () => 'test-token' });
    const encoder = new TextEncoder();
    const body = new ReadableStream({ start(controller) {
      for (const chunk of ['data: {"type":"status","content', 'Id":7}\n\ndata: {"type":"image_ready","imageUrl":"/uploads/a.png"}\n', 'data: {"type":"complete","contentId":7}']) controller.enqueue(encoder.encode(chunk));
      controller.close();
    } });
    const fetch = vi.fn().mockResolvedValue(new Response(body)); vi.stubGlobal('fetch', fetch);
    const events: any[] = [];
    await streamGeneration('image', { prompt: 'test' }, new AbortController().signal, e => events.push(e));
    expect(events).toHaveLength(3); expect(events[0].contentId).toBe(7); expect(events[2].type).toBe('complete');
    expect(fetch.mock.calls[0][0]).toBe('/api/image-gen/generate');
  });
  it('never discards a ready image because a later stream event has no result', () => {
    const node = { ...newNode('image', { x: 0, y: 0 }), job: { status: 'running' as const, message: '' } };
    const done = applyGenerationEvent(node, { type: 'image_ready', imageUrl: '/uploads/test.png' });
    expect(applyGenerationEvent(done, { type: 'complete' })).toBe(done);
    expect(applyGenerationEvent(done, { type: 'error', message: 'stream disconnected' })).toBe(done);
  });
  it('retains the content ID after errors for traceability', () => {
    const node = { ...newNode('video', { x: 0, y: 0 }), job: { status: 'running' as const, contentId: 12, message: '' } };
    expect(applyGenerationEvent(node, { type: 'error', message: 'failed' }).job).toMatchObject({ contentId: 12, status: 'running' });
  });
  it('surfaces authorization failures without creating a fake result', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: '请先登录' }), { status: 401 })));
    const onEvent = vi.fn();
    await expect(streamGeneration('video', {}, new AbortController().signal, onEvent)).rejects.toThrow('请先登录');
    expect(onEvent).not.toHaveBeenCalled();
  });
});

it('Midjourney partial candidates stay recoverable until the backend confirms the complete batch',async()=>{
 const {HUSS_MJ_MODEL}=await import('../shared/hussMidjourney');
 let node:import('../shared/canvasModel').CanvasNode={...newNode('image',{x:0,y:0}),model:HUSS_MJ_MODEL,settings:{resolution:'2K',seconds:5,mjOptions:{seed:0,style:'raw'}},job:{status:'running',requestId:'mj',contentId:42,expectedCount:1,message:''}};
 node=applyGenerationEvent(node,{type:'image_ready',imageUrl:'/uploads/a.png'});expect(node.job?.status).toBe('running');
 node=applyGenerationEvent(node,{type:'error',message:'stream lost'});expect(node.job?.status).toBe('running');
 node=applyPendingGeneration(node,{status:'processing',metadata:{progressText:'图片已生成，保存暂时失败，正在重试'}});expect(node.job?.status).toBe('running');
 node=applyGenerationEvent(node,{type:'complete',imageUrls:['/uploads/a.png','/uploads/b.png'],contentId:42});
 expect(node.job?.status).toBe('done');expect(node.versions).toHaveLength(2);expect(node.versions?.[1].mjOptions).toEqual({seed:0,style:'raw'});
});
it('Midjourney payload forces one call and numeric quality while other models omit its style fields',async()=>{
 const {canvasImageParameters}=await import('../client/src/canvas/generation');
 expect(canvasImageParameters({model:'Midjourney V8.2',count:4,resolution:'2K',mjOptions:{quality:'0.5',seed:0,tile:false,stylize:'200'}})).toEqual({n:1,quality:'0.5',seed:0,tile:false,stylize:'200'});
 expect(canvasImageParameters({model:'other',count:2,resolution:'2K',mjOptions:{style:'raw'}})).toEqual({n:2,quality:'medium'});
});
it('canvas backups retain Midjourney options on drafts, nodes and historical versions',async()=>{
 const {parseDocument,newDocument}=await import('../shared/canvasModel');const mjOptions={seed:0,tile:false,style:'raw',quality:'2',sref:'https://example.com/style.png'};
 const node={...newNode('image',{x:0,y:0}),settings:{resolution:'1K',seconds:5,mjOptions},versions:[{id:'v1',src:'/uploads/a.png',prompt:'test',createdAt:1,mjOptions}]};
 const doc=parseDocument({...newDocument(),nodes:[node],drafts:{[node.id]:{kind:'image',model:'Midjourney V8.2',prompt:'test',ratio:'1:1',resolution:'1K',seconds:5,mjOptions}}});
 expect(doc.nodes[0].settings?.mjOptions).toEqual(mjOptions);expect(doc.nodes[0].versions?.[0].mjOptions).toEqual(mjOptions);expect(doc.drafts?.[node.id].mjOptions).toEqual(mjOptions);
});

it('keeps canvas references and prompt when the server confirms undo',()=>{
  const node={...newNode('video',{x:0,y:0}),text:'@Image1 @Audio1',job:{status:'running' as const,requestId:'canvas-test',progress:0,message:'等待发送'}};
  const updated=applyGenerationEvent(node,{type:'error',undone:true,contentId:42});
  expect(updated.text).toBe(node.text);
  expect(updated.job).toMatchObject({status:'error',contentId:42,message:expect.stringContaining('已撤销')});
  expect(updated.src).toBe(node.src);
});
