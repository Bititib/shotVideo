import { describe, it, expect } from 'vitest';
import { newDocument, newNode, parseDocument } from '../client/src/canvas/model';
import { bindReferences, insertReference, resolveReferenceMentions } from '../client/src/canvas/referenceMentions';

const first = {...newNode('image',{x:0,y:0}),title:'同名图片',src:'/dog.png'};
const second = {...newNode('image',{x:0,y:0}),title:'同名图片',src:'/cat.png'};
const options = {kind:'image' as const};
describe('canvas reference identity',()=>{
  it('binds identical titles to distinct nodes and translates reordered input arrays',()=>{
    const bindings=bindReferences({},[first,second]);
    expect(resolveReferenceMentions('@图片1 的主体，@图片2 的背景',bindings,[second,first],options))
      .toEqual({prompt:'@Image2 的主体，@Image1 的背景',error:''});
    expect(bindReferences(bindings,[{...first,title:'改名'},second])).toEqual(bindings);
  });
  it('does not silently reassign disconnected references or reuse their labels',()=>{
    const bindings=bindReferences({},[first]);
    const next=bindReferences(bindings,[second]);
    expect(next['图片1']).toBe(first.id);
    expect(next['图片2']).toBe(second.id);
    expect(resolveReferenceMentions('@图片1',next,[second],options).error).toContain('已断开');
    expect(resolveReferenceMentions('@图片99',next,[second],options).error).toContain('不可用');
  });
  it('resolves frame roles and rejects unused frames',()=>{
    const bindings=bindReferences({},[first,second]);
    const mode={kind:'video' as const,videoMode:'frames' as const,firstFrameId:second.id};
    expect(resolveReferenceMentions('@图片2',bindings,[first,second],mode).prompt).toBe('首帧参考图片');
    expect(resolveReferenceMentions('@图片1',bindings,[first,second],mode).error).toContain('未设为');
  });
  it('inserts at the caret and retains following text',()=>{
    expect(insertReference('使用@猫 做背景',2,4,'图片2')).toEqual({prompt:'使用@Image2  做背景',caret:10});
  });
  it('keeps duplicate names, independent media numbering and repeated hand-written mentions after reordering', () => {
    const audio = {...newNode('audio',{x:0,y:0}),title:first.title,src:'/a.wav'};
    const audio2 = {...audio,id:'other-audio',src:'/b.wav'};
    const video = {...newNode('video',{x:0,y:0}),title:first.title,src:'/walk.mp4'};
    const bindings = bindReferences({}, [first, audio, video, second, audio2, first]);
    expect(bindings).toEqual({图片1:first.id,图片2:second.id,视频1:video.id,音频1:audio.id,音频2:audio2.id});
    expect(resolveReferenceMentions('@Image1 使用 @Audio2，@图片2 使用 ＠音频1。@Image1 参考 @Video1', bindings,
      [audio2, second, first, video, audio], {kind:'video', videoMode:'multimodal'}))
      .toEqual({prompt:'@Image2 使用 @Audio1，@Image1 使用 @Audio2。@Image2 参考 @Video1',error:''});
    expect(resolveReferenceMentions('＠图2 @image1 @audio1 @video1 @Image2_suffix', bindings,
      [audio2, second, first, video, audio], {kind:'video', videoMode:'multimodal'}))
      .toEqual({prompt:'@Image1 @Image2 @Audio2 @Video1 @Image2_suffix',error:''});
  });
  it('preserves bindings through saved project reload and discards invalid binding keys',()=>{
    const doc=newDocument();
    doc.drafts={target:{kind:'image',prompt:'@图片1',model:'test',ratio:'1:1',resolution:'1K',seconds:5,
      referenceBindings:{'图片1':first.id,'invalid':second.id}}};
    expect(parseDocument(JSON.parse(JSON.stringify(doc))).drafts?.target.referenceBindings).toEqual({'图片1':first.id});
  });
  it('handles shorthand, adjacent and historical canvas labels while leaving emails, URLs and provider placeholders alone', () => {
    const bindings = bindReferences({}, [first, second]);
    const text = '@参考图片1 @1 ＠图1 @图片 ＠IMAGE1 @Image1@Image2 user@image1.com https://example.org/@Image1 [ref_0] 图片1';
    expect(resolveReferenceMentions(text, bindings, [second, first], options)).toEqual({
      prompt:'@Image2 @Image2 @Image2 @Image2 @Image2 @Image2@Image1 user@image1.com https://example.org/@Image1 [ref_0] 图片1',
      error:'',
    });
  });
  it.each(['@1', '@参考图片1', '@图片', '＠图1', '@IMAGE1'])('does not silently reuse disconnected %s for the next remaining asset', token => {
    const bindings = bindReferences({}, [first,second]);
    expect(resolveReferenceMentions(token, bindings, [second], options).error).toContain('已断开');
  });
  it('keeps all frame aliases tied to their selected roles when incoming edges move', () => {
    const frames = {kind:'video' as const,videoMode:'frames' as const,firstFrameId:first.id,lastFrameId:second.id};
    const result = resolveReferenceMentions('从@参考图片1 到 @Image2，再从 @1 到@参考图片2', bindReferences({}, [first,second]), [second,first], frames);
    expect(result).toEqual({prompt:'从首帧参考图片 到 尾帧参考图片，再从 首帧参考图片 到尾帧参考图片', error:''});
  });
});
