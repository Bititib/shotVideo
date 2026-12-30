import React from 'react';
import { ArrowRight, BookOpen, ChevronDown, FastForward, Languages, Package, Palette, PenLine, Repeat2, Sparkles } from 'lucide-react';

// Only an intact, generated prefix is replaced when switching goals.
// The rest of the brief always belongs to the author, including legacy drafts.
const goals = [
  {id:'free', icon:PenLine, name:'自由改编', line:'',
    placeholder:'输入想改的内容，例如：把第 1 场语气改口语化，或把结尾改成反转…',
    hint:'写下想保留的内容和希望改变的情节，也可先看建议再决定。'},
  {id:'translate', icon:Languages, name:'仅翻译为目标语言',
    line:'只把对白译成目标市场的自然口语，保留原剧情、人物关系、动作和每句时长。',
    placeholder:'选填补充：如“口吻自然像朋友聊天，品牌名保留英文”',
    hint:'选择上方投放语言，可补充称呼、语气和需要保留的专有名词。'},
  {id:'replace', icon:Package, name:'替换商品',
    line:'保留人物和剧情，替换商品及相关台词、道具和购买信息，只使用我提供的卖点。',
    placeholder:'填入新品与卖点：如“换成【XX五宝茶】，独立茶包、不涩口、熬夜提神”',
    hint:'补充新商品名和真实卖点。只换包装图可跳过改编，直接制作资产。'},
  {id:'category', icon:Repeat2, name:'跨品类改编',
    line:'保留开场冲突和故事节奏，按新品类重写需求、使用场景和购买动机，清理旧品类信息。',
    placeholder:'填入新品类与人群：如“改为护眼台灯带货，面向学生党，突出无频闪”',
    hint:'补充新品类、使用人群和真实卖点，可把旧品牌填入禁词。'},
  {id:'rewrite', icon:BookOpen, name:'保留人物改剧情',
    line:'保留主要人物及其关系，重新设计冲突、转折和结局，让前后伏笔相互呼应。',
    placeholder:'描述新转折：如“把原本争吵改成暗中帮忙的温暖反转”',
    hint:'可写下希望发生的反转，或让 AI 根据原片提出新情节。'},
  {id:'comic', icon:Palette, name:'真人转漫剧',
    line:'保留主线和人物动机，把真人表演改成适合漫剧的表情、动作与精简对白。',
    placeholder:'补充漫剧风格与情绪：如“热血国漫风，对白精简，夸张惊讶表情”',
    hint:'补充漫剧风格和情绪。人物造型与参考图可在资产制作中设定。'},
] as const;

export type GoalId = (typeof goals)[number]['id'];
export type Suggestion = {summary:string;keep:string[];changes:string[];checks:string[];brief:string};

export function goalFor(brief:string) {
  return goals.find(g=>g.line&&brief.startsWith(g.line)) || goals[0];
}

export function applyGoalPrefix(brief:string, targetId:GoalId) {
  const current=goalFor(brief);
  const target=goals.find(g=>g.id===targetId) || goals[0];
  if(current.line===target.line)return brief;
  const custom=current.line ? brief.slice(current.line.length).replace(/^\n/,'') : brief;
  return [target.line,custom].filter(Boolean).join('\n');
}

export function StoryQuickStart({onSkip,onPick}:{
  onSkip:()=>void;
  onPick:(mode:'translate'|'replace'|'manual')=>void;
}) {
  return <div className="st-guide-dialog" aria-label="快速开始选择">
    <p className="st-guide-intro">本步只负责改<strong>剧情与台词</strong>（人物/商品图在下一步做）。按你的目的选一项：</p>
    <div className="st-guide-cards">
      <button type="button" className="st-guide-card is-skip" onClick={onSkip}>
        <FastForward/>
        <div><b>不改剧本，直接用原片</b><span>1:1 复刻或只换包装图，直接跳过进下一步</span></div>
        <ArrowRight className="st-guide-arrow"/>
      </button>
      <button type="button" className="st-guide-card" onClick={()=>onPick('translate')}>
        <Languages/>
        <div><b>只翻译成外语</b><span>保留原剧情和动作，只把对白翻成目标语言</span></div>
        <ArrowRight className="st-guide-arrow"/>
      </button>
      <button type="button" className="st-guide-card" onClick={()=>onPick('replace')}>
        <Package/>
        <div><b>替换成我的商品</b><span>保留原片爆款节奏，填入新品和卖点由 AI 改词</span></div>
        <ArrowRight className="st-guide-arrow"/>
      </button>
      <button type="button" className="st-guide-card" onClick={()=>onPick('manual')}>
        <PenLine/>
        <div><b>自己微调 / 按场改</b><span>在右侧剧本点哪改哪，或对某一场点「AI 只改本场」</span></div>
        <ArrowRight className="st-guide-arrow"/>
      </button>
    </div>
    <div className="st-guide-tips">
      <span>1. 悬停每个方向标签可看用法</span>
      <span>2. 避坑禁词与模型收在「设置」菜单</span>
      <span>3. 改错点右上角「撤销 / 回退」可还原原片或旧版</span>
    </div>
  </div>;
}

