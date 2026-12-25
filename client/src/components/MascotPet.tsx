import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Candy, Check, Copy, Footprints, Loader2, Pause, Send, Sparkles, X } from 'lucide-react';
import {
  PET_LIFECYCLE_EVENT,
  emitPetInsertPrompt,
  type PetLifecycleDetail,
} from '../utils/petEvents';
import { saveStudioHandoff } from '../utils/studioHandoff';
import { skillsApi } from '../api/skills';

const PET_VISIBLE_KEY = 'lx_mascot_pet_visible';
const PET_POS_KEY = 'lx_mascot_pet_pos';
const PET_STATE_KEY = 'lx_mascot_pet_state_v1';

interface PetGrowthState {
  level: number;
  xp: number;
  patrol: boolean;
  feedCount: number;
}

const STYLE_CHIPS = [
  { label: '电影感', snippet: '电影级布光，浅景深构图，8K 超清画质' },
  { label: '电商带货', snippet: '保持 @图1 商品外观一致，高级商业广告质感' },
  { label: '国漫3D', snippet: '次世代 3D 国漫渲染，细腻发丝与体积光' },
  { label: '微距质感', snippet: '极近微距特写，水珠与高光纹理清晰可见' },
];

const IDLE_CHATTER_LINES = [
  '哒哒哒～巡逻看看今天有没有爆款灵感 👀',
  '点我就能召唤 AI 提示词助手，一句话扩写大片 ✨',
  '每帮你出一次片我都会涨经验升级哦 🏆',
  '肚子有点饿了，点开喂我一颗灵感糖吧 🍬',
  '按住我可以把我拖到屏幕任意喜欢的位置～',
  '试过「AI 深度润色」吗？写分镜运镜超省心 🎬',
];

const HOVER_LINES = [
  '找我写提示词吗？点我一下就打开助手 ✨',
  '摸摸头～点我既能写词，也能给我喂灵感糖 🍬',
  '嘿嘿，有什么画面想法告诉我，我帮你润色！',
];

function getPageSpeechLines(pathname: string): string[] {
  if (pathname.startsWith('/app/video')) {
    return [
      '视频工坊开工啦！点我帮你一键扩写分镜和运镜 🎬',
      '生成视频时我会全程守在这里，出片了提醒你 ⚡',
      '满意的成片记得点「发社区」分享给其他创作者哦 ✨',
    ];
  }
  if (pathname.startsWith('/app/image-gen')) {
    return [
      '画廊生图支持一次出 1~4 张，点我帮你润色光影词 🎨',
      '上传商品参考图再配电商风格，质感会稳很多哦～',
    ];
  }
  if (pathname.startsWith('/app/explore')) {
    return [
      '欢迎回来！选好模型输入想法，点「去生成」就能直达创作 ✨',
      '下面社区里的精选作品都可以一键「做同款」哦 🔥',
    ];
  }
  if (pathname.startsWith('/app/skills')) {
    return [
      '挑一个趁手的 Skill 模板，填完参数一键带入对应工坊 ⚡',
    ];
  }
  if (pathname.startsWith('/app/community')) {
    return [
      '逛逛社区灵感吧，喜欢哪个直接点「做同款」复刻 ✨',
    ];
  }
  if (pathname.startsWith('/app/canvas')) {
    return [
      '无限画布连线创作超酷，卡词了随时点我找灵感 🎨',
    ];
  }
  if (pathname.startsWith('/app/comic-drama')) {
    return [
      '漫剧工坊来啦！需要角色或场景提示词随时点我 🎭',
    ];
  }
  if (pathname.startsWith('/app/tts') || pathname.startsWith('/app/copywriting') || pathname.startsWith('/app/ecommerce')) {
    return [
      '电商工具箱随时待命，文案、配音、主图一条龙搞定 🛍️',
    ];
  }
  return [
    '我在底部巡逻待命中，点我随时打开 AI 提示词助手 ✨',
  ];
}

