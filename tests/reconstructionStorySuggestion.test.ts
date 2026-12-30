import {expect,it} from 'vitest';
import {readSuggestion,suggestionPrompt} from '../server/reconstruction-demo/story-suggestion.mjs';

function fixture(count=2) {
  const parts=Array.from({length:count},(_,index)=>({first:index+1,last:index+1,sourceSummary:'场次概要'}));
  const scenes=parts.map((_,index)=>({
    index,shotIds:[String(index+1)],title:'相遇'+(index+1),location:'餐馆',narrative:'打开信封',
    dialogues:[{speaker:'阿冬',timecode:'00:02',original:'Original line '+(index+1)}],
  }));
  const source={
    scenes,settings:{language:'en'},
    shots:parts.map(()=>({products:['旧稿标签'],props:['信纸'],videoPrompt:'旧导演稿'})),
    storyAnalysis:{
      synopsis:'老友重逢',cast:[{name:'阿冬',role:'寄信人',arc:'由迟疑到坚定'}],
      threads:[{setup:'1',payoff:'2',detail:'信封的来历'}],
      scenes:parts.map((_,index)=>({index:index+1,link:'回应上一场',event:'送信'})),
    },
  };
  const reference={people:['阿冬'],objects:['信纸','旧稿标签'],unverifiedProducts:['旧稿标签'],localOnly:false};
  const draft={
    scenes:structuredClone(scenes),
    settings:{language:'id',brief:'说话委婉一点',banned:'旧商品',showChinese:false},
    shots:structuredClone(source.shots),
  };
  return {original:{source,parts,reference},draft};
}
const input=(prompt:string)=>JSON.parse(prompt.split('\n').at(-1)!);

it('建议仅使用选定场次的原片与当前稿，保留全片人物和伏笔，不泄露旧导演稿或未核验商品',()=>{
  const {original,draft}=fixture();
  draft.scenes[1].narrative='把信放回口袋';
  draft.shots[1].props=['旧车票'];
  Object.assign(draft.scenes[1].dialogues[0],{translations:{id:'Sampai jumpa.'}});
  const before=structuredClone({original,draft});
  const prompt=suggestionPrompt(original,draft,'category',1);
  expect(prompt).not.toMatch(/Original line 1|旧导演稿|旧稿标签/);
  expect(prompt).toContain('跨品类');
  expect(input(prompt)).toMatchObject({
    scope:'仅第 2 场',mode:'category',target:'印尼语',brief:'说话委婉一点',banned:'旧商品',showChinese:false,
    story:{
      synopsis:'老友重逢',cast:[['阿冬','寄信人','由迟疑到坚定']],threads:[['1','2','信封的来历']],
      scenes:[{number:2,link:'回应上一场',
        original:{objects:'信纸',narrative:'打开信封',dialogue:'00:02 阿冬 Original line 2'},
        changes:{objects:'旧车票',narrative:'把信放回口袋',dialogue:'00:02 阿冬 Sampai jumpa.'}}],
    },
  });
  expect({original,draft}).toEqual(before);
});

it('全片摘要控制体积，保留首尾场次以及长段落中间的修改',()=>{
  const {original,draft}=fixture(13);
  for(let i=0;i<13;i++){
    const start='甲'.repeat(2000),end='乙'.repeat(2000);
    original.source.scenes[i].narrative=start+'原始动作'+end;
    draft.scenes[i].narrative=start+'新增动作'+end;
  }
  const payload=input(suggestionPrompt(original,draft,'rewrite'));
  expect(payload.scope).toBe('全片');
  expect(payload.story.scenes).toHaveLength(13);
  expect(payload.story.scenes[0].original.narrative).toContain('原始动作');
  expect(payload.story.scenes[12].changes.narrative).toContain('新增动作');
  expect(JSON.stringify(payload.story).length).toBeLessThanOrEqual(18000);
});

it('仅有切点时不虚构剧情，原语言、历史双语字段和用户补写可用',()=>{
  const {original,draft}=fixture();
  original.reference.localOnly=true;
  original.source.scenes[0].narrative='按构图与动作复现，具体动作待核。';
  draft.scenes[0].narrative='手写的故事';
  Object.assign(draft.scenes[0].dialogues[0],{zh:'老朋友，好久不见！'});
  for(const mode of ['replace','category','rewrite','comic','free']) {
    draft.settings.language='original';
    const prompt=suggestionPrompt(original,draft,mode,0);
    expect(prompt).toContain('没有画面事实');
    expect(prompt).toContain('手写的故事');
    expect(prompt).not.toMatch(/具体动作待核|构图与动作复现|信封的来历/);
  }
  expect(()=>suggestionPrompt(original,draft,'translate')).toThrow('目标语言');
  draft.settings.language='zh';
  expect(suggestionPrompt(original,draft,'translate',0)).toContain('老朋友，好久不见！');
  expect(()=>suggestionPrompt(original,draft,'__proto__')).toThrow('改编方向');
  for(const index of [-1,2,'0',null])expect(()=>suggestionPrompt(original,draft,'free',index)).toThrow('有效场次');
});

const response={summary:'围绕送信人的犹豫改写',keep:['寄信人身份'],changes:['延迟揭晓收件人'],brief:'结尾再揭晓收件人。'};
it('仅取可审阅的建议字段，去掉重复项与空白，允许没有待确认事项',()=>{
  expect(readSuggestion({...response,keep:['  寄信人身份 ','寄信人身份'],shots:[],internal:'extra'}))
    .toEqual({...response,checks:[]});
  expect(readSuggestion({...response,checks:['要保留原结尾吗？']})).toEqual({...response,checks:['要保留原结尾吗？']});
});

it('异常模型回执标记为结果错误，拒绝空内容、错误结构和超长补充指令，不回显原文',()=>{
  for(const value of [null,'hidden',{}, {...response,keep:[]},{...response,summary:' '},{...response,changes:['']},
    {...response,brief:'hidden'.repeat(201)},{...response,checks:[{text:'hidden'}]},{...response,changes:'hidden'}]) {
    expect(()=>readSuggestion(value)).toThrow(expect.objectContaining({
      status:422,taskStatus:'result_error',message:expect.not.stringContaining('hidden'),
    }));
  }
});
