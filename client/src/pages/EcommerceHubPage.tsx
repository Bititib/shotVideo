import { useNavigate } from 'react-router-dom';
import { BUILTIN_SKILLS, useSkillStore } from '../stores/skillStore';
import { saveStudioHandoff } from '../utils/studioHandoff';

export default function EcommerceHubPage() {
  const navigate = useNavigate();
  const mountSkill = useSkillStore((s) => s.mountSkill);

  const launchSceneGen = () => {
    const amzSkill = BUILTIN_SKILLS[0];
    mountSkill(amzSkill);
    saveStudioHandoff({
      prompt: amzSkill.promptTemplate,
      modelId: amzSkill.modelId,
      referenceUrl: amzSkill.referenceUrl,
      aspectRatio: amzSkill.aspectRatio,
      mode: 'image',
      createdAt: Date.now(),
    });
    navigate('/app/image-gen');
  };

  return (
    <div className="lx-commercial-page h-full overflow-y-auto px-5 sm:px-8 pt-7 pb-16">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">电商带货中心</h1>
            <p className="text-xs lx-muted mt-1">从爆款拉片拆解、白底换景到批量矩阵成片一站打通</p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/app/general')}
            className="px-3.5 py-1.5 rounded-full text-xs lx-pill cursor-pointer"
          >
            通用视频分析 →
          </button>
        </div>

        {/* Visual Hero Tools */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/video-reconstruction')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/video-reconstruction')}
            className="lx-card rounded-2xl overflow-hidden cursor-pointer group"
          >
            <div className="h-44 overflow-hidden relative">
              <img
                src="/showcase/ecom-perfume.jpg"
                alt="视频创作工作台"
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <span className="lx-glass-badge absolute top-3 left-3 px-2.5 py-0.5 rounded-full text-[11px]">
                HOT · 5步复刻
              </span>
            </div>
            <div className="p-4 flex items-center justify-between">
              <div>
                <div className="font-semibold text-sm">视频创作工作台</div>
                <div className="text-xs lx-muted mt-0.5">拉片分析、改编精修与复刻</div>
              </div>
              <span className="text-xs lx-pill px-2.5 py-1 rounded-full">→</span>
            </div>
          </div>

          <div
            role="button"
            tabIndex={0}
            onClick={() => navigate('/app/ecommerce')}
            onKeyDown={(e) => e.key === 'Enter' && navigate('/app/ecommerce')}
            className="lx-card rounded-2xl overflow-hidden cursor-pointer group"
          >
            <div className="h-44 overflow-hidden relative">
              <img
                src="/showcase/ecom-coffee.jpg"
                alt="带货视频拉片"
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <span className="lx-glass-badge absolute top-3 left-3 px-2.5 py-0.5 rounded-full text-[11px]">
                带货洞察
              </span>
            </div>
            <div className="p-4 flex items-center justify-between">
              <div>
                <div className="font-semibold text-sm">带货视频拉片</div>
                <div className="text-xs lx-muted mt-0.5">前3秒钩子拆解</div>
              </div>
              <span className="text-xs lx-pill px-2.5 py-1 rounded-full">→</span>
            </div>
          </div>

          <div className="lx-card rounded-2xl overflow-hidden group flex flex-col">
            <div
              role="button"
              tabIndex={0}
              onClick={launchSceneGen}
              onKeyDown={(e) => e.key === 'Enter' && launchSceneGen()}
              className="h-44 overflow-hidden relative cursor-pointer"
            >
              <img
                src="/showcase/ecom-skincare.jpg"
                alt="白底换景与图片逆向"
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <span className="lx-glass-badge absolute top-3 left-3 px-2.5 py-0.5 rounded-full text-[11px]">
                商品视觉
              </span>
            </div>
            <div className="p-4 flex items-center justify-between gap-2">
              <div
                role="button"
                tabIndex={0}
                onClick={launchSceneGen}
                onKeyDown={(e) => e.key === 'Enter' && launchSceneGen()}
                className="cursor-pointer"
              >
                <div className="font-semibold text-sm">白底换景 & 逆向</div>
                <div className="text-xs lx-muted mt-0.5">高点击主图生成</div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => navigate('/app/image')}
                  className="text-xs lx-pill px-2.5 py-1 rounded-full cursor-pointer"
                >
                  图片逆向
                </button>
                <button
                  type="button"
                  onClick={launchSceneGen}
                  className="text-xs lx-pill px-2.5 py-1 rounded-full cursor-pointer"
                >
                  换景 →
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Matrix & Copywriting & Audio Tools */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => navigate('/app/video-batch')}
            className="lx-card rounded-2xl p-4 text-left flex items-center justify-between cursor-pointer"
          >
            <div>
              <div className="font-semibold text-sm">批量视频矩阵</div>
              <div className="text-xs lx-muted mt-0.5">多条并发跑量测款</div>
            </div>
            <span className="text-xs lx-pill px-2.5 py-1 rounded-full shrink-0">→</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('/app/copywriting')}
            className="lx-card rounded-2xl p-4 text-left flex items-center justify-between cursor-pointer"
          >
            <div>
              <div className="font-semibold text-sm">TikTok / Amazon 文案</div>
              <div className="text-xs lx-muted mt-0.5">五点描述与带货脚本</div>
            </div>
            <span className="text-xs lx-pill px-2.5 py-1 rounded-full shrink-0">→</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('/app/tts')}
            className="lx-card rounded-2xl p-4 text-left flex items-center justify-between cursor-pointer"
          >
            <div>
              <div className="font-semibold text-sm">克隆口播配音</div>
              <div className="text-xs lx-muted mt-0.5">多语种带货语音合成</div>
            </div>
            <span className="text-xs lx-pill px-2.5 py-1 rounded-full shrink-0">→</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('/app/account')}
            className="lx-card rounded-2xl p-4 text-left flex items-center justify-between cursor-pointer"
          >
            <div>
              <div className="font-semibold text-sm">竞品账号诊断</div>
              <div className="text-xs lx-muted mt-0.5">爆款选题与增长拆解</div>
            </div>
            <span className="text-xs lx-pill px-2.5 py-1 rounded-full shrink-0">→</span>
          </button>
        </div>
      </div>
    </div>
  );
}