function pickRandom<T>(arr: T[], exclude?: T | null): T {
  if (arr.length <= 1) return arr[0];
  const filtered = exclude ? arr.filter((item) => item !== exclude) : arr;
  const pool = filtered.length > 0 ? filtered : arr;
  return pool[Math.floor(Math.random() * pool.length)];
}

function xpNeededForLevel(level: number): number {
  return 60 + (level - 1) * 40;
}

function getPetTitle(level: number): string {
  if (level >= 15) return '灵序大宗师';
  if (level >= 10) return '爆款造梦师';
  if (level >= 6) return '片场导演';
  if (level >= 3) return '分镜学徒';
  return '灵感幼灵';
}

function loadGrowthState(): PetGrowthState {
  if (typeof window === 'undefined') return { level: 1, xp: 0, patrol: true, feedCount: 0 };
  try {
    const raw = localStorage.getItem(PET_STATE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        level: Math.max(1, Number(p.level) || 1),
        xp: Math.max(0, Number(p.xp) || 0),
        patrol: p.patrol !== false,
        feedCount: Math.max(0, Number(p.feedCount) || 0),
      };
    }
  } catch {}
  return { level: 1, xp: 0, patrol: true, feedCount: 0 };
}

function saveGrowthState(state: PetGrowthState) {
  try {
    localStorage.setItem(PET_STATE_KEY, JSON.stringify(state));
  } catch {}
}

function loadInitialPos(): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: 24, y: 24 };
  try {
    const raw = localStorage.getItem(PET_POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
        return {
          x: Math.max(84, Math.min(window.innerWidth - 84, parsed.x)),
          y: Math.max(16, Math.min(window.innerHeight - 92, parsed.y)),
        };
      }
    }
  } catch {}
  return { x: Math.max(84, window.innerWidth - 104), y: Math.max(16, window.innerHeight - 96) };
}

