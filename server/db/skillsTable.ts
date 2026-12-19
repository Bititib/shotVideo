import type Database from 'better-sqlite3';

export interface BuiltinSkillSeed {
  id: string;
  name: string;
  command: string;
  description: string;
  category: string;
  model_id: string | null;
  prompt_template: string;
  skill_markdown: string;
  params_json: string;
  variables_json: string;
  cover_url: string;
  reference_urls_json: string;
  tags_json: string;
}

const BUILTIN_SKILL_SEEDS: BuiltinSkillSeed[] = [
  {
    id: 'builtin-amz-scene',
    name: '白底转欧美实景',
    command: '/amz-scene',
    description: '保持商品瓶身与标签细节一致，一键替换欧美高级电商实景主图',
    category: 'image',
    model_id: null,
    prompt_template:
      '保持参考图中{{商品名称}}瓶身与标签细节完全一致，置于{{摆放场景}}，清晨柔和侧逆光穿过窗纱，极简高级电商主图质感',
    skill_markdown: `---\nname: 白底转欧美实景\ncommand: /amz-scene\ncategory: image\naspect_ratio: 3:4\ntags: [电商, 主图, 换背景]\n---\n\n# 白底转欧美实景\n\n适用于将白底商品图或棚拍图快速融入高转化欧美生活化场景。\n\n## 执行规则\n- 严格锁定参考图中的主体轮廓、Logo 文字与包装配色\n- 自然补齐台面接触阴影与柔和环境反射\n- 保持构图留白，便于后续叠加电商卖点文案\n\n## 提示词模板\n\n保持参考图中{{商品名称}}瓶身与标签细节完全一致，置于{{摆放场景}}，清晨柔和侧逆光穿过窗纱，极简高级电商主图质感`,
    params_json: JSON.stringify({ aspectRatio: '3:4' }),
    variables_json: JSON.stringify([
      { key: '商品名称', label: '商品名称', type: 'text', defaultValue: '护肤精华液', placeholder: '如：维C精华瓶 / 蓝牙耳机' },
      { key: '摆放场景', label: '目标场景', type: 'select', defaultValue: '北欧大理石洗漱台面', options: ['北欧大理石洗漱台面', '法式原木梳妆台', '阳光客厅胡桃木茶几', '极简微水泥展台'] },
    ]),
    cover_url: '/showcase/ecom-skincare.jpg',
    reference_urls_json: JSON.stringify(['/showcase/ecom-skincare.jpg']),
    tags_json: JSON.stringify(['电商', '主图', '换背景']),
  },
  {
    id: 'builtin-beauty-hook',
    name: '美妆 3 秒流体钩子',
    command: '/beauty-hook',
    description: '带货短视频黄金前 3 秒商业质感大片开场运镜配方',
    category: 'video',
    model_id: null,
    prompt_template:
      '保持 @图1 {{产品描述}}外观一致，{{光影氛围}}掠过黑曜石水面泛起慢动作涟漪，微距推镜特写，商业广告大片质感',
    skill_markdown: `---\nname: 美妆 3 秒流体钩子\ncommand: /beauty-hook\ncategory: video\naspect_ratio: 16:9\nduration: 5\ntags: [带货, 广告大片, 流体]\n---\n\n# 美妆 3 秒流体钩子\n\n专为高完播率短视频前 3 秒视觉冲击设计的运镜与流体质感配方。\n\n## 执行规则\n- 优先使用微距推进 + 慢动作水波/光影反射\n- 保持 @图1 瓶身比例与标签清晰不畸变\n\n## 提示词模板\n\n保持 @图1 {{产品描述}}外观一致，{{光影氛围}}掠过黑曜石水面泛起慢动作涟漪，微距推镜特写，商业广告大片质感`,
    params_json: JSON.stringify({ aspectRatio: '16:9', duration: 5 }),
    variables_json: JSON.stringify([
      { key: '产品描述', label: '产品名称/形态', type: 'text', defaultValue: '高定香水瓶', placeholder: '如：高定香水瓶 / 金色面霜罐' },
      { key: '光影氛围', label: '光影风格', type: 'select', defaultValue: '落日琥珀金光', options: ['落日琥珀金光', '冷冽月光银辉', '清晨柔白自然光', '赛博霓虹粉紫光'] },
    ]),
    cover_url: '/showcase/ecom-perfume.jpg',
    reference_urls_json: JSON.stringify(['/showcase/ecom-perfume.jpg']),
    tags_json: JSON.stringify(['带货', '广告大片', '流体']),
  },
  {
    id: 'builtin-drama-lock',
    name: '漫剧主角锁脸预设',
    command: '/drama-lock',
    description: '漫剧连续镜头中锁定主角五官与服装一致性的电影感运镜配方',
    category: 'video',
    model_id: null,
    prompt_template:
      '保持 @图1 主角面部五官与服装一致，{{情绪动作}}，{{环境氛围}}，镜头轻柔环绕推进，电影级浅景深情绪特写',
    skill_markdown: `---\nname: 漫剧主角锁脸预设\ncommand: /drama-lock\ncategory: video\naspect_ratio: 16:9\nduration: 5\ntags: [漫剧, 角色一致, 电影感]\n---\n\n# 漫剧主角锁脸预设\n\n在漫剧分镜生成时稳定保持主角人脸特征、发型与服装统一。\n\n## 提示词模板\n\n保持 @图1 主角面部五官与服装一致，{{情绪动作}}，{{环境氛围}}，镜头轻柔环绕推进，电影级浅景深情绪特写`,
    params_json: JSON.stringify({ aspectRatio: '16:9', duration: 5 }),
    variables_json: JSON.stringify([
      { key: '情绪动作', label: '角色情绪与动作', type: 'text', defaultValue: '微微抬头望向远处，眼神坚定', placeholder: '描述角色表情与微动作' },
      { key: '环境氛围', label: '场景与光影', type: 'text', defaultValue: '黄昏雨巷暖光逆光发丝细节', placeholder: '如：霓虹雨夜 / 古风竹林薄雾' },
    ]),
    cover_url: '/comic-styles/3d-fantasy-v1.webp',
    reference_urls_json: JSON.stringify(['/comic-styles/3d-fantasy-v1.webp']),
    tags_json: JSON.stringify(['漫剧', '角色一致', '电影感']),
  },
  {
    id: 'builtin-comic-noir',
    name: '高对比美漫分镜',
    command: '/comic-noir',
    description: '强戏剧光影、冷暖撞色与清晰墨线的美式视觉小说分镜配方',
    category: 'image',
    model_id: null,
    prompt_template:
      '高对比度美式视觉小说插画风格，描绘{{画面主体}}，戏剧化硬光与冷暖撞色阴影，张力构图，清晰墨线与颗粒质感',
    skill_markdown: `---\nname: 高对比美漫分镜\ncommand: /comic-noir\ncategory: image\naspect_ratio: 16:9\ntags: [分镜, 美漫, 插画]\n---\n\n# 高对比美漫分镜\n\n适用于悬疑、都市、科幻类漫剧关键帧概念设计。\n\n## 提示词模板\n\n高对比度美式视觉小说插画风格，描绘{{画面主体}}，戏剧化硬光与冷暖撞色阴影，张力构图，清晰墨线与颗粒质感`,
    params_json: JSON.stringify({ aspectRatio: '16:9' }),
    variables_json: JSON.stringify([
      { key: '画面主体', label: '画面主体与情节', type: 'textarea', defaultValue: '雨夜天台披着风衣的侦探背影，远景城市霓虹闪烁', placeholder: '描述分镜画面内容' },
    ]),
    cover_url: '/comic-styles/graphic-comic-v1.webp',
    reference_urls_json: JSON.stringify(['/comic-styles/graphic-comic-v1.webp']),
    tags_json: JSON.stringify(['分镜', '美漫', '插画']),
  },
];