export function StoryGoals({brief,change,collapsed,toggle}:{
  brief:string;change:(v:string)=>void;collapsed:boolean;toggle:()=>void;
}) {
  const current=goalFor(brief);
  return <div className="st-goals">
    <h2><Sparkles/>智能改编</h2>
    {collapsed ? <small className="st-goal-pill">{current.name}</small> :
      <div className="st-goal-list" role="group" aria-label="改编方向">
        {goals.map(g=><div className="st-goal-item" key={g.id}>
          <button type="button" aria-pressed={current.id===g.id}
            onClick={()=>change(applyGoalPrefix(brief,g.id))}>
            <g.icon/>{g.name}
          </button>
          <div className="st-hover-tip" role="tooltip">
            <strong>{g.name}</strong>
            <p>{g.hint}</p>
          </div>
        </div>)}
      </div>}
    <button type="button" className="st-fold" aria-expanded={!collapsed} aria-controls="story-assistant-input" onClick={toggle}>
      {collapsed?'展开':'收起'}<ChevronDown/>
    </button>
  </div>;
}

export function AdviceReview({advice,scope,language,model,brief,edit,answers,setAnswers,fill,apply,busy}:{
  advice:Suggestion;scope:string;language:string;model:string;brief:string;
  answers:string[];setAnswers:(answers:string[])=>void;
  edit:(v:string)=>void;fill:(text:string)=>void;apply:(text:string)=>void;busy:boolean;
}) {
  const details=answers.flatMap((answer,i)=>answer.trim()?[advice.checks[i]+' '+answer.trim()]:[]);
  const combined=[brief,...details].join('\n');
  const invalid=!brief.trim()||combined.length>18000;
  const sections=[['建议保留',advice.keep],['建议调整',advice.changes]] as const;
  return <>
    <div className="st-advice-scroll">
      <small>{scope} · {language} · {model}</small>
      <p className="st-advice-summary">{advice.summary}</p>
      {sections.map(([title,items])=><section key={title}>
        <h3>{title}</h3>
        <ul>{items.map((item,i)=><li key={i}>{item}</li>)}</ul>
      </section>)}
      {!!advice.checks.length&&<section className="st-checks">
        <h3>待你确认 <small>选填，已答内容会附在指令后</small></h3>
        {advice.checks.map((item,i)=><label key={i}><span>{item}</span>
          <input value={answers[i]} placeholder="补充信息" disabled={busy}
            onChange={e=>setAnswers(answers.map((a,n)=>i===n?e.target.value:a))}/>
        </label>)}
      </section>}
      <label>改稿指令 <small>已合并你的原要求，可直接修改</small>
        <textarea rows={5} aria-label="采纳前编辑指令" value={brief} aria-invalid={invalid} disabled={busy}
          onChange={e=>edit(e.target.value)}/>
      </label>
      {invalid&&<p role="alert" className="st-risk">{brief.trim()?'合并后超过 18000 字，请精简后采纳。':'请填写改稿指令。'}</p>}
    </div>
    <footer>
      <small>剧本尚未改动。正式改稿单独计费。</small>
      <button disabled={busy||invalid} onClick={()=>fill(combined)}>仅填入指令</button>
      <button className="st-primary" disabled={busy||invalid} onClick={()=>apply(combined)}><Sparkles/>{busy?'正在改稿…':'采纳并改稿'}</button>
    </footer>
  </>;
}