export default function MascotPet({
  visible,
  onHide,
}: {
  visible: boolean;
  onHide: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();

  const [pos, setPos] = useState<{ x: number; y: number }>(loadInitialPos);
  const [facing, setFacing] = useState<'left' | 'right'>('left');
  const [walking, setWalking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [bouncing, setBouncing] = useState(false);
  const [mood, setMood] = useState<'idle' | 'happy' | 'working'>('idle');
  const [bubbleText, setBubbleText] = useState<string | null>(null);
  const [xpPop, setXpPop] = useState<string | null>(null);
  const [growth, setGrowth] = useState<PetGrowthState>(loadGrowthState);

  // Prompt Assistant Panel
  const [panelOpen, setPanelOpen] = useState(false);
  const [ideaInput, setIdeaInput] = useState('');
  const [selectedStyle, setSelectedStyle] = useState(STYLE_CHIPS[0].label);
  const [enhancing, setEnhancing] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number; moved: boolean }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false,
  });
  const bubbleTimerRef = useRef<number | null>(null);
  const lastBubbleRef = useRef<string | null>(null);
  const hoverCooldownRef = useRef<number>(0);
  const bubbleTextRef = useRef<string | null>(bubbleText);
  bubbleTextRef.current = bubbleText;
  const posRef = useRef(pos);
  posRef.current = pos;

  const showBubble = (text: string, ms = 4800) => {
    lastBubbleRef.current = text;
    setBubbleText(text);
    if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = window.setTimeout(() => setBubbleText(null), ms);
  };

  // Page-aware greeting on first appear or page navigation
  useEffect(() => {
    if (!visible || panelOpen) return;
    const timer = window.setTimeout(() => {
      if (document.hidden || mood === 'working') return;
      const lines = getPageSpeechLines(location.pathname);
      showBubble(pickRandom(lines, lastBubbleRef.current), 5200);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [visible, location.pathname]);

  // Periodic lively patrol / idle chatter
  useEffect(() => {
    if (!visible || dragging || panelOpen || mood === 'working') return;
    let timerId = 0;
    const scheduleNext = () => {
      const delay = 11000 + Math.random() * 5000;
      timerId = window.setTimeout(() => {
        if (!document.hidden && !bubbleTextRef.current) {
          const pool = [...getPageSpeechLines(location.pathname), ...IDLE_CHATTER_LINES];
          showBubble(pickRandom(pool, lastBubbleRef.current), 4800);
        }
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => window.clearTimeout(timerId);
  }, [visible, dragging, panelOpen, mood, location.pathname]);

  const addXp = (amount: number, reasonText: string) => {
    setXpPop(`+${amount} XP`);
    window.setTimeout(() => setXpPop(null), 1300);
    setBouncing(true);
    setMood('happy');
    window.setTimeout(() => setBouncing(false), 450);
    window.setTimeout(() => setMood((m) => (m === 'working' ? 'working' : 'idle')), 1800);

    setGrowth((prev) => {
      let level = prev.level;
      let xp = prev.xp + amount;
      let leveledUp = false;
      while (xp >= xpNeededForLevel(level)) {
        xp -= xpNeededForLevel(level);
        level += 1;
        leveledUp = true;
      }
      const next: PetGrowthState = {
        ...prev,
        level,
        xp,
        feedCount: prev.feedCount + 1,
      };
      saveGrowthState(next);
      showBubble(
        leveledUp
          ? `升级啦！我现在是 Lv.${level}「${getPetTitle(level)}」✨`
          : reasonText,
      );
      return next;
    });
  };

  // Listen to asset generation lifecycle events (VideoPage / ImageGenPage)
  useEffect(() => {
    const onLifecycle = (event: Event) => {
      const detail = (event as CustomEvent<PetLifecycleDetail>).detail;
      if (!detail) return;
      const mediaLabel = detail.kind === 'image' ? '图片' : detail.kind === 'audio' ? '语音' : '视频';
      if (detail.type === 'generating') {
        setMood('working');
        setWalking(false);
        showBubble(`正在全力帮你渲染${mediaLabel}大片，稍等片刻哦 ⚡`, 6000);
      } else if (detail.type === 'completed') {
        setMood('happy');
        addXp(25, `${mediaLabel}生成完成！灵感满满 +25 XP 🎉`);
      } else if (detail.type === 'failed') {
        setMood('idle');
        showBubble(`这次${mediaLabel}渠道有点忙，换个模型或稍后再试试～`, 4800);
      }
    };
    window.addEventListener(PET_LIFECYCLE_EVENT, onLifecycle);
    return () => window.removeEventListener(PET_LIFECYCLE_EVENT, onLifecycle);
  }, []);

  // Smooth frame-by-frame patrol walking along the bottom strip (never teleports)
  useEffect(() => {
    if (!visible || !growth.patrol || dragging || panelOpen || mood === 'working') {
      setWalking(false);
      return;
    }

    let rafId = 0;
    let lastTime = performance.now();
    let modeState: 'pause' | 'walk' = 'pause';
    let pauseUntil = lastTime + 1800;
    let targetX = posRef.current.x;
    let targetY = typeof window !== 'undefined' ? Math.max(24, window.innerHeight - 96) : posRef.current.y;
    const SPEED_PX_PER_SEC = 54;

    const pickNextTarget = (curX: number) => {
      const minX = 96;
      const maxX = Math.max(minX + 60, window.innerWidth - 104);
      const dist = 90 + Math.random() * 170;
      let dir = Math.random() > 0.5 ? 1 : -1;
      if (curX < minX + 100) dir = 1;
      if (curX > maxX - 100) dir = -1;
      const next = Math.max(minX, Math.min(maxX, curX + dir * dist));
      targetX = next;
      targetY = Math.max(24, window.innerHeight - 96);
      setFacing(next < curX ? 'left' : 'right');
      setWalking(true);
      modeState = 'walk';
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      if (!document.hidden) {
        if (modeState === 'pause') {
          if (now >= pauseUntil) {
            pickNextTarget(posRef.current.x);
          }
        } else {
          const cur = posRef.current;
          const dx = targetX - cur.x;
          const dy = targetY - cur.y;
          const dist = Math.hypot(dx, dy);
          const step = SPEED_PX_PER_SEC * dt;

          if (dist <= step || dist < 1.5) {
            const arrived = { x: Math.round(targetX), y: Math.round(targetY) };
            posRef.current = arrived;
            setPos(arrived);
            setWalking(false);
            modeState = 'pause';
            pauseUntil = now + 2200 + Math.random() * 2400;
          } else {
            const nextPos = {
              x: cur.x + (dx / dist) * step,
              y: cur.y + (dy / dist) * step,
            };
            posRef.current = nextPos;
            setPos(nextPos);
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      setWalking(false);
    };
  }, [visible, growth.patrol, dragging, panelOpen, mood]);

  useEffect(() => {
    return () => {
      if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      setPos((prev) => ({
        x: Math.max(84, Math.min(window.innerWidth - 84, prev.x)),
        y: Math.max(16, Math.min(window.innerHeight - 92, prev.y)),
      }));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const resolveFinalPrompt = () => {
    const trimmed = ideaInput.trim();
    if (trimmed) return trimmed;
    const styleSnippet = STYLE_CHIPS.find((s) => s.label === selectedStyle)?.snippet || '';
    return `一瓶琥珀色玻璃香水置于黑曜石水面，缓慢推镜，${styleSnippet}`;
  };

  const handleAiEnhance = async () => {
    const idea = ideaInput.trim() || '一瓶琥珀色玻璃香水置于黑曜石水面';
    setEnhancing(true);
    try {
      const res = await skillsApi.enhancePrompt({
        idea,
        style: selectedStyle,
        camera: '缓慢推镜',
        mode: location.pathname.startsWith('/app/image-gen') ? 'image' : 'video',
      });
      if (res.prompt) {
        setIdeaInput(res.prompt);
        addXp(5, res.source === 'ai' ? 'AI 润色完成 ✨' : '已按商业导演模板润色 ✨');
      }
    } catch {
      const styleSnippet = STYLE_CHIPS.find((s) => s.label === selectedStyle)?.snippet || '';
      setIdeaInput(`${idea}，缓慢推镜，${styleSnippet}`);
      showBubble('润色服务稍忙，已用快捷风格帮你补全～', 3000);
    } finally {
      setEnhancing(false);
    }
  };

  if (!visible) return null;

  const handleFeed = () => {
    addXp(15, '啊呜～灵感糖真好吃！继续加油出片 ✨');
  };

  const handleTogglePatrol = () => {
    setGrowth((prev) => {
      const next = { ...prev, patrol: !prev.patrol };
      saveGrowthState(next);
      showBubble(next.patrol ? '好耶！我去页面底部溜达巡逻啦～' : '已开启安静待机，我乖乖待在这里不动～', 3000);
      return next;
    });
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(resolveFinalPrompt());
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1600);
    } catch {}
  };

  const handleApplyPrompt = () => {
    const finalPrompt = resolveFinalPrompt();
    const isInVideo = location.pathname.startsWith('/app/video');
    const isInImage = location.pathname.startsWith('/app/image-gen');
    if (isInVideo || isInImage) {
      emitPetInsertPrompt(finalPrompt);
      showBubble('已帮你把提示词填入输入框啦！✨');
      setPanelOpen(false);
      return;
    }
    saveStudioHandoff({
      prompt: finalPrompt,
      mode: 'video',
      aspectRatio: '16:9',
      createdAt: Date.now(),
    });
    setPanelOpen(false);
    navigate('/app/video');
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button[data-pet-action]')) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
      setDragging(true);
      setWalking(false);
    }
    const nextX = Math.max(84, Math.min(window.innerWidth - 84, dragRef.current.origX + dx));
    const nextY = Math.max(16, Math.min(window.innerHeight - 92, dragRef.current.origY + dy));
    setPos({ x: nextX, y: nextY });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (wasMoved) {
      try {
        localStorage.setItem(PET_POS_KEY, JSON.stringify(pos));
      } catch {}
      showBubble('哇～搬新家啦，这里视野真不错！✨', 3200);
    } else {
      setPanelOpen((v) => !v);
      setBouncing(true);
      window.setTimeout(() => setBouncing(false), 400);
    }
  };

  const alignRight = typeof window !== 'undefined' && pos.x > window.innerWidth / 2;
  const needXp = xpNeededForLevel(growth.level);
  const xpPercent = Math.min(100, Math.round((growth.xp / needXp) * 100));

  return (
    <div
      style={{
        transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
        willChange: walking || dragging ? 'transform' : 'auto',
      }}
      className="hidden md:block fixed top-0 left-0 z-40 select-none pointer-events-none"
    >
      <div className="relative pointer-events-auto group">
        {/* Floating +XP pop */}
        {xpPop && (
          <div className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 text-xs font-bold text-amber-400 animate-bounce whitespace-nowrap z-30">
            {xpPop}
          </div>
        )}

        {/* Speech bubble (when panel closed) */}
        {bubbleText && !panelOpen && (
          <button
            type="button"
            onClick={() => setPanelOpen(true)}
            title="点击打开灵序小宠提示词助手"
            className={`absolute bottom-[calc(100%+12px)] w-max max-w-[232px] px-3.5 py-2.5 rounded-2xl lx-composer text-left text-[11.5px] leading-relaxed shadow-xl cursor-pointer transition-all hover:scale-[1.02] z-30 ${
              alignRight ? 'right-0' : 'left-0'
            }`}
          >
            <div className="flex items-start gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
              <span className="font-medium">{bubbleText}</span>
            </div>
            {/* Comic speech bubble tail */}
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute -bottom-1.5 w-3 h-3 rotate-45 lx-composer border-t-0 border-l-0 ${
                alignRight ? 'right-5' : 'left-5'
              }`}
            />
          </button>
        )}

        {/* Interactive Pet + AI Prompt Helper Panel (Compact) */}
        {panelOpen && (
          <div
            className={`absolute bottom-[calc(100%+10px)] w-[276px] rounded-xl lx-composer p-3 space-y-2.5 text-xs shadow-2xl z-40 ${
              alignRight ? 'right-0' : 'left-0'
            }`}
          >
            {/* Compact header: Level + XP + Close */}
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex items-center gap-1.5">
                <span className="font-semibold text-xs">灵序小宠</span>
                <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-400 text-[10px]">
                  Lv.{growth.level}
                </span>
                <div className="w-14 h-1.5 rounded-full lx-pill overflow-hidden" title={`经验 ${growth.xp}/${needXp}`}>
                  <div className="h-full bg-indigo-500 rounded-full transition-all" style={{ width: `${xpPercent}%` }} />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                className="w-5 h-5 rounded-full lx-pill flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>

            {/* Slim pet controls */}
            <div className="flex items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={handleFeed}
                className="flex-1 py-1 rounded-lg bg-amber-500/15 text-amber-500 hover:bg-amber-500/25 font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Candy className="w-3 h-3" /> 喂糖
              </button>
              <button
                type="button"
                onClick={handleTogglePatrol}
                className={`flex-1 py-1 rounded-lg lx-pill inline-flex items-center justify-center gap-1 cursor-pointer ${
                  growth.patrol ? 'text-emerald-500' : ''
                }`}
              >
                {growth.patrol ? <Pause className="w-3 h-3" /> : <Footprints className="w-3 h-3" />}
                {growth.patrol ? '暂停' : '巡逻'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPanelOpen(false);
                  onHide();
                }}
                className="px-2.5 py-1 rounded-lg lx-pill lx-muted hover:text-current cursor-pointer"
              >
                收回
              </button>
            </div>

            {/* Single unified prompt editor */}
            <div className="pt-2 border-t lx-border space-y-2">
              <textarea
                rows={3}
                value={ideaInput}
                onChange={(e) => setIdeaInput(e.target.value)}
                placeholder="输入一句画面想法，点「AI 润色」直接扩写…"
                className="w-full px-2.5 py-2 rounded-lg lx-card outline-none text-[11.5px] leading-relaxed resize-none"
              />

              {/* Single-row style selector */}
              <div className="grid grid-cols-4 gap-1">
                {STYLE_CHIPS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => setSelectedStyle(s.label)}
                    className={`py-1 rounded-md text-[10px] text-center cursor-pointer truncate ${
                      selectedStyle === s.label ? 'lx-pill is-active' : 'lx-pill'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {/* Single action row */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={enhancing}
                  onClick={() => void handleAiEnhance()}
                  className="px-2.5 py-1.5 rounded-lg bg-indigo-500/15 text-indigo-400 hover:bg-indigo-500/25 font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {enhancing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  {enhancing ? '润色中' : 'AI 润色'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  title="复制提示词"
                  className="px-2 py-1.5 rounded-lg lx-pill inline-flex items-center justify-center cursor-pointer"
                >
                  {copiedPrompt ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={handleApplyPrompt}
                  className="flex-1 py-1.5 rounded-lg lx-send-btn font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Send className="w-3 h-3" /> 填入工作台
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Hide button on hover */}
        <button
          type="button"
          data-pet-action="hide"
          onClick={(e) => {
            e.stopPropagation();
            setPanelOpen(false);
            onHide();
          }}
          title="收回小宠到左上角 Logo"
          aria-label="收回灵序小宠"
          className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full lx-composer border lx-border flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer z-20"
        >
          <X className="w-3 h-3" />
        </button>

        {/* Draggable & Walking Mascot Body */}
        <div
          role="button"
          tabIndex={0}
          aria-label="灵序小宠（点击打开助手或拖动）"
          title={`Lv.${growth.level} ${getPetTitle(growth.level)} · 点击打开喂食与提示词助手 · 按住可拖动`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onMouseEnter={() => {
            if (panelOpen || dragging || mood === 'working') return;
            const now = Date.now();
            if (!bubbleTextRef.current && now - hoverCooldownRef.current > 6000) {
              hoverCooldownRef.current = now;
              showBubble(pickRandom(HOVER_LINES, lastBubbleRef.current), 4000);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setPanelOpen((v) => !v);
          }}
          className={`w-16 h-16 rounded-2xl flex items-center justify-center relative cursor-grab active:cursor-grabbing transition-transform duration-200 ${
            dragging
              ? 'scale-110 -rotate-6'
              : bouncing
                ? 'lx-pet-bounce'
                : walking
                  ? 'lx-pet-waddle'
                  : mood === 'working'
                    ? 'lx-pet-working'
                    : 'lx-pet-float'
          }`}
        >
          {/* Soft ground shadow */}
          <span className="pointer-events-none absolute -bottom-1 left-1/2 -translate-x-1/2 w-9 h-2 rounded-full bg-black/20 blur-[3px]" />

          {/* Status mini badge */}
          {mood === 'working' && (
            <span className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 text-xs animate-pulse">
              ⚡
            </span>
          )}
          {mood === 'happy' && (
            <span className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 text-xs animate-bounce">
              ✨
            </span>
          )}

          {/* Tiny level pill on hover */}
          <span className="pointer-events-none absolute -bottom-3.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-full lx-composer text-[9px] font-semibold opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
            Lv.{growth.level}
          </span>

          <img
            src="/brand/lingxu-mascot.webp?v=4"
            alt="灵序小宠"
            decoding="async"
            draggable={false}
            style={{ transform: facing === 'right' ? 'scaleX(-1)' : 'scaleX(1)' }}
            className="w-14 h-14 object-contain drop-shadow-[0_6px_12px_rgba(79,70,229,0.28)] transition-transform duration-300"
          />
        </div>
      </div>
    </div>
  );
}

export function loadMascotPetVisible(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = localStorage.getItem(PET_VISIBLE_KEY);
    return saved === null ? true : saved === 'true';
  } catch {
    return true;
  }
}

export function saveMascotPetVisible(visible: boolean) {
  try {
    localStorage.setItem(PET_VISIBLE_KEY, visible ? 'true' : 'false');
  } catch {}
}
