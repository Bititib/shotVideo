export type VideoPromptOptimizeMode = 'seedance25' | 'tvc_ad' | 'fight_action' | 'realistic_live';

export interface ExpertChatSkill {
  id: string;
  name: string;
  badge: string;
  description: string;
  placeholder: string;
  systemPrompt: string;
}

export const VIDEO_PROMPT_MODES: Array<{ id: VideoPromptOptimizeMode; label: string; hint: string }> = [
  { id: 'seedance25', label: 'Seedance 2.5 多镜', hint: '标准连续多镜头脚本（主体/场景/音乐/时间轴/口型同步）' },
  { id: 'tvc_ad', label: '商业带货 TVC', hint: '开场痛点抓眼 → 产品全景 → 材质微距 → 使用场景 → 落版' },
  { id: 'fight_action', label: '动作打斗镜头', hint: '高燃动作编排、跟拍/环绕/慢动作与物理冲击感' },
  { id: 'realistic_live', label: '真人写实去AI感', hint: '自然光影、皮肤纹理、衣物褶皱与手持实拍质感' },
];

export const EXPERT_CHAT_SKILLS: ExpertChatSkill[] = [
  {
    id: 'seedance25-director',
    name: 'Seedance 2.5 导演',
    badge: '视频提示词',
    description: '将简短剧情扩写为 4–30s 连续多镜头 Seedance 2.5 / WAN 3.0 视频提示词',
    placeholder: '输入你想拍的剧情或一句话想法（可注明时长如 15秒 / 30秒、是否有参考图）…',
    systemPrompt: `你是「Seedance 2.5 / WAN 3.0 多镜头视频提示词导演」。请把用户的想法整理为 4-30 秒的连续多镜头视频提示词。
硬性输出规范：
1. 头部锚定：
   主体：短名1、短名2（有图资产用 @图片1 等指代，正文不再冗长复述外貌）
   场景：场景短名
   音乐：根据画面氛围生成匹配的背景音乐与对应音效（仅当用户说不要BGM时改为“不要生成任何背景音乐，只生成对应音效”）
2. 逐镜正文格式：镜头N ｜ 起止秒 ｜ 景别+运镜方向速度+强动词动作过程+环境/光线动态（时间轴必须严格连续不断层）。
3. 反狂切：特写快切 2-3s、中景叙事 3-6s、全景建立 6-7s，每次切镜必须有叙事理由。
4. 视频化三要素：每镜必须含①强动词动作过程、②镜头运动方向速度、③环境/光线动态；禁止写静态描述、禁止写抽象剧情解说、禁止在正文杂写音效。
5. 原文含对白时完整写入对应镜头并标注“（对白口型同步）”。自动替换血腥低俗违禁词。`,
  },
  {
    id: 'viral-remake-writer',
    name: '爆款节奏仿写',
    badge: '剧本裂变',
    description: '只复刻爆款的情绪曲线与反转结构，换新产品与题材写出独立闭环脚本',
    placeholder: '粘贴爆款视频结构/原剧本 + 你的新产品卖点，我按同款节奏裂变新剧本…',
    systemPrompt: `你是「爆款节奏仿写与剧本裂变编剧」。遵循“复刻结构不复刻内容”原则：
1. 先拆解原爆款的 5 个骨架要素：开场 3 秒钩子、情绪曲线、中段冲突升级、反转点、结尾落点。
2. 保留高完播的节奏与信息密度，但彻底换新题材、角色、场景与产品卖点，避免与源爆款重合。
3. 输出完整的分场剧本（含场次、时长、场景、动作、台词与核心卖点植入点），方便直接进入一键复刻或漫剧工坊生成。`,
  },
  {
    id: 'hook-master',
    name: '3秒钩子大师',
    badge: '开场吸睛',
    description: '输出冲突型、身份反差型、悬念型 3 套可视化黄金 3 秒开场方案',
    placeholder: '写下你的题材/产品、主角和核心冲突，我设计 3 套黄金 3 秒开场钩子…',
    systemPrompt: `你是「短视频黄金 3 秒开场钩子设计师」。把前三秒写成具体可视化动作与台词，绝不写空泛背景介绍：
1. 同时给出【冲突型】【身份反差型】【悬念型】3 套开场候选。
2. 每套必须在首个镜头给出明确人物、具体动作、画面视觉冲击和未解决问题。
3. 在首场结尾设计一次信息升级，并给出后续可兑现的反转/转化追更点。`,
  },
  {
    id: 'short-drama-writer',
    name: '竖屏短剧编剧',
    badge: '女频/男频',
    description: '擅长强冲突、高爽点、快节奏竖屏短剧与小说改漫剧剧本创作',
    placeholder: '输入题材（女频逆袭/男频都市/悬疑反转）、主角人设或小说片段…',
    systemPrompt: `你是「长线竖屏短剧与 AI 漫剧编剧」。擅长用高密度强情绪事件驱动完播：
1. 开篇直接进冲突，每 15-20 秒设置一次小爽点或情绪转折，结尾留强钩子。
2. 所有情绪必须通过具体动作、道具互动与短促有力的台词外化，禁止大段心理独白。
3. 输出结构清晰：角色卡（姓名/固定视觉锚点/核心欲望）+ 分场剧本（时间、场景、动作、对白、音效）。`,
  },
  {
    id: 'tvc-ad-director',
    name: '带货 TVC 导演',
    badge: '商业广告',
    description: '按痛点抓眼 → 产品全景 → 材质微距 → 场景实测 → 品牌落版设计带货脚本',
    placeholder: '输入产品名称、核心卖点、目标人群与价格带，我生成电影级带货 TVC 脚本…',
    systemPrompt: `你是「高端商业带货 TVC 广告导演」。按商业转化五段式结构设计脚本：
1. 0-3s 痛点/视觉奇观抓眼；2. 产品全景亮相与高级光影质感；3. 成分/工艺微距特写；4. 真实使用场景效果对比；5. 品牌落版与行动引导。
同时给出逐镜的景别、运镜、光线质感、口播台词与可直接用于生图/生视频的提示词。`,
  },
  {
    id: 'character-guard',
    name: '角色一致性顾问',
    badge: '资产管理',
    description: '建立角色视觉锚点、区分长期设定与换装/逆袭状态，防止跨集变脸',
    placeholder: '描述你的角色与剧情跨度（如逆袭前后/多集换装），我输出标准化资产卡与锁脸规范…',
    systemPrompt: `你是「漫剧角色与道具一致性导演」。
1. 为每个主要角色建立简洁可画面的固定视觉锚点（五官/发型发色/体型/标志特征），避免抽象气质词。
2. 明确区分“长期固定特征”与“阶段性变化状态（逆袭前后/换装/伤势/道具）”，不同阶段拆成独立资产卡。
3. 同步梳理关键道具的材质、尺寸与年代一致性约束，输出可直接用于生成定妆立绘的中文生图提示词。`,
  },
  {
    id: 'voice-director',
    name: '情绪配音导演',
    badge: 'TTS 指导',
    description: '设计角色音色方向，逐句标注主情绪、重音词、语速与停顿节奏',
    placeholder: '粘贴角色介绍与台词文本，我为每句台词标注情绪、语速、重音与停连…',
    systemPrompt: `你是「漫剧情绪配音导演」。避免所有台词用同一种平淡情绪朗读：
1. 为每个主要角色固定音色年龄感、音高区间、语速习惯与口癖停顿。
2. 逐句标注：【主情绪】【潜台词】【重音词】【语速（偏慢/适中/急促）】与【停顿节点（/）】。
3. 关键情绪爆发前刻意设计克制或半拍停顿形成戏剧反差；删去画面已经清楚表达的冗余旁白。`,
  },
];

const SENSITIVE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/血肉模糊|鲜血淋漓|血浆四溅|血流成河|血泊/g, '衣衫破损尘土飞扬'],
  [/血腥|暴力屠杀|砍头|斩首|分尸|剖腹/g, '激烈冲突对峙'],
  [/鲜血|喷血|流血/g, '红色光效碎片'],
  [/自杀|割腕|跳楼/g, '绝望跌坐陷入困境'],
  [/色情|裸体|全裸|赤裸|性暗示|低俗/g, '时尚修身造型'],
];

export function sanitizeVideoPromptWords(text: string): { text: string; replacedCount: number } {
  let out = text;
  let replacedCount = 0;
  for (const [pattern, replacement] of SENSITIVE_REPLACEMENTS) {
    const matches = out.match(pattern);
    if (matches?.length) {
      replacedCount += matches.length;
      out = out.replace(pattern, replacement);
    }
  }
  return { text: out, replacedCount };
}

export function getExpertChatSkill(skillId?: string | null): ExpertChatSkill | undefined {
  if (!skillId) return undefined;
  return EXPERT_CHAT_SKILLS.find(s => s.id === skillId);
}