export function ensureSkillsTable(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'video',
      model_id TEXT,
      prompt_template TEXT NOT NULL DEFAULT '',
      skill_markdown TEXT NOT NULL DEFAULT '',
      params_json TEXT NOT NULL DEFAULT '{}',
      variables_json TEXT NOT NULL DEFAULT '[]',
      cover_url TEXT NOT NULL DEFAULT '/showcase/ecom-skincare.jpg',
      reference_urls_json TEXT NOT NULL DEFAULT '[]',
      tags_json TEXT NOT NULL DEFAULT '[]',
      visibility TEXT NOT NULL DEFAULT 'private',
      review_status TEXT NOT NULL DEFAULT 'approved',
      is_featured INTEGER NOT NULL DEFAULT 0,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      author_id INTEGER,
      author_name TEXT NOT NULL DEFAULT '官方精选',
      usage_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_skills_visibility_status ON skills(visibility, review_status, is_featured DESC, usage_count DESC);
    CREATE INDEX IF NOT EXISTS idx_skills_author ON skills(author_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_skills_category ON skills(category);
  `);

  const insertSeed = sqlite.prepare(`
    INSERT OR IGNORE INTO skills (
      id, name, command, description, category, model_id,
      prompt_template, skill_markdown, params_json, variables_json,
      cover_url, reference_urls_json, tags_json,
      visibility, review_status, is_featured, is_builtin,
      author_id, author_name, usage_count
    ) VALUES (
      @id, @name, @command, @description, @category, @model_id,
      @prompt_template, @skill_markdown, @params_json, @variables_json,
      @cover_url, @reference_urls_json, @tags_json,
      'public', 'approved', 1, 1,
      NULL, '灵序官方', 0
    )
  `);

  for (const seed of BUILTIN_SKILL_SEEDS) {
    insertSeed.run(seed);
  }
}
