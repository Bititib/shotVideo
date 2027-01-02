import React, { useState } from 'react';
import { Terminal, Copy, Check, FileText, Globe, Key, User, Play, Image as ImageIcon, Video, HelpCircle, Code, ShieldCheck } from 'lucide-react';

interface Parameter {
  name: string;
  type: string;
  required: boolean;
  defaultVal?: string;
  description: string;
}

interface EndpointDoc {
  id: string;
  title: string;
  method: 'GET' | 'POST';
  path: string;
  description: string;
  parameters: Parameter[];
  curlExample: string;
  pythonExample: string;
  responseExample: string;
}


function musicUploadExample(baseUrl:string,operation:'upload'|'voice',filename:string) {
  return `import json, time, requests
base = "__BASE__"
headers = {"Authorization": "Bearer sk-YOUR_API_KEY"}
# 每个新操作使用新编号。断线或恢复时保留原编号和原 API Key。
request_id = "__OP__-unique-001"
options = {"operation": "__OP__", "model": "suno-v6",
           "client_request_id": request_id, "__CONFIRM__": True}
task = None
try:
    with open("__FILE__", "rb") as audio:
        r = requests.post(base + "/v1/music/__RESOURCE__", headers=headers,
                          files={"file": audio}, data={"options": json.dumps(options)}, timeout=60)
    r.raise_for_status()
    task = r.json()
except (requests.Timeout, requests.ConnectionError):
    pass  # 按原编号查回本站已收到的订单
deadline = time.monotonic() + 900
recovered = False
while time.monotonic() < deadline:
    if task and task["status"] == "completed":
        print(task["__RESULT__"])
        break
    if task:
        print(task["id"], task["status"], task.get("stage"), task.get("error"), task.get("recovery_hint"))
        delay = task.get("poll_after_seconds")
        if delay is None:
            if not task.get("can_recover") or recovered:
                raise RuntimeError(json.dumps(task, ensure_ascii=False))
            time.sleep(task.get("recovery_after_seconds") or 0)
            try:
                r = requests.post(base + task["recovery_url"], headers=headers, json={}, timeout=30)
            except (requests.Timeout, requests.ConnectionError):
                recovered = True  # 恢复可能已经受理，继续查询原订单
            else:
                if r.status_code == 429:
                    time.sleep(int(r.headers.get("Retry-After", "8")))
                else:
                    r.raise_for_status()
                    task = r.json()
                    recovered = True
                    continue
        else:
            time.sleep(delay)
    url = base + (task["status_url"] if task else "/v1/music/by-request/" + request_id)
    try:
        r = requests.get(url, headers=headers, timeout=30)
    except (requests.Timeout, requests.ConnectionError):
        time.sleep(8)
        continue
    if r.status_code == 404 and task is None:
        time.sleep(8)
        continue
    if r.status_code >= 500:
        time.sleep(8)
        continue
    r.raise_for_status()
    task = r.json()
else:
    raise TimeoutError("保留原请求编号继续查询：" + request_id)`
    .replace('__BASE__',baseUrl.replace(/\/v1$/, ''))
    .replaceAll('__OP__',operation)
    .replace('__CONFIRM__',operation==='upload'?'rights_confirmed':'self_voice_confirmed')
    .replace('__FILE__',filename)
    .replace('__RESOURCE__',operation==='upload'?'assets':'voices')
    .replace('__RESULT__',operation==='upload'?'asset_id':'voice_id');
}

