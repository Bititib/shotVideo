import { describe, expect, it } from 'vitest';
import { defaultRoutingLimits } from '../shared/modelRouting';
import type { VideoModel } from '../client/src/api/video';
import { createFrameNodes, supportsContinuation } from '../client/src/canvas/frameNodes';
import { frameReferences, videoInputError, VIDEO_EDIT_MODEL } from '../client/src/canvas/videoInputs';
import { newDocument, newNode, parseDocument, type CanvasDocument, type CanvasNode } from '../client/src/canvas/model';
import { nextNode, studioNode } from '../client/src/canvas/studioLayout';

const frame = { src:'data:image/png;base64,YQ==', width:1080, height:1920, time:4.125 };
const video: CanvasNode = { ...studioNode('video',{x:100,y:220}), title:'街景', src:'/api/media/original',
  model:'wan3.0th', ratio:'9:16', settings:{resolution:'1080p',seconds:10}, text:'旧提示词 @图片1',
  generator:true, job:{status:'done',contentId:17,message:'已生成'} };
const doc: CanvasDocument = { ...newDocument(), nodes:[video],
  drafts:{[video.id]:{kind:'video',videoMode:'edit',prompt:video.text,model:video.model!,ratio:'9:16',seconds:10,resolution:'1080p'}} };
const base: VideoModel = { id:'wan3.0th', name:'Wan', description:'', available:true, allowedSeconds:[5,10], rates:{'720p':1,'1080p':2} };
const managed: VideoModel = { ...base, id:'frames', allowedSeconds:[6,8], routingLimits:{...defaultRoutingLimits(),
  firstFrame:true, maxImages:1, defaultSeconds:8, resolutions:['720p'], ratios:['16:9','9:16']} };
const overlap = (a: CanvasNode, b: CanvasNode) =>
  a.x + a.width > b.x && b.x + b.width > a.x && a.y + a.height > b.y && b.y + b.height > a.y;

describe('canvas video frame nodes', () => {
  it.each([['first','首帧'],['last','尾帧'],['current','当前帧 4.13s']] as const)('creates an independent %s image without copying the source job', (action,label) => {
    const before = structuredClone(doc);
    const { next, image, target } = createFrameNodes(doc,video,action,frame,false,[]);
    expect(image).toMatchObject({kind:'image',src:frame.src,ratio:'9:16',title:'街景 · ' + label,text:''});
    expect(image.x).toBeGreaterThan(video.x + video.width);
    expect(image.job).toBeUndefined();
    expect(image.generator).toBe(false);
    expect(target).toBeUndefined();
    expect(next.edges).toEqual([]);
    expect(next.drafts).toEqual(doc.drafts);
    expect(next.nodes).toEqual([video,image]);
    expect(parseDocument(next).nodes.at(-1)?.src).toBe(frame.src);
    expect(doc).toEqual(before);
  });

  it.each([true,false])('places repeat extractions and the complete linked pair without moving or overlapping existing nodes, vertical=%s', vertical => {
    const far = nextNode(nextNode(video,'image',vertical),'video',vertical);
    const blocker = {...far,width:860,height:840};
    const initial = {...doc,nodes:[video,blocker]};
    const first = createFrameNodes(initial,video,'last',frame,vertical,[]);
    const second = createFrameNodes(first.next,video,'continue',frame,vertical,[]);
    expect(second.image.title).not.toBe(first.image.title);
    expect(second.next.nodes.slice(0,2)).toEqual([video,blocker]);
    second.next.nodes.forEach((node,index) => {
      for (const before of second.next.nodes.slice(0,index)) expect(overlap(node,before)).toBe(false);
    });
    expect(vertical ? second.target!.y > second.image.y : second.target!.x > second.image.x).toBe(true);
    expect(second.next.drafts![second.target!.id]).toMatchObject({model:'',firstFrameId:second.image.id});
  });

  it('retains compatible model settings, connects only the captured image and restores the first-frame role on reload', () => {
    const {next, image, target} = createFrameNodes(doc,video,'continue',frame,false,[managed,base]);
    const restored = parseDocument(JSON.parse(JSON.stringify(next)));
    const draft = restored.drafts![target!.id];
    expect(target!.job).toBeUndefined();
    expect(target!).toMatchObject({kind:'video',generator:true,text:'',title:'街景 · 尾帧续拍'});
    expect(draft).toMatchObject({kind:'video',videoMode:'frames',firstFrameId:image.id,lastFrameId:'',referenceBindings:{图片1:image.id},
      prompt:'',model:base.id,resolution:'1080p',ratio:'9:16',seconds:10});
    expect(restored.edges).toEqual([{id:expect.any(String),from:image.id,to:target!.id}]);
    const incoming = restored.nodes.filter(node=>restored.edges.some(e=>e.to===target!.id && e.from===node.id));
    expect(frameReferences(draft,incoming).map(n=>n.src)).toEqual([frame.src]);
    expect(videoInputError(draft,incoming)).toBe('');
    expect(next.drafts![video.id]).toBe(doc.drafts![video.id]);
  });

  it('skips edit-only, unavailable and incompatible routes, and selects a legal first-frame-only draft', () => {
    const excluded = [
      {...base,id:VIDEO_EDIT_MODEL}, {...base,available:false}, {...base,id:'text'},
      {...base,routingLimits:{...managed.routingLimits!,firstFrame:false}},
      {...base,routingLimits:{...managed.routingLimits!,maxReferences:0}},
      {...base,routingLimits:{...managed.routingLimits!,minImages:2,maxImages:2}},
    ];
    expect(excluded.some(supportsContinuation)).toBe(false);
    const {next,image,target} = createFrameNodes(doc,video,'continue',frame,true,[...excluded,managed]);
    const draft = next.drafts![target!.id];
    expect(draft).toMatchObject({model:managed.id,ratio:'9:16',seconds:8,resolution:'720p',firstFrameId:image.id,lastFrameId:''});
    expect(videoInputError(draft,[image],managed.routingLimits)).toBe('');
  });

  it('derives portrait orientation from uploaded media with no model or draft', () => {
    const source = {...newNode('video',{x:0,y:0}),src:'/media/upload.mp4'};
    const {next,target} = createFrameNodes({...newDocument(),nodes:[source]},source,'continue',frame,true,[managed]);
    expect(next.drafts![target!.id].ratio).toBe('9:16');
  });

  it('accepts a cached catalog without the optional duration or output lists', () => {
    const model = {...base, routingLimits:{firstFrame:true,maxImages:1} as VideoModel['routingLimits']};
    const {next,target} = createFrameNodes(doc,video,'continue',frame,false,[model]);
    expect(next.drafts![target!.id]).toMatchObject({model:base.id,seconds:10,ratio:'9:16',resolution:'1080p'});
  });

  it('rejects a partial pair or invalid dimensions without inserting anything', () => {
    const full = {...doc,nodes:Array.from({length:999},(_,i)=>({...video,id:String(i)}))};
    expect(()=>createFrameNodes(full,video,'continue',frame,false,[])).toThrow('容量');
    expect(full.nodes).toHaveLength(999);
    expect(()=>createFrameNodes(doc,video,'last',{...frame,width:0},false,[])).toThrow('有效的视频帧');
  });
});
