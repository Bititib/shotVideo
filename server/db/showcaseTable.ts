import type Database from 'better-sqlite3';

const OFFICIAL_SHOWCASE_SEEDS = [
  {
    id: 'seed-perfume-macro',
    title: '琥珀香水流体微距大片',
    author_name: '灵序官方精选',
    media_type: 'image',
    media_url: '/showcase/ecom-perfume.jpg',
    cover_url: '/showcase/ecom-perfume.jpg',
    category: 'ecom',
    prompt: '保持 @图1 落日琥珀高定玻璃香水瓶外观一致，黑曜石水面涟漪微距慢动作推进，电影级商业光影，8K 广告质感',
    model_id: 'seedance-2.0',
    aspect_ratio: '16:9',
    likes_count: 128,
    remix_count: 42,
  },
  {
    id: 'seed-nordic-skincare',
    title: '北欧晨光精华电商主图',
    author_name: '灵序官方精选',
    media_type: 'image',
    media_url: '/showcase/ecom-skincare.jpg',
    cover_url: '/showcase/ecom-skincare.jpg',
    category: 'ecom',
    prompt: '保持参考图中护肤精华液瓶身与标签细节完全一致，置于北欧大理石洗漱台面，清晨柔和侧逆光穿过窗纱，极简高级电商主图质感',
    model_id: 'flux-pro',
    aspect_ratio: '3:4',
    likes_count: 96,
    remix_count: 35,
  },
  {
    id: 'seed-coffee-pour',
    title: '精品手冲咖啡慢动作特写',
    author_name: '灵序官方精选',
    media_type: 'image',
    media_url: '/showcase/ecom-coffee.jpg',
    cover_url: '/showcase/ecom-coffee.jpg',
    category: 'ecom',
    prompt: '精品意式浓缩咖啡液缓缓倾倒入玻璃杯，细腻油脂微距特写，120fps 慢动作升格，暖调咖啡馆逆光氛围',
    model_id: 'seedance-2.0',
    aspect_ratio: '9:16',
    likes_count: 84,
    remix_count: 29,
  },
  {
    id: 'seed-rain-letter',
    title: '雨夜来信 · 电影感短剧分镜',
    author_name: '漫剧工坊',
    media_type: 'image',
    media_url: '/comic-styles/semi-real-v1.webp',
    cover_url: '/comic-styles/semi-real-v1.webp',
    category: 'drama',
    prompt: '雨夜暖光老洋房门口，短发女主角手持信封凝视镜头，雨水反光街道与柔和门灯冷暖对比，电影级浅景深',
    model_id: 'seedance-2.0',
    aspect_ratio: '16:9',
    likes_count: 112,
    remix_count: 38,
  },
  {
    id: 'seed-fantasy-3d',
    title: '3D 国漫主角锁脸连续镜头',
    author_name: '漫剧工坊',
    media_type: 'image',
    media_url: '/comic-styles/3d-fantasy-v1.webp',
    cover_url: '/comic-styles/3d-fantasy-v1.webp',
    category: 'drama',
    prompt: '保持 @图1 3D次世代CG角色五官与服装一致，黄昏雨巷暖光逆光发丝细节，镜头轻柔环绕推近',
    model_id: 'seedance-2.0',
    aspect_ratio: '16:9',
    likes_count: 145,
    remix_count: 51,
  },
  {
    id: 'seed-graphic-noir',
    title: '高对比美漫悬疑概念分镜',
    author_name: '视觉实验室',
    media_type: 'image',
    media_url: '/comic-styles/graphic-comic-v1.webp',
    cover_url: '/comic-styles/graphic-comic-v1.webp',
    category: 'other',
    prompt: '高对比度美式视觉小说插画风格，戏剧化硬光与冷暖撞色阴影，张力构图，清晰墨线与胶片颗粒质感',
    model_id: 'flux-pro',
    aspect_ratio: '16:9',
    likes_count: 73,
    remix_count: 21,
  },
];

export function ensureShowcaseTable(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS showcase_works (
      id TEXT PRIMARY KEY,
      content_id INTEGER,
      user_id INTEGER NOT NULL,
      author_name TEXT NOT NULL DEFAULT '创作者',
      title TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'video',
      media_url TEXT NOT NULL,
      cover_url TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'other',
      prompt TEXT NOT NULL DEFAULT '',
      model_id TEXT,
      aspect_ratio TEXT NOT NULL DEFAULT '16:9',
      allow_remix INTEGER NOT NULL DEFAULT 1,
      review_status TEXT NOT NULL DEFAULT 'approved',
      is_featured INTEGER NOT NULL DEFAULT 0,
      likes_count INTEGER NOT NULL DEFAULT 0,
      remix_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_showcase_status_order ON showcase_works(review_status, is_featured DESC, likes_count DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_showcase_user ON showcase_works(user_id, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_showcase_user_content ON showcase_works(user_id, content_id) WHERE content_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS showcase_likes (
      work_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (work_id, user_id)
    );
  `);

  const insertSeed = sqlite.prepare(`
    INSERT OR IGNORE INTO showcase_works (
      id, content_id, user_id, author_name, title,
      media_type, media_url, cover_url, category,
      prompt, model_id, aspect_ratio, allow_remix,
      review_status, is_featured, likes_count, remix_count
    ) VALUES (
      @id, NULL, 0, @author_name, @title,
      @media_type, @media_url, @cover_url, @category,
      @prompt, @model_id, @aspect_ratio, 1,
      'approved', 1, @likes_count, @remix_count
    )
  `);

  for (const seed of OFFICIAL_SHOWCASE_SEEDS) {
    insertSeed.run(seed);
  }
}
