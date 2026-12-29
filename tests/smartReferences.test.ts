import { describe, expect, it } from 'vitest';
import { matchAssets, prepareSelection, selectionError, type SmartAsset } from '../client/src/utils/smartReferences';

const media = (title: string, kind: SmartAsset['kind']='image', id=title): SmartAsset => ({id,kind,title,src:'/media/'+id});
const limits={image:8,video:2,audio:2,total:10};
const actor=media('张三.jpg'), girl=media('小红.PNG'), scene=media('古代客栈.png'), voice=media('张三.wav','audio'), action=media('打斗动作.mov','video');
const library=[scene,girl,voice,action,actor,media('小红.mp3','audio')];
function select(prompt:string,assets=library,current:SmartAsset[]=[]){
  const plan=matchAssets(prompt,current,assets,limits);
  return prepareSelection(plan,plan.groups.map(g=>g.candidates[0]));
}

describe('smart reference matching',()=>{
  it('leaves numbered headings unbound even with matching filenames in the library',()=>{
    const files = [media('图片2.png'), media('视频2.mp4','video'), media('音频2.wav','audio')];
    const title = '【视频2】\n图片2：室外，音频2：对白。';
    expect(select(title,files)).toMatchObject({prompt:title,additions:[]});
    expect(select('视频 2：视频2', [media('视频','video')]).matched).toEqual([]);
    expect(select(title + ' @图片2 @视频2 @音频2',files)).toMatchObject({
      prompt:title + ' @Image1 @Video1 @Audio1', additions:files,
    });
    expect(select('视频2.mp4',files).additions).toEqual([files[1]]);
  });
  it('links a voice at its own cue, indexes by first mention per kind, and does not repeat uploads',()=>{
    const result=select('张三和小红在古代客栈相遇，张三使用自己的声音说话，小红参考打斗动作。');
    expect(result.prompt).toBe('张三 @Image1 和小红 @Image2 在古代客栈 @Image3 相遇，张三 @Audio1 使用自己的声音说话，小红参考打斗动作 @Video1。');
    expect(result.additions).toEqual([actor,girl,scene,voice,action]);
    expect(select(result.prompt,library,result.additions).matched).toEqual([]);
  });
  it('leaves hand-written bindings intact, uses the original ordering and avoids re-adding a selected file',()=>{
    const result=select('张三和小红走进古代客栈，保留 @图片2、＠Image1、@Video1。',library,[girl,actor,action]);
    expect(result.prompt).toBe('张三和小红走进古代客栈 @Image3，保留 @图片2、＠Image1、@Video1。');
    expect(result.additions).toEqual([scene]);
    const already=select('张三和小红。',library,[girl,actor]);
    expect(already.prompt).toBe('张三 @Image2 和小红 @Image1。');
    expect(already.additions).toHaveLength(0);
  });
  it('does not hijack a handwritten number without an attached asset',()=>{
    const result=select('小红与 @Image1。');
    expect(()=>result.prompt).toThrow(/手写编号/);
    expect(result.render(()=>'Image8')).toBe('小红 @Image8 与 @Image1。');
  });
  it('keeps a manual portrait and adds a separate voice for the same speaker',()=>{
    const result=select('张三 @Image1 说：“你好。”',library,[actor]);
    expect(result.additions).toEqual([voice]);
    expect(result.prompt).toBe('张三 @Audio1 @Image1 说：“你好。”');
  });
  it('takes the longest literal name, respects filename boundaries and avoids email, URL and token matches',()=>{
    const cast=[media('张'),actor,media('张三丰.webp'),media('a[b].png'),media('Fox.png'),media('Image1.jpg')];
    const result=select('张三丰与张三.JPG、a[b]、Foxes、fox。Fox@example.com https://example.test/张 @Image10',cast);
    expect(result.prompt).toBe('张三丰 @Image1 与张三.JPG @Image2、a[b] @Image3、Foxes、fox @Image4。Fox@example.com https://example.test/张 @Image10');
  });
  it('deduplicates copies by media source, keeps actual alternatives, and only links the chosen one',()=>{
    const other=media('张三.gif');
    const plan=matchAssets('张三张三。',[],[actor,{...actor,id:'copy'},other],limits);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].candidates).toEqual([actor,other]);
    expect(prepareSelection(plan,[null]).prompt).toBe(plan.prompt);
    expect(prepareSelection(plan,[other]).additions).toEqual([other]);
    expect(prepareSelection(plan,[other]).prompt).toBe('张三 @Image1 张三。');
  });
  it('blocks overflow without truncating assets, and never changes media kinds to bypass a limit',()=>{
    const plan=matchAssets('小红与张三参考打斗动作。',[],library,{image:1});
    expect(plan.unsupported.has('video')).toBe(true);
    const result=prepareSelection(plan,[girl,actor]);
    expect(selectionError([],result.additions,{image:1})).toContain('图片');
    expect(selectionError([voice],result.additions,{image:3,audio:1,total:2})).toContain('合计');
    expect(selectionError([voice],[girl],{image:3,audio:1,total:2})).toBe('');
  });
  it('processes ten thousand characters without rescanning all candidates on every occurrence',()=>{
    const assets=Array.from({length:1000},(_,i)=>media('群演'+i+'.jpg'));
    let reads=0;
    for (const asset of assets) {
      const title=asset.title;
      Object.defineProperty(asset,'title',{get:()=>{reads++;return title;}});
    }
    const result=select('群演999在客栈。'.repeat(1200)+'群演88',assets);
    expect(result.matched).toEqual([assets.at(-1),assets[88]]);
    expect(result.prompt.match(/@Image/g)).toHaveLength(2);
    expect(reads).toBeLessThanOrEqual(assets.length*2);
  });
});

