import { describe,expect,it } from 'vitest';
import { integrityInstructions,integrityIssues,integrityLedger } from '../server/reconstruction-demo/director-integrity.mjs';

const brief='把原产品替换成 North，去掉所有诊断指标。';
const doc={
  director:{brief},
  characters:[{id:'br',name:'North',kind:'product'}],
  shots:[
    {id:'01',scene:'街边',action:'举起纪念品',manualPrompt:'仅对第一个镜头生效'},
    {id:'02',scene:'车站',action:'用笔写下地址',evidence:'原片画格复核 · 5 帧',
      composition:'Milo 居中略偏左，右下是朋友的虚焦肩背。',lighting:'画右额头与鼻梁偏亮，画左较暗。'},
    {id:'03',scene:'店内',action:'拿起摆件'},
    {id:'04',scene:'诊室',action:'血压计显示读数'}
  ],
  parts:[{first:1,last:1,text:'旧版本剧本'}, {first:2,last:4,writing:{visual:'旧版构图'}}],
};
function part(body:string,id='02',end=1.5){
  return {timeline:[{start:0,end,id,sourceId:id.replace(/[a-z]$/,'')}],text:'【连续分镜】\n0–'+end+'｜S'+id+'\n'+body+'\n【声音与防穿帮】\n固定机位，镜头前推约两厘米。'};
}
function issues(body:string,id='02',end=1.5){
  return integrityIssues(doc,part(body,id,end));
}
describe('导演稿全片检查',()=>{
  it('第三版在首次书写与后续再现共享同一份纸面内容，不把屏幕链接移到纸上',()=>{
    const story={...doc,director:{brief:'把旧商品替换成新品牌，购物网址 https://shop.example/'},
      shots:[{id:'12',action:'手指压着纸巾，笔尖写完店名再抬笔。'},
        {id:'13',action:'上车离开。'},
        {id:'14',action:'电脑旁放着之前写有店名的餐巾纸。'},
        {id:'15',action:'拿出另一张餐巾纸，写有电话。'}],
      parts:[{first:1,last:2,text:'禁止读取上一版剧本'},{first:3,last:4}]};
    const ledger=integrityLedger(story);
    expect(ledger.inscriptions).toEqual([{carrier:'纸巾',write:'12',shows:['14'],content:'仅目标品牌'}]);
    for(const id of ['12','14']){
      const prompt=integrityInstructions(story,part('',id),[id],3);
      expect(prompt).toContain('S12 → S14');
      expect(prompt).toContain('网址只用于屏幕');
      expect(prompt).not.toContain('禁止读取上一版剧本');
      expect(integrityInstructions(story,part('',id),[id],2)).not.toContain('S12 → S14');
    }
    const inspect=(body:string)=>integrityIssues(story,part(body,'14'),3);
    expect(inspect('白色餐巾纸上有蓝色手写网址。')).toMatchObject([{id:'14',category:'道具'}]);
    expect(inspect('拿出同一张餐巾纸，字迹与第一次相同，网页上有网址。')).toEqual([]);
    expect(inspect('餐巾纸写有品牌，电脑屏幕显示网址。')).toEqual([]);
    expect(inspect('换一张纸巾，写有手写网址。')).toEqual([]);
    expect(inspect('翻面后餐巾纸背面可见预印网址。')).toEqual([]);
    const manual={...story,director:{brief:story.director.brief+'纸巾上写下网址，抬笔露出地址。'}};
    expect(integrityLedger(manual).inscriptions[0].content).toBe('网址');
    expect(integrityIssues(manual,part('带回的餐巾纸上有手写网址。','14'),3)).toEqual([]);
  });
  it('第三版同侧明暗冲突支持主动句与被动句，并区分转身、不同人物、局部阴影与整体受光',()=>{
    const inspect=(body:string)=>integrityIssues(doc,part(body,'01'),3);
    const prompt=integrityInstructions(doc,part('','01'),['01'],3);
    expect(prompt).toContain('迎光面和背光面');
    expect(inspect('画面左侧的窗光斜射进来，右侧脸颊被照亮，右面部则藏在暗部。'))
      .toMatchObject([{id:'01',category:'运镜'}]);
    expect(inspect('右面部在阴影中。窗光照亮右脸。')).toHaveLength(1);
    expect(inspect('右面部在阴影中。转身后，窗光照亮右脸。')).toEqual([]);
    expect(inspect('窗光照亮右侧脸颊，右脸下部仍在阴影里。')).toEqual([]);
    expect(inspect('窗光照亮右侧脸颊，左脸处于暗部。')).toEqual([]);
    expect(inspect('两人同框，窗光照亮他右脸，另一人的右脸处于暗部。')).toEqual([]);
    expect(inspect('窗光从画面左边斜射，人物右侧面部受光。')).toEqual([]);
    expect(inspect('镜头左侧有亮光，近窗面略亮，背光面有柔和层次。')).toEqual([]);
  });
  it('同侧脸同时受光与入暗需复核，转头后的明暗变化允许',()=>{
    expect(integrityIssues(doc,part('窗光照亮他右侧脸颊，右侧面部处于暗部。'),1)).toEqual([]);
    expect(issues('窗光照亮他右侧脸颊与木桌，右侧面部处于自然柔和暗部。')).toMatchObject([{category:'运镜'}]);
    expect(issues('窗光照亮他右侧脸颊，随后转头，右侧面部处于暗部。')).toEqual([]);
    expect(issues('窗光照亮她右侧脸颊，左侧面部处于暗部。')).toEqual([]);
  });
  it('追踪同一件书写道具，不把屏幕网址、补写或预先写好的网址误报为新增字迹',()=>{
    const inspect=(end:string,begin='名片上补完店名，抬笔。')=>integrityIssues(doc,{
      timeline:[{id:'01',start:0,end:2},{id:'02',start:2,end:4}],
      text:'0–2｜S01\n'+begin+'\n2–4｜S02\n'+end});
    const end='拿出店里带回的名片，纸面可见手写网址。';
    expect(inspect(end)).toMatchObject([{id:'02',category:'道具'}]);
    expect(inspect(end,'名片上已有网址，只补完店名，抬笔。')).toEqual([]);
    expect(inspect('带回的名片写有店名。店员在电脑上输入网址。')).toEqual([]);
    expect(inspect('带回的名片上补写了手写网址。')).toEqual([]);
    expect(inspect('拿出另一张名片，纸面可见手写网址。')).toEqual([]);
  });

  it('按当前批次提供已复核事实和跨段线索，不混入旧版正文、其他镜头的手工改编',()=>{
    const p=part('旧稿','02b');
    const prompt=integrityInstructions(doc,p);
    expect(prompt).toContain('街边');
    expect(prompt).toContain('S01、S03');
    expect(prompt).toContain('02b');
    expect(prompt).toContain('画右额头与鼻梁偏亮');
    expect(prompt).toContain('只补末笔');
    expect(prompt).not.toMatch(/旧稿|旧版本剧本|旧版构图|仅对第一个镜头生效/);
    expect(integrityInstructions(doc,p,['03'])).not.toContain('画右额头');
    expect(integrityInstructions(doc,{...p,locked:true})).toBe('');
  });
  it('识别分镜站位、过肩前景和受光面的独立矛盾，不把自身左右手等同于画面左右',()=>{
    expect(issues('切入时 Milo 位于画面居中略偏右，司机在画左。','02b'))
      .toMatchObject([{id:'02b',category:'运镜'}]);
    expect(issues('画面左下角是朋友的肩背。')).toHaveLength(1);
    expect(issues('画左额头与鼻梁偏亮。')).toHaveLength(1);
    expect(issues('Milo 居中偏左，画面右下是朋友肩背，右手移动到左边。画右鼻梁较亮。')).toEqual([]);
    expect(issues('小林居中偏右，随后转身向左。')).toEqual([]);
  });
  it('只在已核实的事实与明确改编不冲突时标注构图问题，保留锁定段落',()=>{
    const p=part('Milo居中偏右。');
    expect(integrityIssues({...doc,shots:[{...doc.shots[1],evidence:'画面待复核'}]},p)).toEqual([]);
    expect(integrityIssues({...doc,director:{brief:'镜像画面'}},p)).toEqual([]);
    expect(integrityIssues({...doc,director:{brief:'禁止镜像画面'}},p)).toHaveLength(1);
    expect(integrityIssues({...doc,shots:[{...doc.shots[1],manualPrompt:'调换站位'}]},p)).toEqual([]);
    expect(integrityIssues(doc,{...p,locked:true})).toEqual([]);
    expect(integrityIssues(doc,{...p,directorGuide:{text:p.text}})).toEqual([]);
  });
  it('按镜内节拍而非全镜秒数检查动作，并允许已写好、跳切与人物动作',()=>{
    expect(issues('0–0.5秒　手腕向右，写下 north.cn 完整网址。\n0.5–4秒　举起纸巾。','02',4))
      .toMatchObject([{category:'动作'}]);
    expect(issues('0–0.6秒　空手拿起纸盒、抽出内袋并送入口中。')).toHaveLength(1);
    expect(issues('0–0.6秒　纸上已写好网址，只补最后一笔。\n0.6–1.5秒　露出完整网址。')).toEqual([]);
    expect(issues('纸巾清晰可见手写网址 north.cn，键盘上手指回落。')).toEqual([]);
    expect(issues('0–5秒　纸面写下完整网址。','02',5)).toEqual([]);
    expect(issues('固定机位不动仅做极轻微前推约十五厘米。')).toHaveLength(1);
    expect(issues('固定机位缓推。')).toHaveLength(1);
    expect(issues('0–0.8秒　起身走到桌前坐下。')).toHaveLength(1);
    expect(issues('0–0.8秒　跳切省略起身走到桌前坐下的过程。')).toEqual([]);
    expect(issues('机位固定，镜头缓慢推进约三厘米。')).toHaveLength(1);
    expect(issues('固定机位，演员缓慢前推箱子，镜头不推进。')).toEqual([]);
    expect(issues('先固定，再开始推进约三厘米。')).toEqual([]);
  });
  it('区分交易道具、广告商品和明确指定的新道具，避免把禁令或对白当作画面事实',()=>{
    const mistaken=part('主角手持 North 礼盒。','01');
    expect(integrityIssues(doc,mistaken)).toMatchObject([{id:'01',category:'道具'}]);
    expect(issues('柜台摆满 North 产品。','03')).toHaveLength(1);
    expect(issues('陈列 North 礼盒。','02')).toEqual([]);
    expect(issues('主角手持木质摆件。禁止展示 North 礼盒。\n店员 “柜台摆满 North 产品。”','03')).toEqual([]);
    expect(integrityIssues({...doc,director:{brief:brief+'本片纪念品改成礼盒。'}},mistaken)).toEqual([]);
    expect(issues('前景为血压计和闪动数值。','04')).toMatchObject([{category:'改编'}]);
    expect(issues('以记录单替代原片血压计。','04')).toEqual([]);
    expect(issues('镜头中不出现血压计。','04')).toEqual([]);
  });
});
