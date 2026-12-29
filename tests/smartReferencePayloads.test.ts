import { describe, expect, it } from 'vitest';
import { matchAssets, prepareSelection } from '../client/src/utils/smartReferences';
import { bindDraftReferences, submissionPrompt } from '../client/src/pages/analysis/generationDraftReferences';
import { prepareMediaSubmission, type MediaReferenceKind } from '../shared/mediaReferences';
import { buildZonghengVideoPayload } from '../server/services/zonghengAdapter';
import { buildNewTokenVideoPayload } from '../server/services/newTokenAdapter';
import { buildHayaVideoPayload } from '../server/services/hayaVideoAdapter';
import { buildSnumomWanPayload } from '../server/services/snumomWanAdapter';
import { buildSudaShuiVideoPayload } from '../server/services/sudaShuiAdapter';
import { buildFunAiVideoPayload } from '../server/services/funAiAdapter';
import { funAiModelLimits } from '../shared/funAi';

const file = (kind: MediaReferenceKind, i: number) =>
  'https://media.example/' + i + { image: '.png', video: '.mp4', audio: '.mp3' }[kind];
const library = (['image','video','audio'] as const).flatMap(kind => [1,2].map(i => ({
  kind, id: kind + i, title: (kind === 'video' ? ['跑步','转身'] : ['张三','小红'])[i-1], src: file(kind,i),
})));

function editorInput(text: string) {
  const plan = matchAssets(text, [], library, {image:9,video:3,audio:3});
  const selected = prepareSelection(plan,plan.groups.map(group=>group.candidates[0]));
  const select = (kind: MediaReferenceKind) => selected.additions.filter(asset=>asset.kind===kind).map(asset=>asset.src);
  const draft = bindDraftReferences(selected,{prompt:text});
  expect(draft.prompt).toBe(text);
  return prepareMediaSubmission(submissionPrompt(draft),{images:select('image'),videos:select('video'),audios:select('audio')},0,true);
}

describe('smart reference order in channel-specific fields', () => {
  // Portraits and movements appear in reverse library order. Voices appear
  // in the opposite order from portraits even though the names are identical.
  const input = editorInput('@小红和@张三一起@转身，随后@跑步，@张三说：“你好”。@小红说：“好”。');
  const expected = {
    prompt:'@Image1和@Image2一起@Video1，随后@Video2，@Audio1说：“你好”。@Audio2说：“好”。',
    images:[file('image',2),file('image',1)], videos:[file('video',2),file('video',1)], audios:[file('audio',1),file('audio',2)],
  };

  it('passes independent arrays to V6K and Haya', () => {
    expect(buildZonghengVideoPayload({...input,model:'TTseadanco2.5-480',ratio:'16:9',seconds:30,resolution:'480p'}))
      .toMatchObject(expected);
    expect(buildHayaVideoPayload({...input,model:'XG-seedance-2.5-720',ratio:'9:16',seconds:15,resolution:'720p'}))
      .toMatchObject(expected);
  });

  it('maps NewToken refs and SudaShui metadata without altering positions', () => {
    expect(buildNewTokenVideoPayload({...input,model:'nd-seedance-2.0-720p',duration:4,aspectRatio:'16:9'}))
      .toMatchObject({prompt:expected.prompt,image_refs:expected.images,video_refs:expected.videos,audio_refs:expected.audios});
    const soda=buildSudaShuiVideoPayload({model:'sdas-bl-sd2.0-933-pro-720p',duration:6,aspectRatio:'16:9',
      prompt:input.prompt,imageUrls:input.images,videoUrls:input.videos,audioUrls:input.audios});
    expect(soda.prompt).toBe(expected.prompt.toLowerCase());
    expect(JSON.parse((soda.metadata as {payload:string}).payload))
      .toMatchObject({imageUrls:expected.images,videoUrls:expected.videos,audioUrls:expected.audios});
  });

  it.each(['wan3.0-video','happywan-1'])('wraps URLs in snumom %s fields in order',model=>{
    const list=(values:string[])=>values.map(url=>({url}));
    expect(buildSnumomWanPayload({ model,configured:model==='wan3.0-video',prompt:input.prompt,seconds:10,resolution:'720p',
      aspectRatio:'16:9',images:list(input.images),videos:list(input.videos),audios:list(input.audios) }))
      .toMatchObject({prompt:expected.prompt,reference_images:list(expected.images),
        reference_videos:list(expected.videos),reference_audios:list(expected.audios)});
  });

  it('keeps FunAI H3 voice and portrait arrays independent',()=>{
    const model='minimax-h3', l=funAiModelLimits(model);
    const media=editorInput('@小红和@张三，@张三说：“好”。@小红说：“好”。');
    const payload=buildFunAiVideoPayload(model,{...media,firstFrame:'',lastFrame:'',body:{},publicBaseUrl:'https://app.example',
      input:{images:2,videos:0,audios:2,outputs:1,seconds:l.duration.min,resolution:l.resolutions[0],ratio:l.ratios[0],
        firstFrame:false,lastFrame:false}});
    expect(payload).toMatchObject({prompt:'@Image1和@Image2，@Audio1说：“好”。@Audio2说：“好”。',
      reference_images:expected.images,audio_reference:expected.audios});
  });
});
