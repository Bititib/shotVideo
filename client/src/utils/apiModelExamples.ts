import { HUSS_MJ_MODEL } from '../../../shared/hussMidjourney';
import type { DeveloperEndpoint, DeveloperModel, DeveloperModelPricing } from '../../../shared/developerModels';

export function formatModelPrice(price: DeveloperModelPricing | null): string {
  if (!price) return '价格未配置';
  const amount = (value: number) => `¥${Number(value.toFixed(6))}`;
  if (price.billing_type === 'per_token') return `输入 ${amount(price.unit_price)} / 输出 ${amount(price.output_unit_price)} · 百万 Token`;
  const unit = { per_call: '次', per_second: '秒', per_character: '字符' }[price.billing_type];
  return `${amount(price.unit_price)} / ${unit}`;
}

// POSIX shell quoting also handles administrator names containing apostrophes.
const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\"'\"'") + "'";
export function modelExample(model: DeveloperModel, endpoint: DeveloperEndpoint, origin: string, language: 'curl' | 'python'): string {
  const url = `${origin}${endpoint}`;
  const limits = model.limits;
  const payload: Record<string, unknown> = { model: model.id };
  if (endpoint === '/v1/chat/completions') payload.messages = [{ role: 'user', content: '你好，请介绍一下自己。' }];
  else if (endpoint === '/v1/responses') Object.assign(payload, { input: '你好，请介绍一下自己。', reasoning: { effort: 'low' }, max_output_tokens: 1024, store: false });
  else payload.prompt = '温暖晨光中的山谷，电影质感';
  if (endpoint === '/v1/music') Object.assign(payload,{prompt:'温暖的民谣，木吉他，舒缓的节奏',mode:'song',client_request_id:'replace-with-a-unique-request-id'});
  if (endpoint === '/v1/videos') {
    if (limits) {
      payload.seconds = limits.defaultSeconds ?? (limits.duration.mode === 'options' ? limits.duration.values[0] : limits.duration.min);
      if (limits.resolutions[0]) payload.resolution = limits.resolutions[0];
      if (limits.ratios[0]) payload.ratio = limits.ratios[0];
      if (limits.minImages) payload.image_urls = Array.from({ length: limits.minImages }, (_, index) => `https://example.com/reference-${index + 1}.png`);
    }
    if (model.canonicalId === 'veo-omni-flash-video-edit') {
      payload.seconds = 10; payload.ratio = '16:9'; payload.video_url = 'https://example.com/input.mp4';
    }
  }
  if (endpoint.startsWith('/v1/images/')) {
    payload.n = 1;
    if (limits?.resolutions[0]) payload.output_resolution = limits.resolutions[0];
    if (limits?.ratios[0]) payload.aspect_ratio = limits.ratios[0];
    if (limits?.qualities[0]) payload.quality = limits.qualities[0];
    if (endpoint === '/v1/images/generations' && limits?.minImages) payload.image_urls = Array.from({ length: limits.minImages }, (_, index) => `https://example.com/reference-${index + 1}.png`);
  }
  if (model.id === HUSS_MJ_MODEL && endpoint.startsWith('/v1/images/')) { payload.stylize = '250'; payload.style = 'raw'; }
  if (endpoint === '/v1/images/edits') {
    if (language === 'curl') return [`curl ${shellQuote(url)} \\`, '  -H "Authorization: Bearer sk-YOUR_API_KEY" \\',
      ...Object.entries(payload).map(([key, value]) => `  --form-string ${shellQuote(`${key}=${value}`)} \\`), '  -F "image=@/path/to/reference.png"'].join('\n');
    return `import requests\n\nwith open("/path/to/reference.png", "rb") as image:\n    response = requests.post(\n        ${JSON.stringify(url)},\n        headers={"Authorization": "Bearer sk-YOUR_API_KEY"},\n        data=${JSON.stringify(payload)},\n        files={"image": ("reference.png", image, "image/png")},\n        timeout=180,\n    )\nresponse.raise_for_status()\nprint(response.json())`;
  }
  const json = JSON.stringify(payload, null, 2);
  const video = endpoint === '/v1/videos';
  const poll = endpoint==='/v1/music' ? '\n# 每个新作品使用唯一 client_request_id；断线重试保留原编号与原参数。断线先用同一 Key GET /v1/music/by-request/{client_request_id}，或按返回 id 查询 GET /v1/music/{id}。逐首读取 results[].result_url 下载。' : model.id === HUSS_MJ_MODEL ? '\n# 返回 202 时保存 task_id，使用同一 Key GET /v1/images/tasks/{task_id}；完成后读取全部 data[]。不要自动重发图片 POST。' : video ? '\n# 无需额外请求头：同一 Key、相同参数和素材自动复用进行中或待核实任务，成功后保护10分钟（缺少完成时间时从首次核实成功计时）。\n# 明确失败退款后或成功保护期结束后，再次 POST 会新建并独立计费。保存 task_id，通过 GET /v1/videos/{task_id} 查询最新状态。\n# 可选：需要长期安全重试时发送 Idempotency-Key，同一任务复用原键和原参数，勿换键重试未知任务。' : '';
  if (language === 'curl') return `curl ${shellQuote(url)} \\\n  -H "Authorization: Bearer sk-YOUR_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d ${shellQuote(json)}${poll}`;
  return `import requests\n\nresponse = requests.post(\n    ${JSON.stringify(url)},\n    headers={"Authorization": "Bearer sk-YOUR_API_KEY"},\n    json=${json},\n    timeout=180,\n)\nresponse.raise_for_status()\nprint(response.json())${poll}`;
}