export default function DocsPage({ embedded = false }: { embedded?: boolean }) {
  const [activeTab, setActiveTab] = useState<string>('getting-started');
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [langTab, setLangTab] = useState<'curl' | 'python'>('curl');

  const triggerCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedText(label);
    setTimeout(() => setCopiedText(null), 2000);
  };

  const getBaseUrl = () => {
    return `${window.location.protocol}//${window.location.host}/v1`;
  };

  const imageSpecificationParameters: Parameter[] = [
    { name: 'resolution', type: 'string', required: false, description: '统一规格模型的清晰度，例如 1K。可选档位见模型详情。省略时取模型配置的首档，Image2Pro 指定下列方形尺寸时按尺寸选档。本站优先按该档售价计费，未配置分档价时使用基础价。' },
    { name: 'aspect_ratio', type: 'string', required: false, description: '画面宽高比，例如 1:1 或 3:4。请从模型详情的可选比例中选择。' },
    { name: 'size', type: 'string', required: false, description: '输出像素尺寸。Image2Pro 将 1024x1024、2048x2048、4096x4096 分别对应到 1K、2K、4K。型号须开放该档，同时传入的分辨率须匹配。其他尺寸请显式指定 resolution。' },
  ];
  const endpoints: EndpointDoc[] = [
    {
      id:'music',title:'音乐生成与翻唱',method:'POST',path:'/v1/music',
      description:'查询 GET /v1/music/models 获取可用操作和售价。返回 202 后用同一 API Key 查询 GET /v1/music/{id}，从 results[] 逐首读取状态和 MP3 地址。断线时先查 GET /v1/music/by-request/{client_request_id}。重复提交须保留原编号和参数。',
      parameters:[
        {name:'model',type:'string',required:true,description:'音乐模型目录中的 ID'},
        {name:'operation',type:'string',required:false,defaultVal:'generate',description:'generate 生成、cover 普通翻唱、sing 音色唱新歌、voice_cover 音色翻唱'},
        {name:'client_request_id',type:'string',required:true,description:'8–64 位字母、数字、下划线或连字符。同一请求始终复用'},
        {name:'prompt',type:'string',required:false,description:'灵感模式描述，最多 3000 UTF-16 码元'},
        {name:'custom',type:'boolean',required:false,description:'generate 或 cover 使用专业模式。用 tags 与 lyrics 描述，不同时提交 prompt'},
        {name:'lyrics',type:'string',required:false,description:'歌词，最多 5000 UTF-16 码元'},
        {name:'mode',type:'string',required:false,defaultVal:'song',description:'generate、cover 支持 song 或 instrumental。纯音乐请留空歌词与人声'},
        {name:'tags',type:'string[]',required:false,description:'专业模式风格，拼接后最多 1000 UTF-16 码元'},
        {name:'asset_id',type:'string',required:false,description:'翻唱须提供本站已就绪的歌曲素材 ID'},
        {name:'voice_id',type:'string',required:false,description:'sing 与 voice_cover 须提供本站已就绪的本人音色 ID'},
        {name:'max_mode',type:'boolean',required:false,description:'生成价翻倍'},
        {name:'expected_cost',type:'number',required:false,description:'确认的本站售价。若价格变更，返回冲突'},
      ],
      curlExample:'curl -X POST "'+getBaseUrl()+'/music" -H "Authorization: Bearer sk-YOUR_API_KEY" -H "Content-Type: application/json" -d \'{"model":"YOUR_MUSIC_MODEL","prompt":"温暖的民谣","client_request_id":"unique-request-001"}\'',
      pythonExample:'import requests, uuid\nheaders = {"Authorization": "Bearer sk-YOUR_API_KEY"}\nbody = {"model": "YOUR_MUSIC_MODEL", "prompt": "温暖的民谣", "client_request_id": str(uuid.uuid4())}\n# 网络重试复用 body，不要重新生成编号\nr = requests.post("'+getBaseUrl()+'/music", headers=headers, json=body, timeout=180)\nr.raise_for_status()\nprint(r.json())',
      responseExample:JSON.stringify({id:'local-task-uuid',model:'YOUR_MUSIC_MODEL',status:'processing',progress:0,result_url:null,results:[],cost:2,error:null},null,2),
    },
    {
      id:'music-assets',title:'上传歌曲素材',method:'POST',path:'/v1/music/assets',
      description:'multipart 上传 file 与 JSON 字符串 options。upload 免费，enhanced_upload 强化上传须传 expected_cost。202 表示本站已接收，按 status_url 和 poll_after_seconds 查询至 completed 后取 asset_id。error 保留具体原因。recovery_mode=receipt_required 表示普通上传缺少原成功回执，需管理员核实回填；继续按原订单查询，不重复上传。全程使用同一 API Key。',
      parameters:[
        {name:'file',type:'file',required:true,description:'可解码音乐文件，最大 40 MB'},
        {name:'options',type:'string',required:true,description:'JSON，包含 operation、model、client_request_id、rights_confirmed=true，可填 title'},
      ],
      curlExample:'curl "'+getBaseUrl()+'/music/assets" -H "Authorization: Bearer sk-YOUR_API_KEY" -F "file=@song.wav" -F \'options={"operation":"upload","model":"suno-v6","client_request_id":"upload-unique-001","rights_confirmed":true}\'',
      pythonExample:musicUploadExample(getBaseUrl(),'upload','song.wav'),
      responseExample:JSON.stringify({id:'operation-id',client_request_id:'upload-unique-001',operation:'upload',status:'processing',stage:'queued',status_url:'/v1/music/operation-id',poll_after_seconds:8,can_recover:false,recovery_url:null,error:null,error_code:null,cost:0,results:[]},null,2),
    },
    {
      id:'music-voices',title:'创建本人演唱音色',method:'POST',path:'/v1/music/voices',
      description:'multipart 上传本人样本，voice 免费，enhanced_voice 强化克隆须传 rights_confirmed 与 expected_cost。202 后用同一 API Key 查询 status_url，completed 后取本站 voice_id。普通音色 can_recover=true 时可 POST recovery_url 恢复，服务器先查原请求对应的音色。已有素材支持 voice_from_clip。GET /v1/music/voices 查看音色。',
      parameters:[
        {name:'file',type:'file',required:false,description:'本人声音文件，至少 6 秒，最大 10 MB。从已有素材创建时省略'},
        {name:'options',type:'string',required:false,description:'文件上传用 JSON 字符串，包含 operation、model、client_request_id、self_voice_confirmed=true'},
      ],
      curlExample:'curl "'+getBaseUrl()+'/music/voices" -H "Authorization: Bearer sk-YOUR_API_KEY" -F "file=@my-voice.wav" -F \'options={"operation":"voice","model":"suno-v6","client_request_id":"voice-unique-001","self_voice_confirmed":true}\'',
      pythonExample:musicUploadExample(getBaseUrl(),'voice','my-voice.wav'),
      responseExample:JSON.stringify({id:'operation-id',operation:'voice',status:'processing',stage:'queued',status_url:'/v1/music/operation-id',poll_after_seconds:8,can_recover:false,error:null,cost:0,results:[]},null,2),
    },
    {
      id:'music-recovery',title:'恢复原上传或本人音色订单',method:'POST',path:'/v1/music/{id}/recover',
      description:'使用原 API Key，仅查询免费本人音色原回执，不重传文件或重新创建。先 GET /v1/music/{id}，有 poll_after_seconds 时继续查询；can_recover=true 时等待 recovery_after_seconds，再发送空对象。返回 202 后继续查询原订单，已完成返回 200。普通上传缺回执时返回 recovery_mode=receipt_required，需管理员核实原成功回执并回填，空对象恢复返回 409。429 按 Retry-After 等待。强化操作和付费生成按原任务处理。',
      parameters:[],
      curlExample:'curl "'+getBaseUrl()+'/music/ORIGINAL_ORDER_ID/recover" -H "Authorization: Bearer sk-YOUR_API_KEY" -H "Content-Type: application/json" -d \'{}\'',
      pythonExample:'import requests\nr = requests.post("'+getBaseUrl()+'/music/ORIGINAL_ORDER_ID/recover", headers={"Authorization": "Bearer sk-YOUR_API_KEY"}, json={}, timeout=30)\nr.raise_for_status()\nprint(r.json())\n# 使用上传示例的轮询流程继续查询 status_url',
      responseExample:JSON.stringify({id:'original-order-id',operation:'voice',status:'processing',stage:'submitting',status_url:'/v1/music/original-order-id',poll_after_seconds:8,can_recover:false,cost:0},null,2),
    },
    {
      id: 'models',
      title: '获取可用模型列表',
      method: 'GET',
      path: '/v1/models',
      description: '访客可在本站“模型列表”查看公开型号、规格和示例，登录后可查看标准价格。本接口返回当前 API Key 有权调用的模型列表。实际调用时请使用本接口返回的模型 ID。返回结构兼容 OpenAI 模型列表格式。',
      parameters: [],
      curlExample: `curl -X GET "${getBaseUrl()}/models" \\
  -H "Authorization: Bearer sk-你的令牌Key"`,
      pythonExample: `from openai import OpenAI

client = OpenAI(
    api_key="sk-你的令牌Key",
    base_url="${getBaseUrl()}"
)

models = client.models.list()
for model in models:
    print(model.id)`,
      responseExample: `{
  "object": "list",
  "data": [
    {
      "id": "gpt-image-2",
      "object": "model",
      "created": 1783309000,
      "owned_by": "system"
    },
    {
      "id": "sd2.5",
      "object": "model",
      "created": 1783309000,
      "owned_by": "system"
    }
  ]
}`
    },
    {
      id: 'pricing',
      title: '获取可用模型价格',
      method: 'GET',
      path: '/v1/pricing',
      description: '获取当前 API Key 可调用且已配置计费规则的模型价格。列表与 /v1/models 使用相同的渠道状态和 Token 模型白名单过滤规则；也可以调用 /v1/pricing/{model_id} 查询单个模型。',
      parameters: [],
      curlExample: `curl -X GET "${getBaseUrl()}/pricing" \\
  -H "Authorization: Bearer sk-你的令牌Key"`,
      pythonExample: `import requests

response = requests.get(
    "${getBaseUrl()}/pricing",
    headers={"Authorization": "Bearer sk-你的令牌Key"}
)
response.raise_for_status()
for item in response.json()["data"]:
    print(item["model"], item["unit_price"], item["unit"])`,
      responseExample: `{
  "object": "list",
  "currency": "CNY",
  "data": [
    {
      "model": "sd2.5",
      "display_name": "Seedance 2.5 (sd2.5)",
      "capabilities": ["video"],
      "currency": "CNY",
      "billing_type": "per_call",
      "unit": "request",
      "unit_price": 3.5,
      "output_unit_price": 0,
      "resolution_prices": {},
      "matched_pattern": "sd2.5",
      "inherited": false
    }
  ]
}`
    },
    {
      id: 'chat',
      title: '智能对话补全 (Chat Completions)',
      method: 'POST',
      path: '/v1/chat/completions',
      description: '提供 OpenAI Chat Completions 兼容转发。仅当 /v1/models 返回可用于对话的模型时才可调用；当前没有对话模型时，请勿使用本接口。流式与非流式响应由上游模型能力决定。',
      parameters: [
        { name: 'model', type: 'string', required: true, description: '从 GET /v1/models 实时获取的对话模型 ID' },
        { name: 'messages', type: 'array', required: true, description: '对话上下文消息数组，格式如 [{"role": "user", "content": "你好"}]' },
        { name: 'stream', type: 'boolean', required: false, defaultVal: 'false', description: '是否使用流式传输。如果为 true，将采用 text/event-stream 协议持续推送生成片段' },
        { name: 'reasoning_effort', type: 'string', required: false, description: '透传给上游的推理强度；可选值与目标模型能力保持一致' }
      ],
      curlExample: `curl -X POST "${getBaseUrl()}/chat/completions" \\
  -H "Authorization: Bearer sk-你的令牌Key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "YOUR_CHAT_MODEL_ID",
    "messages": [{"role": "user", "content": "用一句话解释相对论"}],
    "stream": false
  }'`,
      pythonExample: `from openai import OpenAI

client = OpenAI(
    api_key="sk-你的令牌Key",
    base_url="${getBaseUrl()}"
)

response = client.chat.completions.create(
    model="YOUR_CHAT_MODEL_ID",
    messages=[{"role": "user", "content": "用一句话解释相对论"}],
    stream=False
)
print(response.choices[0].message.content)`,
      responseExample: `{
  "id": "chatcmpl-xxxxx",
  "object": "chat.completion",
  "created": 1783309100,
  "model": "YOUR_CHAT_MODEL_ID",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "相对论是由爱因斯坦提出的物理理论，它认为时间和空间是相对且互相关联的，在大质量物体周围会发生弯曲。"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 15,
    "completion_tokens": 42,
    "total_tokens": 57
  }
}`
    },
    {
      id: 'responses',
      title: '原生 Responses 接口 (Responses API)',
      method: 'POST',
      path: '/v1/responses',
      description: '提供 OpenAI Responses 原生协议转发（如 gpt-6.3-astra 等支持 Responses 的文本/视觉模型）。支持 JSON 与 SSE 流式响应，推理强度通过 reasoning.effort 传递；省略 reasoning 时由上游默认处理。',
      parameters: [
        { name: 'model', type: 'string', required: true, description: '从 GET /v1/models 获取且支持 /v1/responses 的模型 ID（例如 gpt-6.3-astra）' },
        { name: 'input', type: 'string | array', required: true, description: '输入文本字符串或结构化消息数组（支持多轮与视觉输入）' },
        { name: 'reasoning', type: 'object', required: false, description: '推理配置，例如 {"effort":"low"}；gpt-6.3-astra 支持 low / medium / high / xhigh / max，省略则使用上游默认强度' },
        { name: 'max_output_tokens', type: 'integer', required: false, description: '最大输出 Token 数（gpt-6.3-astra 最高支持 128000）' },
        { name: 'stream', type: 'boolean', required: false, defaultVal: 'false', description: '是否启用 SSE 流式推送（response.output_text.delta / response.completed 等事件）' },
        { name: 'store', type: 'boolean', required: false, description: '是否由上游持久化本次响应记录（建议传 false）' }
      ],
      curlExample: `curl -X POST "${getBaseUrl()}/responses" \\
  -H "Authorization: Bearer sk-你的令牌Key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-6.3-astra",
    "input": "用一句话解释相对论",
    "reasoning": {"effort": "low"},
    "max_output_tokens": 1024,
    "store": false
  }'`,
      pythonExample: `from openai import OpenAI

client = OpenAI(
    api_key="sk-你的令牌Key",
    base_url="${getBaseUrl()}"
)

response = client.responses.create(
    model="gpt-6.3-astra",
    input="用一句话解释相对论",
    reasoning={"effort": "low"},
    max_output_tokens=1024,
    store=False
)
print(response.output_text)`,
      responseExample: `{
  "id": "resp_xxxxx",
  "object": "response",
  "status": "completed",
  "model": "gpt-6.3-astra",
  "output": [
    {
      "type": "message",
      "role": "assistant",
      "content": [{"type": "output_text", "text": "相对论揭示了时空会随物质与能量分布而弯曲。"}]
    }
  ],
  "usage": {
    "input_tokens": 15,
    "output_tokens": 42,
    "total_tokens": 57
  }
}`
    },
    {
      id: 'image-gen',
      title: '文生图 (Text to Image)',
      method: 'POST',
      path: '/v1/images/generations',
      description: '以下示例使用支持 1K、1:1 的统一规格图片模型。请从模型详情复制本站 API 模型 ID，并按需替换档位和比例。',
      parameters: [
        { name: 'model', type: 'string', required: true, description: '模型详情中的本站 API 模型 ID' },
        { name: 'prompt', type: 'string', required: true, description: '生图提示词，用于精细刻画生成画面' },
        ...imageSpecificationParameters,
        { name: 'n', type: 'integer', required: false, defaultVal: '1', description: '输出张数，上限见模型详情。' },
        { name: 'quality', type: 'string', required: false, description: '仅在型号支持时填写。Image2Pro 请省略此字段。' },
        { name: 'output_format', type: 'string', required: false, description: '仅在型号支持时填写。Image2Pro 请省略此字段。' }
      ],
      curlExample: `curl -X POST "${getBaseUrl()}/images/generations" \\
  -H "Authorization: Bearer sk-你的令牌Key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "YOUR_IMAGE_MODEL",
    "prompt": "一只现代极简主义设计水杯, 3D 渲染, 白色背景",
    "resolution": "1K",
    "aspect_ratio": "1:1",
    "n": 1
  }'`,
      pythonExample: `from openai import OpenAI

client = OpenAI(
    api_key="sk-你的令牌Key",
    base_url="${getBaseUrl()}"
)

response = client.images.generate(
    model="YOUR_IMAGE_MODEL",
    prompt="一只现代极简主义设计水杯, 3D 渲染, 白色背景",
    extra_body={"resolution": "1K", "aspect_ratio": "1:1"},
    n=1
)
print(response.data[0].url)`,
      responseExample: `{
  "created": 1783309200,
  "data": [
    {
      "url": "https://grokai.zhubo.asia/v1/files/image/img_xxxx.webp"
    }
  ]
}`
    },
    {
      id: 'image-edit',
      title: '图生图与编辑 (Image Edit)',
      method: 'POST',
      path: '/v1/images/edits',
      description: '使用 multipart/form-data 上传参考图。以下示例使用支持图生图、1K 和 1:1 的型号。请替换为本站模型 ID。',
      parameters: [
        { name: 'model', type: 'string', required: true, description: '支持图片编辑的模型 ID；请以 GET /v1/models 返回结果和模型能力为准' },
        { name: 'prompt', type: 'string', required: true, description: '图像改写/编辑修改描述词' },
        { name: 'image', type: 'file', required: true, description: '参考图文件，多文件可重复使用 image[]。统一规格模型的数量范围见模型详情。' },
        ...imageSpecificationParameters
      ],
      curlExample: `curl -X POST "${getBaseUrl()}/images/edits" \\
  -H "Authorization: Bearer sk-你的令牌Key" \\
  -F "model=YOUR_IMAGE_MODEL" \\
  -F "prompt=将图片中的背景替换为繁华霓虹都市" \\
  -F "resolution=1K" \\
  -F "aspect_ratio=1:1" \\
  -F "image=@/local/path/to/origin.png;type=image/png"`,
      pythonExample: `# 使用 requests 发送 multipart/form-data
import requests

url = "${getBaseUrl()}/images/edits"
headers = {"Authorization": "Bearer sk-你的令牌Key"}
data = {
    "model": "YOUR_IMAGE_MODEL",
    "resolution": "1K",
    "aspect_ratio": "1:1",
    "prompt": "将图片中的背景替换为繁华霓虹都市"
}

with open("origin.png", "rb") as image:
    files = {"image": ("origin.png", image, "image/png")}
    resp = requests.post(url, headers=headers, data=data, files=files, timeout=300)
resp.raise_for_status()
print(resp.json()["data"][0]["url"])`,
      responseExample: `{
  "created": 1783309300,
  "data": [
    {
      "url": "https://grokai.zhubo.asia/v1/files/image/img_edit_xxxx.png"
    }
  ]
}`
    },
    {
      id: 'unified-video',
      title: '统一视频任务创建 (Unified Video Entry)',
      method: 'POST',
      path: '/v1/videos',
      description: '统一视频生成入口。无需 Idempotency-Key：同一 API Key、相同参数和素材的并发提交或超时重试，自动复用正在准备、排队、生成或待核实的原任务，不重复生成和预扣；成功后保留10分钟重试保护，历史任务缺少完成时间时从首次核实成功计时。明确失败且退款完成后可以新建。保护期内同内容会合并，成功保护期结束或参数/素材变化后则新建并独立计费。保存 task_id，通过 GET 查询最新状态。需要长期安全重试时，可选传入 Idempotency-Key 并始终复用原键和原参数，同键不同参数返回409。三个提交地址共享去重记录；历史任务仍按原 ID 查询和恢复。',
      parameters: [
        { name: 'Idempotency-Key', type: 'header', required: false, description: '可选的持久重试标识，1–200个可见 ASCII 字符。不传也自动保护进行中、待核实及成功后10分钟内的同内容任务；传入时同键同参数长期复用原任务。仅主动另建任务才使用新键，勿换键重试未知任务。' },
        { name: 'model', type: 'string', required: true, description: '从 GET /v1/models 获取的视频模型 ID；当前示例：seedance_v2.5、wan3.0th、veo-3-1' },
        { name: 'prompt', type: 'string', required: true, description: '视频画面的文字描述词' },
        { name: 'seconds', type: 'integer', required: false, defaultVal: '6', description: '视频时长（秒），支持别名 duration' },
        { name: 'ratio', type: 'string', required: false, defaultVal: '16:9', description: '画面比例：16:9 / 9:16 / 1:1 / 4:3 / 3:4，支持别名 aspect_ratio' },
        { name: 'resolution', type: 'string', required: false, defaultVal: '720p', description: '分辨率：480p / 720p / 1080p，支持别名 resolution_name' },
        { name: 'image_urls', type: 'array', required: false, description: '公网参考图 URL 数组，支持别名 images 或 image_refs' },
        { name: 'video_urls', type: 'array', required: false, description: '公网参考视频 URL 数组，支持别名 videos；单视频编辑也支持 video_url' },
        { name: 'audio_urls', type: 'array', required: false, description: '公网参考音频 URL 数组，支持别名 audios' }
      ],
      curlExample: `curl -X POST "${getBaseUrl()}/videos" \\
  -H "Authorization: Bearer sk-你的令牌Key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "seedance_v2.5",
    "prompt": "电影感的雨夜街巷打斗，动作清楚连贯，镜头稳定",
    "seconds": 10,
    "ratio": "9:16",
    "resolution": "720p",
    "image_urls": ["https://cdn.example.com/character.jpg"]
  }'`,
      pythonExample: `import requests

url = "${getBaseUrl()}/videos"
headers = {
    "Authorization": "Bearer sk-你的令牌Key",
    "Content-Type": "application/json"
}
payload = {
    "model": "seedance_v2.5",
    "prompt": "电影感的雨夜街巷打斗，动作清楚连贯，镜头稳定",
    "seconds": 10,
    "ratio": "9:16",
    "resolution": "720p",
    "image_urls": ["https://cdn.example.com/character.jpg"]
}

resp = requests.post(url, headers=headers, json=payload)
print(resp.json())
# {"id": "task_123", "task_id": "task_123", "status": "queued", ...}`,
      responseExample: `{
  "id": "task_123",
  "task_id": "task_123",
  "object": "video",
  "model": "seedance_v2.5",
  "status": "queued",
  "progress": 0,
  "status_url": "${getBaseUrl()}/videos/task_123",
  "retry_after": 5
}`
    },
    {
      id: 'video-poll',
      title: '统一视频任务轮询与查询',
      method: 'GET',
      path: '/v1/videos/{task_id}',
      description: '使用 status_url（或 task_id）持续轮询。任务 ID 是不透明字符串（新请求可返回 task_req_ 开头的 ID），请原样保存，不要截取数字或替换前缀。queued / processing 期间只返回状态查询地址，completed 后返回 url / result_url。failed 时返回失败原因及退款凭证。有效但额度已用完的 API Key 仍可查询原任务；新任务仍检查余额。',
      parameters: [
        { name: 'task_id', type: 'path_param', required: true, description: '创建任务时返回的任务 ID（如 task_123）' }
      ],
      curlExample: `# 1. 轮询视频生成状态：
curl "${getBaseUrl()}/videos/task_123" \\
  -H "Authorization: Bearer sk-你的令牌Key"

# 2. 使用状态响应中的完整签名 URL 直接下载，无需暴露 API Key：
curl -o final.mp4 "状态响应返回的完整 url"`,
      pythonExample: `import time
import requests

headers = {"Authorization": "Bearer sk-你的令牌Key"}
task_id = "task_123"

# 轮询状态
while True:
    res = requests.get(f"${getBaseUrl()}/videos/{task_id}", headers=headers).json()
    status = res.get("status")
    if status == "queued":
        print(f"排队位置: {res.get('queue_position')} | 运行: {res.get('queue_running')}/{res.get('queue_limit')}")
    else:
        print(f"进度: {res.get('progress', 0)}% | 状态: {status}")
    if status == "completed":
        print(f"✅ 生成成功! 下载地址: {res.get('url')}")
        break
    elif status == "failed":
        print(f"❌ 失败: {res.get('error_message') or res.get('error') or '未返回失败原因'}")
        print(f"退款状态: {res.get('billing_status', 'unknown')} | 金额: {res.get('refund_amount', 0)}")
        break
    time.sleep(5)`,
      responseExample: `{
  "id": "task_123",
  "task_id": "task_123",
  "object": "video",
  "model": "seedance_v2.5",
  "status": "completed",
  "progress": 100,
  "url": "${getBaseUrl()}/videos/task_123/content?expires=1788000000&signature=...",
  "result_url": "${getBaseUrl()}/videos/task_123/content?expires=1788000000&signature=..."
}`
    },
    {
      id: 'billing-balance',
      title: '查询账户与 Token 余额',
      method: 'GET',
      path: '/v1/billing/balance',
      description: '查询当前 API Key 的额度。如果是无限级系统 Token，将回退计算并返回所绑定用户（或所属企业组织）的实时统一余额。',
      parameters: [],
      curlExample: `curl "${getBaseUrl()}/billing/balance" \\
  -H "Authorization: Bearer sk-你的令牌Key"`,
      pythonExample: `import requests

url = "${getBaseUrl()}/billing/balance"
headers = {"Authorization": "Bearer sk-你的令牌Key"}

resp = requests.get(url, headers=headers)
data = resp.json()
print(f"当前账户可用余额: ¥{data['balance']} 元 (已消费 ¥{data['total_charged']} 元)")`,
      responseExample: `{
  "billing": true,
  "key_name": "营销系统API对接Token",
  "balance": 4820.64,
  "total_charged": 179.36,
  "status": "active",
  "group": "default",
  "is_admin": false
}`
    },
    {
      id: 'billing-usage',
      title: '查询 API 调用明细',
      method: 'GET',
      path: '/v1/billing/usage',
      description: '按当前 API Key 隔离查询调用记录、Token 用量和费用汇总。时间筛选参数使用毫秒时间戳。',
      parameters: [
        { name: 'page', type: 'integer', required: false, defaultVal: '1', description: '页码，从 1 开始' },
        { name: 'page_size', type: 'integer', required: false, defaultVal: '50', description: '每页数量，范围 1~100' },
        { name: 'start_time', type: 'integer', required: false, description: '开始时间，Unix 毫秒时间戳' },
        { name: 'end_time', type: 'integer', required: false, description: '结束时间，Unix 毫秒时间戳' }
      ],
      curlExample: `curl "${getBaseUrl()}/billing/usage?page=1&page_size=20" \\
  -H "Authorization: Bearer sk-你的令牌Key"`,
      pythonExample: `import requests

url = "${getBaseUrl()}/billing/usage"
headers = {"Authorization": "Bearer sk-你的令牌Key"}
resp = requests.get(url, headers=headers, params={"page": 1, "page_size": 20})
print(resp.json())`,
      responseExample: `{
  "balance": 4820.64,
  "summary": {
    "total_requests": 42,
    "total_prompt_tokens": 12500,
    "total_completion_tokens": 8300,
    "total_tokens": 20800,
    "total_cost": 12.4,
    "success_count": 41,
    "error_count": 1
  },
  "items": [],
  "total": 42,
  "page": 1,
  "page_size": 20
}`
    }
  ];

  return (
    <div className="docs-page min-h-screen bg-[#09090b] text-zinc-100 p-4 md:p-8">
      {/* 头部面板 */}
      {!embedded && <div className="max-w-6xl mx-auto mb-8 border border-zinc-800/60 bg-zinc-950/80 backdrop-blur-md rounded-2xl p-6 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-80 h-80 bg-rose-500/5 rounded-full blur-[100px] pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-80 h-80 bg-blue-500/5 rounded-full blur-[100px] pointer-events-none" />

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-rose-500 to-orange-500 flex items-center justify-center shadow-lg shadow-rose-500/10">
              <Code className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
                API 文档 <span className="text-[10px] bg-rose-500/15 border border-rose-500/30 text-rose-400 font-mono px-2 py-0.5 rounded-full">v1 API</span>
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">面向企业用户、独立开发者和自研系统的兼容 OpenAI 规范的 API 服务文档</p>
            </div>
          </div>
          <div className="flex items-center gap-2 bg-zinc-900 border border-zinc-800/80 rounded-xl px-4 py-2 text-xs">
            <Globe className="w-3.5 h-3.5 text-zinc-400" />
            <span className="text-zinc-500">接口根地址 (Base URL):</span>
            <span className="font-mono text-zinc-100 select-all font-semibold">{getBaseUrl()}</span>
            <button
              onClick={() => triggerCopy(getBaseUrl(), 'baseurl')}
              className="ml-2 w-9 h-9 inline-flex items-center justify-center rounded-lg hover:bg-white/10 hover:text-white text-zinc-400 transition-colors cursor-pointer"
              aria-label="复制接口地址"
            >
              {copiedText === 'baseurl' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>}

      {/* 两栏主体布局 */}
      <div className="max-w-6xl mx-auto flex flex-col lg:flex-row gap-6">
        
        {/* 左栏导航 */}
        <div className="w-full lg:w-60 shrink-0 flex flex-col gap-2">
          <div className="text-xs font-semibold text-zinc-500 uppercase px-3 mb-2 tracking-wider">开发文档</div>
          <button
            onClick={() => setActiveTab('getting-started')}
            className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-left text-xs font-medium transition-all ${
              activeTab === 'getting-started'
                ? 'bg-gradient-to-r from-zinc-800 to-zinc-900/50 text-white border border-zinc-800'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/40'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0 text-rose-400" />
            <span>1. 快速开始 (认证)</span>
          </button>
          
          <div className="text-xs font-semibold text-zinc-500 uppercase px-3 mt-4 mb-2 tracking-wider">代理接口</div>
          {endpoints.map((ep) => {
            const isGet = ep.method === 'GET';
            return (
              <button
                key={ep.id}
                onClick={() => setActiveTab(ep.id)}
                className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl text-left text-xs font-medium transition-all ${
                  activeTab === ep.id
                    ? 'bg-gradient-to-r from-zinc-800 to-zinc-900/50 text-white border border-zinc-800'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/40'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {ep.id.includes('video') ? <Video className="w-4 h-4 text-indigo-400 shrink-0" /> : ep.id.includes('image') ? <ImageIcon className="w-4 h-4 text-pink-400 shrink-0" /> : <FileText className="w-4 h-4 text-blue-400 shrink-0" />}
                  <span className="truncate">{ep.title}</span>
                </div>
                <span className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded leading-none shrink-0 ${isGet ? 'bg-blue-500/10 text-blue-400 border border-blue-500/15' : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/15'}`}>
                  {ep.method}
                </span>
              </button>
            );
          })}
        </div>

        {/* 右栏详情 */}
        <div className="flex-1 min-w-0">
          <div className="border border-zinc-800/60 bg-zinc-950/40 rounded-2xl p-6 min-h-[450px]">
            
            {/* Tab: 开始使用 */}
            {activeTab === 'getting-started' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-2 flex items-center gap-2">
                    <ShieldCheck className="w-5 h-5 text-rose-400" /> API 接入说明 (快速开始)
                  </h3>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    本系统提供 OpenAI 风格的模型、对话和图片接口，并扩展了异步视频接口。第三方客户端能否直接使用取决于其支持的接口类型；调用前请先请求 `/v1/models`，并只使用实时返回的模型 ID。
                  </p>
                </div>

                <div className="border-t border-zinc-800/40 pt-4">
                  <h4 className="text-xs font-semibold text-zinc-200 mb-2">1. 接口授权凭证</h4>
                  <p className="text-xs text-zinc-400 leading-relaxed mb-3">
                    调用所有 `/v1` 接口均需验证鉴权。企业用户/开发团队请先前往控制台「令牌管理 / API Token」页面创建 `sk-` 密钥，创建时可为具体 Token 限定允许消费的余额以及允许访问的模型。视频内容下载同样需要携带鉴权头。
                  </p>
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2">
                    <p className="text-xs text-zinc-300 font-semibold">支持两种鉴权头部写法：</p>
                    <div className="bg-zinc-950 p-2.5 rounded-lg border border-zinc-900 font-mono text-xs text-zinc-300">
                      Authorization: Bearer sk-xxxxxxxxxxxxxx
                    </div>
                    <div className="text-[10px] text-zinc-500">或</div>
                    <div className="bg-zinc-950 p-2.5 rounded-lg border border-zinc-900 font-mono text-xs text-zinc-300">
                      X-API-Key: sk-xxxxxxxxxxxxxx
                    </div>
                  </div>
                </div>

                <div className="border-t border-zinc-800/40 pt-4">
                  <h4 className="text-xs font-semibold text-zinc-200 mb-2">2. 错误响应代码</h4>
                  <p className="text-xs text-zinc-400 mb-3">在调用过程中可能会遇到以下状态码：</p>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left text-zinc-300 border-collapse">
                      <thead>
                        <tr className="border-b border-zinc-800 text-zinc-500 font-medium">
                          <th className="py-2.5 pr-4">状态码</th>
                          <th className="py-2.5 pr-4">含义</th>
                          <th className="py-2.5">产生原因及排除方案</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className="border-b border-zinc-900">
                          <td className="py-2.5 font-mono text-red-400">401 Unauthorized</td>
                          <td className="py-2.5">API Key 缺失或无效</td>
                          <td className="py-2.5 text-zinc-400">请检查 HTTP Authorization 头中 Token 拼写及是否已失效。</td>
                        </tr>
                        <tr className="border-b border-zinc-900">
                          <td className="py-2.5 font-mono text-red-400">402 Payment Required</td>
                          <td className="py-2.5">账户余额不足</td>
                          <td className="py-2.5 text-zinc-400">Token 自设额度已用完，或所绑定账户/组织的统一余额已为 0，请联系管理员充值。</td>
                        </tr>
                        <tr className="border-b border-zinc-900">
                          <td className="py-2.5 font-mono text-red-400">403 Forbidden</td>
                          <td className="py-2.5">模型访问越权</td>
                          <td className="py-2.5 text-zinc-400">当前 Token 被管理员限制了模型可使用范围，该 Key 无权调用目标 Model。</td>
                        </tr>
                        <tr>
                          <td className="py-2.5 font-mono text-red-400">502 Upstream Error</td>
                          <td className="py-2.5">上游第三方渠道错误</td>
                          <td className="py-2.5 text-zinc-400">系统底层通道请求失败、无可用中转可用，或者通道超时挂起。</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* 各代理接口文档渲染 */}
            {endpoints.map((ep) => {
              if (activeTab !== ep.id) return null;
              const isGet = ep.method === 'GET';

              return (
                <div key={ep.id} className="space-y-6">
                  {/* 标题 & 接口路径 */}
                  <div>
                    <h3 className="text-lg font-bold text-white mb-2 flex items-center gap-2.5">
                      {ep.title}
                    </h3>
                    <div className="flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2.5">
                      <span className={`text-[10px] font-mono font-black px-2 py-1 rounded leading-none shrink-0 ${isGet ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30' : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'}`}>
                        {ep.method}
                      </span>
                      <span className="font-mono text-xs text-zinc-200 select-all font-semibold">{ep.path}</span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-3 leading-relaxed">{ep.description}</p>
                  </div>

                  {/* 请求参数表 */}
                  {ep.parameters.length > 0 && (
                    <div className="border-t border-zinc-800/40 pt-4">
                      <h4 className="text-xs font-semibold text-zinc-200 mb-2.5 flex items-center gap-1">
                        <Terminal className="w-3.5 h-3.5 text-zinc-500" /> 请求参数 (Parameters)
                      </h4>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left text-zinc-300 border-collapse">
                          <thead>
                            <tr className="border-b border-zinc-800 text-zinc-500 font-medium">
                              <th className="py-2.5 pr-4">参数字段</th>
                              <th className="py-2.5 pr-4">类型</th>
                              <th className="py-2.5 pr-4">是否必填</th>
                              <th className="py-2.5 pr-4">默认值</th>
                              <th className="py-2.5">说明</th>
                            </tr>
                          </thead>
                          <tbody>
                            {ep.parameters.map((param, pi) => (
                              <tr key={pi} className="border-b border-zinc-900/60 hover:bg-zinc-900/10">
                                <td className="py-2.5 pr-4 font-mono text-zinc-200 font-semibold whitespace-nowrap">{param.name}</td>
                                <td className="py-2.5 pr-4 font-mono text-zinc-400 whitespace-nowrap">{param.type}</td>
                                <td className="py-2.5 pr-4 whitespace-nowrap">
                                  {param.required ? (
                                    <span className="text-[10px] bg-red-500/10 border border-red-500/20 text-red-400 px-1.5 py-0.5 rounded font-medium">必填</span>
                                  ) : (
                                    <span className="text-[10px] text-zinc-500 px-1.5 py-0.5 rounded font-medium">可选</span>
                                  )}
                                </td>
                                <td className="py-2.5 pr-4 font-mono text-zinc-500 whitespace-nowrap">{param.defaultVal || '—'}</td>
                                <td className="py-2.5 text-zinc-400 leading-relaxed">{param.description}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* 代码区 (双语切换) */}
                  <div className="border-t border-zinc-800/40 pt-4">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-1.5">
                        <Code className="w-3.5 h-3.5 text-zinc-500" />
                        <span className="text-xs font-semibold text-zinc-200">调用代码示例</span>
                      </div>
                      <div className="flex bg-zinc-900 border border-zinc-800 rounded-lg p-0.5">
                        <button
                          onClick={() => setLangTab('curl')}
                          className={`px-3 py-1 text-[10px] font-medium rounded-md transition-colors cursor-pointer ${langTab === 'curl' ? 'bg-zinc-800 text-white shadow' : 'text-zinc-400 hover:text-zinc-200'}`}
                        >
                          cURL
                        </button>
                        <button
                          onClick={() => setLangTab('python')}
                          className={`px-3 py-1 text-[10px] font-medium rounded-md transition-colors cursor-pointer ${langTab === 'python' ? 'bg-zinc-800 text-white shadow' : 'text-zinc-400 hover:text-zinc-200'}`}
                        >
                          Python
                        </button>
                      </div>
                    </div>

                    <div className="relative group bg-zinc-950 border border-zinc-800 rounded-xl p-4 overflow-x-auto font-mono text-[11px] leading-relaxed text-zinc-300">
                      <button
                        onClick={() => triggerCopy(langTab === 'curl' ? ep.curlExample : ep.pythonExample, ep.id + '_code')}
                        className="absolute top-3.5 right-3.5 w-7 h-7 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white transition-all opacity-0 group-hover:opacity-100 cursor-pointer shadow-md"
                      >
                        {copiedText === ep.id + '_code' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                      <pre className="whitespace-pre">{langTab === 'curl' ? ep.curlExample : ep.pythonExample}</pre>
                    </div>
                  </div>

                  {/* 响应示例 */}
                  <div className="border-t border-zinc-800/40 pt-4">
                    <div className="flex items-center gap-1.5 mb-2.5">
                      <Play className="w-3.5 h-3.5 text-zinc-500" />
                      <span className="text-xs font-semibold text-zinc-200">预期响应 (Response JSON)</span>
                    </div>
                    <div className="relative group bg-zinc-950 border border-zinc-800 rounded-xl p-4 overflow-x-auto font-mono text-[11px] leading-relaxed text-zinc-300">
                      <button
                        onClick={() => triggerCopy(ep.responseExample, ep.id + '_resp')}
                        className="absolute top-3.5 right-3.5 w-7 h-7 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white transition-all opacity-0 group-hover:opacity-100 cursor-pointer shadow-md"
                      >
                        {copiedText === ep.id + '_resp' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                      <pre>{ep.responseExample}</pre>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
