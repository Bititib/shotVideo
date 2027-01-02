import { textSubmissionError } from './reconstructionTextResponse.js';
import { arunosApiKey, arunosChatUrl } from './arunosAdapter.js';
import { resolveArunosModelConfig } from './arunosModelConfigService.js';
import {
  sanitizeVideoPromptWords,
  type VideoPromptOptimizeMode,
} from '../../shared/studioSkills.js';
import {
  findActiveTextChannelsForModel,
  type TextUsageMetrics,
} from './reconstructionTextAnalysisService.js';
import { withGeminiKeyFailover } from './aiService.js';
import { CAMERA_MOVEMENTS } from '../reconstruction-demo/gemini-analysis.mjs';

const OPTIMIZE_TIMEOUT_MS = 120_000;

function buildOpenAiChatUrl(baseUrl: string, channelType?: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (channelType === 'arunos') return arunosChatUrl(baseUrl);
  if (/\/v1$/i.test(clean) || channelType === 'maxforai') return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export async function runTextCompletion(options: {
  modelId: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  markSending?: () => void;
  fetchFn?: typeof fetch;
}): Promise<{ text: string; usage?: TextUsageMetrics }> {
  const channels = findActiveTextChannelsForModel(options.modelId);
  if (!channels.length) {
    throw new Error(`文本模型「${options.modelId}」当前没有已启用的可用渠道`);
  }
  const channel = channels[0];
  const upstreamModel = channel.modelMapping?.[options.modelId] || options.modelId;
  const fetchFn = options.fetchFn || fetch;

  if (channel.type === 'gemini') {
    const cleanBase = channel.baseUrl.replace(/\/+$/, '').replace(/\/v1beta$/i, '');
    return withGeminiKeyFailover(
      { modelId: upstreamModel, apiKey: channel.apiKey },
      async ({ baseUrl, apiKey }) => {
        const effectiveBase = (baseUrl || cleanBase).replace(/\/+$/, '').replace(/\/v1beta$/i, '');
        const url = `${effectiveBase}/v1beta/models/${encodeURIComponent(upstreamModel)}:generateContent`;
        options.markSending?.();
        const resp = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: options.systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: options.userPrompt }] }],
            generationConfig: {
              temperature: options.temperature ?? 0.4,
              maxOutputTokens: options.maxTokens ?? 8192,
              ...(options.jsonMode ? { responseMimeType: 'application/json' } : {}),
            },
          }),
          signal: AbortSignal.timeout(OPTIMIZE_TIMEOUT_MS),
        });
        if (!resp.ok) throw await textSubmissionError(resp, 'Gemini', apiKey);
        const json: any = await resp.json();
        const text = (json?.candidates?.[0]?.content?.parts || [])
          .filter((p: any) => typeof p?.text === 'string')
          .map((p: any) => p.text)
          .join('')
          .trim();
        const u = json?.usageMetadata;
        const usage = u && Number.isSafeInteger(u.promptTokenCount) && Number.isSafeInteger(u.candidatesTokenCount)
          ? { promptTokens: u.promptTokenCount, completionTokens: u.candidatesTokenCount }
          : undefined;
        return { text, usage };
      }, channel,
    );
  }

  const chatUrl = buildOpenAiChatUrl(channel.baseUrl, channel.type);
  const isArunos = channel.type === 'arunos';
  const effectiveApiKey = isArunos ? arunosApiKey(channel.apiKey) : channel.apiKey;
  const arunosCfg = isArunos ? resolveArunosModelConfig(channel.id, options.modelId, upstreamModel) : undefined;
  const maxTokens = arunosCfg
    ? Math.min(options.maxTokens ?? 8192, arunosCfg.maxOutputTokens)
    : (options.maxTokens ?? 8192);
  options.markSending?.();
  const resp = await fetchFn(chatUrl, {
    method: 'POST',
    ...(isArunos ? { redirect: 'error' as const } : {}),
    headers: {
      Authorization: `Bearer ${effectiveApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: upstreamModel,
      messages: [
        { role: 'system', content: options.systemPrompt },
        { role: 'user', content: options.userPrompt },
      ],
      temperature: options.temperature ?? 0.4,
      max_tokens: maxTokens,
      ...(arunosCfg?.defaultReasoningEffort ? { reasoning_effort: arunosCfg.defaultReasoningEffort } : {}),
      stream: false,
    }),
    signal: AbortSignal.timeout(OPTIMIZE_TIMEOUT_MS),
  });
  if (!resp.ok) throw await textSubmissionError(resp, isArunos ? 'Arunos' : 'OpenAI-compatible', effectiveApiKey);
  const data: any = await resp.json();
  const content = data?.choices?.[0]?.message?.content;
  const text = (typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p: any) => p?.text || '').join('')
      : '').trim();
  const u = data?.usage;
  const usage = u && Number.isSafeInteger(u.prompt_tokens) && Number.isSafeInteger(u.completion_tokens)
    ? { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens }
    : undefined;
  return { text, usage };
}

export function buildVideoPromptOptimizerInstructions(params: {
  duration: number;
  aspectRatio: string;
  referenceImageCount: number;
  mode: VideoPromptOptimizeMode;
}): string {
  const dur = Math.max(4, Math.min(45, Math.round(params.duration || 10)));
  const modeGuidance: Record<VideoPromptOptimizeMode, string> = {
    seedance25: `采用「Seedance 2.5 / WAN 3.0 多镜头标准结构」：按总时长 ${dur} 秒合理排布连续镜头（特写快切 2-3s、中景叙事 3-6s、全景建立 6-7s），时间轴严格连续至 ${dur}.0s。`,
    tvc_ad: `采用「高端商业带货 TVC 结构」：前 2-3s 痛点或视觉奇观抓眼 → 产品全景亮相与高级光影 → 材质/工艺微距特写 → 真实使用场景效果 → 结尾定格留白，总时长 ${dur} 秒。`,
    fight_action: `采用「高燃动作打斗镜头结构」：起势蓄力 → 迅猛交锋与低角度跟拍/环绕 → 慢动作爆发冲击与衣摆尘土物理动态 → 落点定格，总时长 ${dur} 秒。`,
    realistic_live: `采用「真人写实去 AI 感实拍结构」：主动融入真实不完美细节（自然窗光、轻微手持呼吸感、浅景深、真实皮肤纹理与衣物褶皱），避免油亮塑料感与过度棚拍感，总时长 ${dur} 秒。`,
  };
  const refNote = params.referenceImageCount > 0
    ? `用户已提供 ${params.referenceImageCount} 张参考图：头部加一行「参考：@图片1 作为首帧/核心主体」${params.referenceImageCount > 1 ? `（其余参考图按 @图片2…@图片${params.referenceImageCount} 锚定）` : ''}，镜头正文直接用短名 + @图片N，禁止在正文里冗长复述静态外貌。`
    : '用户未提供参考图：在「主体：」和「场景：」中用凝练具体的可视特征锚定外观与环境，正文用短名指代。';

  return `你是专业 AI 视频提示词导演（精通 Seedance 2.0/2.5、WAN 3.0、HappyWan、可灵）。
${modeGuidance[params.mode]}
${refNote}

硬性格式与质量规则：
1. 直接输出最终可直接提交给视频模型的中文提示词，不要输出任何开场白、Markdown 代码块围栏或额外解释。
2. 统一模板：
   主体：...
   场景：...
   音乐：根据画面氛围生成匹配的背景音乐与对应音效
   ${params.referenceImageCount > 0 ? '参考：@图片1 ...' : ''}
   镜头1 ｜ 0.0-X.Xs ｜ 景别+运镜方向速度+强动词动作过程+环境/光线动态
   （后续镜头时间轴严格首尾衔接至 ${dur}.0s）
3. 视频化三要素（每镜缺一不可）：①强动词连续动作过程（3秒以上至少2个递进动作）；②明确的镜头运动方向与速度；③至少1个环境或光线动态（微风、衣摆、光影流转、烟雾粒子等）。
4. 禁止写成静帧描述，禁止在正文写“本镜体现…”等抽象剧情解说，禁止在正文杂写音效（声音统一交由头部音乐行）。
5. 原文若含台词对白，完整写入对应镜头并标注“（对白口型同步）”。
6. 目标画幅：${params.aspectRatio || '16:9'}。严禁出现血腥暴力、低俗违禁词。`;
}

export async function optimizeVideoPromptWithSkill(options: {
  modelId?: string;
  prompt: string;
  duration?: number;
  aspectRatio?: string;
  referenceImageCount?: number;
  mode?: VideoPromptOptimizeMode;
  markSending?: () => void;
  fetchFn?: typeof fetch;
}): Promise<{ optimizedPrompt: string; replacedSensitiveWords: number; usedModel: string; usage?: TextUsageMetrics }> {
  const raw = options.prompt.trim();
  const dur = Math.max(4, Math.min(45, Math.round(options.duration || 10)));
  const ratio = options.aspectRatio || '16:9';
  const refCount = Math.max(0, Number(options.referenceImageCount || 0));
  const mode: VideoPromptOptimizeMode = options.mode || 'seedance25';

  if (options.modelId) {
    const systemPrompt = buildVideoPromptOptimizerInstructions({
      duration: dur,
      aspectRatio: ratio,
      referenceImageCount: refCount,
      mode,
    });
    const res = await runTextCompletion({
      modelId: options.modelId,
      systemPrompt,
      userPrompt: `请将以下视频想法优化为专业导演级多镜头提示词（目标时长 ${dur} 秒，画幅 ${ratio}）：\n\n${raw}`,
      temperature: 0.45,
      maxTokens: 4096,
      markSending: options.markSending,
    fetchFn: options.fetchFn,
    });
    const cleaned = res.text.replace(/^```[\w-]*\s*/i, '').replace(/\s*```$/i, '').trim();
    if (cleaned) {
      const sanitized = sanitizeVideoPromptWords(cleaned);
      return {
        optimizedPrompt: sanitized.text,
        replacedSensitiveWords: sanitized.replacedCount,
        usedModel: options.modelId,
        usage: res.usage,
      };
    }
  }

  // Deterministic structured fallback when no real text model is configured
  const sanitized = sanitizeVideoPromptWords(raw);
  const lines = [
    refCount > 0 ? `参考：@图片1 作为首帧与核心主体` : '',
    '音乐：根据画面氛围生成匹配的背景音乐与对应音效',
    `镜头1 ｜ 0.0-${dur.toFixed(1)}s ｜ 中景缓慢推近，${sanitized.text}，自然光影随主体动作流动，背景景深柔和微动，画面质感连贯。`,
  ].filter(Boolean);
  return {
    optimizedPrompt: lines.join('\n'),
    replacedSensitiveWords: sanitized.replacedCount,
    usedModel: 'rule-based',
  };
}

export interface ShotAuditIssue {
  code: 'too_short' | 'thin_frame' | 'static_video' | 'missing_camera' | 'missing_dialogue_sync' | 'sensitive_word';
  severity: 'high' | 'medium';
  message: string;
}

export interface ShotAuditReport {
  shotId: string;
  title: string;
  duration: number;
  score: number;
  issues: ShotAuditIssue[];
}

export interface StoryboardAuditReport {
  totalShots: number;
  averageScore: number;
  grade: 'A' | 'B' | 'C' | 'D';
  minModelSeconds: number;
  maxModelSeconds: number;
  lowScoreShotIds: string[];
  shots: ShotAuditReport[];
  summary: string;
}

const CAMERA_MOTION_REGEX = /推近|推进|拉远|拉出|上摇|下摇|左摇|右摇|横移|跟拍|环绕|手持|升降|变焦|固定|特写|中景|全景|俯拍|仰拍|慢动作|POV|镜头/;
const DYNAMIC_ENV_REGEX = /风|光|影|烟|雾|水|雨|雪|油|火|尘|衣|发|树|云|波|粒|晃|抖|流|飘|飞|溅|闪|暖|冷|氛围|动态|微动/;

export function auditReconstructionStoryboard(plan: any, allowedSeconds?: number[]): StoryboardAuditReport {
  const allowed = Array.isArray(allowedSeconds) && allowedSeconds.length
    ? [...new Set(allowedSeconds.map(Number).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
    : [4, 15];
  const minS = allowed[0] || 4;
  const maxS = allowed[allowed.length - 1] || 15;
  const rawShots: any[] = Array.isArray(plan?.shots) ? plan.shots : [];

  const shotReports: ShotAuditReport[] = rawShots.map(shot => {
    const dur = Number(shot.targetDuration) > 0
      ? Number(shot.targetDuration)
      : Number((Number(shot.end || 0) - Number(shot.start || 0)).toFixed(1));
    const framePrompt = String(shot.framePrompt || '').trim();
    const videoPrompt = String(shot.videoPrompt || '').trim();
    const caption = String(shot.caption || '').trim();
    const issues: ShotAuditIssue[] = [];
    let score = 100;

    if (dur < minS) {
      score -= 25;
      issues.push({
        code: 'too_short',
        severity: 'high',
        message: `时长 ${dur}s 短于所选视频模型最小起拍时长（${minS}s），建议先点「按模型时长智能合并短镜」`,
      });
    } else if (dur > maxS) {
      score -= 15;
      issues.push({
        code: 'too_short',
        severity: 'medium',
        message: `时长 ${dur}s 超出模型上限（${maxS}s），提交时会自动压缩到 ${maxS}s`,
      });
    }

    if (framePrompt.length < 30) {
      score -= 15;
      issues.push({
        code: 'thin_frame',
        severity: 'medium',
        message: `首帧提示词过短（${framePrompt.length}字），缺少景别、构图或光影细节`,
      });
    }

    if (videoPrompt.length < 35) {
      score -= 25;
      issues.push({
        code: 'static_video',
        severity: 'high',
        message: `视频提示词过于简陋（${videoPrompt.length}字），缺少分步动作推进与环境动态`,
      });
    } else {
      if (!CAMERA_MOTION_REGEX.test(videoPrompt)) {
        score -= 12;
        issues.push({
          code: 'missing_camera',
          severity: 'medium',
          message: '视频提示词缺少明确的景别或运镜运动词（如缓慢推近/跟拍/手持轻晃）',
        });
      }
      if (!DYNAMIC_ENV_REGEX.test(videoPrompt)) {
        score -= 10;
        issues.push({
          code: 'static_video',
          severity: 'medium',
          message: '视频提示词偏静态，缺少环境或光影微动描述（风吹衣摆、光影流转、粒子动态等）',
        });
      }
    }

    if (caption && !videoPrompt.includes(caption.slice(0, 8)) && !videoPrompt.includes('口型')) {
      score -= 10;
      issues.push({
        code: 'missing_dialogue_sync',
        severity: 'medium',
        message: '本镜有台词，但视频提示词未写入对白与“（对白口型同步）”标注',
      });
    }

    if (sanitizeVideoPromptWords(`${framePrompt} ${videoPrompt}`).replacedCount > 0) {
      score -= 15;
      issues.push({
        code: 'sensitive_word',
        severity: 'high',
        message: '包含易触发上游审核拦截的敏感词，建议一键替换为安全视觉描述',
      });
    }

    return {
      shotId: String(shot.id),
      title: String(shot.title || `镜头 ${shot.id}`),
      duration: dur,
      score: Math.max(0, Math.min(100, score)),
      issues,
    };
  });

  const totalShots = shotReports.length;
  const averageScore = totalShots
    ? Math.round(shotReports.reduce((sum, s) => sum + s.score, 0) / totalShots)
    : 0;
  const grade: 'A' | 'B' | 'C' | 'D' = averageScore >= 88 ? 'A' : averageScore >= 75 ? 'B' : averageScore >= 60 ? 'C' : 'D';
  const lowScoreShotIds = shotReports.filter(s => s.score < 75).map(s => s.shotId);
  const shortCount = shotReports.filter(s => s.issues.some(i => i.code === 'too_short')).length;
  const summary = lowScoreShotIds.length === 0
    ? `全部 ${totalShots} 镜质检通过（均分 ${averageScore} · ${grade} 级），可直接开始生成！`
    : `共 ${totalShots} 镜，均分 ${averageScore}（${grade} 级），发现 ${lowScoreShotIds.length} 镜待优化${shortCount ? `（其中 ${shortCount} 镜时长不匹配 ${minS}–${maxS}s）` : ''}，可一键 AI 修复提示词。`;

  return {
    totalShots,
    averageScore,
    grade,
    minModelSeconds: minS,
    maxModelSeconds: maxS,
    lowScoreShotIds,
    shots: shotReports,
    summary,
  };
}

export async function fixLowScoreShotsWithSkill(options: {
  modelId: string;
  plan: any;
  shotIds: string[];
  markSending?: () => void;
  fetchFn?: typeof fetch;
}): Promise<{ plan: any; fixedCount: number; usage?: TextUsageMetrics }> {
  const targetSet = new Set(options.shotIds.map(String));
  const targets = (options.plan?.shots || []).filter((s: any) => targetSet.has(String(s.id)));
  if (!targets.length) {
    return { plan: options.plan, fixedCount: 0 };
  }

  const charMap = new Map<string, any>((options.plan?.characters || []).map((c: any) => [c.id, c]));
  const compactTargets = targets.map((s: any) => ({
    id: s.id,
    duration: Number(s.targetDuration) > 0 ? Number(s.targetDuration) : Number((s.end - s.start).toFixed(1)),
    title: s.title,
    characters: (s.characters || []).map((cid: string) => charMap.get(cid)?.name || cid),
    scene: s.scene,
    action: s.action,
    camera: s.camera,
    caption: s.caption,
    framePrompt: s.framePrompt,
    videoPrompt: s.videoPrompt,
  }));

  const systemPrompt = `你是「Seedance 2.5 分镜质量优化师」。请仅优化传入的低分分镜列表，输出合法 JSON：
{"shots":[{"id":"原镜ID","camera":"${CAMERA_MOVEMENTS.join('/')}","framePrompt":"80-140字精修静态首帧提示词（画风质感、景别机位、构图、人物定格姿势、光线色温）","videoPrompt":"符合Seedance 2.5规范的导演级动态提示词（含主体短名、景别+运镜方向速度、强动词分步动作、环境/光线动态；若有台词必须完整写入并标（对白口型同步）；自动替换血腥低俗词）"}]}
严禁输出 Markdown 围栏或多余解释。`;

  const res = await runTextCompletion({
    modelId: options.modelId,
    systemPrompt,
    userPrompt: `全片画风连续性：${options.plan?.continuity || '保持原片统一质感'}\n待优化低分分镜（共 ${compactTargets.length} 镜）：\n${JSON.stringify(compactTargets)}`,
    temperature: 0.4,
    maxTokens: 16384,
    jsonMode: true,
    markSending: options.markSending,
    fetchFn: options.fetchFn,
  });

  const cleanJson = res.text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleanJson);
  const patchById = new Map<string, any>();
  for (const item of Array.isArray(parsed?.shots) ? parsed.shots : []) {
    if (item && typeof item.id === 'string') patchById.set(item.id.trim(), item);
  }

  let fixedCount = 0;
  const nextShots = (options.plan.shots || []).map((orig: any) => {
    const patch = patchById.get(String(orig.id));
    if (!patch) return orig;
    fixedCount += 1;
    const nextFrame = typeof patch.framePrompt === 'string' && patch.framePrompt.trim()
      ? sanitizeVideoPromptWords(patch.framePrompt.trim()).text.slice(0, 2400)
      : sanitizeVideoPromptWords(orig.framePrompt || '').text;
    const nextVideo = typeof patch.videoPrompt === 'string' && patch.videoPrompt.trim()
      ? sanitizeVideoPromptWords(patch.videoPrompt.trim()).text.slice(0, 4800)
      : sanitizeVideoPromptWords(orig.videoPrompt || '').text;
    const nextCam = typeof patch.camera === 'string' && CAMERA_MOVEMENTS.includes(patch.camera.trim())
      ? patch.camera.trim()
      : orig.camera;
    return {
      ...orig,
      camera: nextCam,
      framePrompt: nextFrame,
      videoPrompt: nextVideo,
    };
  });

  return {
    plan: { ...options.plan, shots: nextShots },
    fixedCount,
    usage: res.usage,
  };
}
