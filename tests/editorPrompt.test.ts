import { describe, expect, it } from 'vitest';
import { readEditorPrompt, submissionPrompt, takeEditorPrompt, verifiedEditorPrompt } from '../shared/editorPrompt';
import { prepareMediaSubmission, renderMediaReferences } from '../shared/mediaReferences';
import { bindDraftReferences, editDraftPrompt, remapDraftReferences, removeDraftReference } from '../client/src/pages/analysis/generationDraftReferences';
import { matchAssets, prepareSelection } from '../client/src/utils/smartReferences';

describe('editor text and per-occurrence reference bindings', () => {
  it('keeps an exact mixed-language draft, even when typed names and slot numbers differ', () => {
    const prompt = '  参考视频2\n@图片2Charles，＠视频3.mp4 @音频4.mp3，@图片2。  ';
    const library = [
      {id:'i',kind:'image' as const,title:'图片2.png',src:'a.png'},
      {id:'v',kind:'video' as const,title:'视频3.mp4',src:'b.mp4'},
      {id:'a',kind:'audio' as const,title:'音频4.mp3',src:'c.mp3'},
    ];
    const plan = matchAssets(prompt,[],library,{image:3,video:3,audio:3});
    const draft = bindDraftReferences(prepareSelection(plan,plan.groups.map(g=>g.candidates[0])),{prompt});
    expect(draft.prompt).toBe(prompt);
    const wire = '  参考视频2\n@Image1 Charles，@Video1 @Audio1，@Image1。  ';
    expect(submissionPrompt(draft)).toBe(wire);
    expect(verifiedEditorPrompt(JSON.parse(JSON.stringify(draft)),wire.trim())).toEqual(draft);
    const edited = editDraftPrompt(draft,'🌇'+prompt,2);
    expect(submissionPrompt(edited)).toBe('🌇'+wire);
    expect(draft.prompt).toBe(prompt);
  });

  it('retains a named portrait after removing its voice, without changing the same-numbered video', () => {
    const draft = {prompt:'@小红 ＠音频2 @视频1 @图片2', namedReferences:[{start:0,text:'@小红',labels:['图片1','音频1']}]};
    expect(submissionPrompt(draft)).toBe('@Image1 @Audio1 @Audio2 @Video1 @Image2');
    const edited = removeDraftReference(draft,'audio',1);
    expect(edited.prompt).toBe('@小红 ＠音频1 @视频1 @图片2');
    expect(submissionPrompt(edited)).toBe('@Image1 @Audio1 @Video1 @Image2');
    const swapped = remapDraftReferences(edited,'image',[2,1]);
    expect(swapped.prompt).toBe('@小红 ＠音频1 @视频1 @图片1');
    expect(submissionPrompt(swapped)).toBe('@Image2 @Audio1 @Video1 @Image1');
    expect(removeDraftReference(swapped,'image',2).prompt).toBe('＠音频1 @视频1 @图片1');
  });

  it('keeps unmatched complete filenames out of slot renumbering and rendering', () => {
    const literal = '@图片2.png @视频3.mp4 ＠音频4.wav https://test.example/@Image1 user@Video2.com';
    const draft = {prompt:literal+' @图片2'};
    const edited = removeDraftReference(draft,'image',1);
    expect(edited.prompt).toBe(literal+' @图片1');
    const submitted = prepareMediaSubmission(submissionPrompt(edited),{images:['i'],videos:[],audios:[]},0,true);
    expect(renderMediaReferences(submitted.prompt)).toBe(literal+' @Image1');
  });

  it('restores long filenames without applying canvas title limits to uploads', () => {
    const filename = '@'+'x'.repeat(140)+'.png';
    const draft = {prompt:filename+'\n原图',namedReferences:[{start:0,text:filename,labels:['图片1']}]};
    expect(verifiedEditorPrompt(draft,'@Image1\n原图')).toEqual(draft);
  });

  it('drops stale and invalid snapshots without changing submitted parameters', () => {
    const valid = {prompt:'@甲',namedReferences:[{start:0,text:'@甲',labels:['图片1']}]};
    expect(readEditorPrompt({...valid,unknown:'ignored'})).toEqual(valid);
    expect(readEditorPrompt({...valid,namedReferences:[...valid.namedReferences,...valid.namedReferences]})).toBeUndefined();
    expect(readEditorPrompt({...valid,prompt:'@乙'})).toBeUndefined();
    expect(readEditorPrompt({prompt:1})).toBeUndefined();
    const body = {prompt:'@Image2',editorPrompt:valid,model:'test'};
    expect(takeEditorPrompt(body)).toBeUndefined();
    expect(body).toEqual({prompt:'@Image2',model:'test'});
    expect(takeEditorPrompt(body)).toBeUndefined();
  });
});