describe('stable slot identity and complete filenames', () => {
  it('honors explicit media names before context and refuses a different file extension', () => {
    const wav=media('张三.webm','audio'), mp4=media('张三.mp4','video');
    const list=[actor,voice,wav,mp4];
    const found=select('张三.wav、张三.mp4、张三.jpg、张三.webm。',list);
    expect(found.additions).toEqual([voice,mp4,actor,wav]);
    expect(found.prompt).toBe('张三.wav @Audio1、张三.mp4 @Video1、张三.jpg @Image1、张三.webm @Audio2。');
    expect(select('张三.png、张三.ogg。',list).matched).toEqual([]);
    expect(select('张三.mp3',[actor]).matched).toEqual([]);
  });
  it('reserves case variants and existing adjacent mentions', () => {
    expect(()=>select('图A@IMAGE1，张三。').prompt).toThrow('手写编号');
    expect(select('图A@IMAGE1，张三。',library,[actor]).prompt).toBe('图A@IMAGE1，张三。');
  });
  it('checks element positions, not stable canvas label numbers', () => {
    const entries=[4,2,3,1].map(n=>({...media('asset'+n),label:'Image'+n}));
    expect(selectionError(entries,[],{image:6},'kling-o3',[entries[0]])).toBe('');
    expect(selectionError(entries,[],{image:6},'funai-kling-o3',[entries[3]])).toContain('前三张');
  });
  it('auto-binds unbound @图片N mentions when an exact asset filename like 图片4.JPG exists and rewrites every occurrence', () => {
    const pic3 = media('图片3.JPG');
    const pic4 = media('图片4.JPG');
    const result = select('全景中 @图片4 明亮温暖的厨房，特写再次展示 @图片4 与 @图片3。', [pic3, pic4]);
    expect(result.additions).toEqual([pic4, pic3]);
    expect(result.prompt).toBe('全景中 @Image1 明亮温暖的厨房，特写再次展示 @Image1 与 @Image2。');
    // Once bound as current assets, @图片1/@Image1 is not re-matched.
    expect(select('保留 @Image1 与 @Image2。', [pic3, pic4], [pic4, pic3]).matched).toEqual([]);
  });
  it('ignores bare pure-numeric filenames like 05 in prose/timestamps unless given an explicit extension or @ prefix', () => {
    const numVidA = media('05.mp4', 'video', 'v-a');
    const numVidB = media('05.mp4', 'video', 'v-b');
    const pic3 = media('图片3.JPG');
    const prosePlan = matchAssets('00:05 清晨7点以35°斜角拍摄 @图片3，镜头05特写。', [], [pic3, numVidA, numVidB], limits);
    expect(prosePlan.groups).toHaveLength(1);
    expect(prosePlan.groups[0].title).toBe('图片3');
    // Explicit extension "05.mp4" still matches when user intentionally names the file.
    const explicitPlan = matchAssets('参考 05.mp4 的动作。', [], [numVidA], limits);
    expect(explicitPlan.groups).toHaveLength(1);
    expect(explicitPlan.groups[0].candidates).toEqual([numVidA]);
  });
});
