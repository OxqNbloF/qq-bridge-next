// 检查图片识别这条路能不能用，分三步：
// 1. 看配置里的模型是不是能看图的模型
// 2. 看取网页的函数会不会拦住本机地址（安全要求）
// 3. 桥接在跑时，看发图片的接口能不能用
// 运行：node scripts/test-vision-media.mjs
import { conversationDocumentPaths, readConversationState } from '../src/store/conversation-documents.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFetchBuffer } from '../src/safe-fetch.js';
import { adaptLegacyConfig } from '../src/infra/legacy-config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 读一个 json 文件的内容
function readJson(file) {
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return JSON.parse(text);
}

const config = adaptLegacyConfig(readJson(path.join(ROOT, 'config.json')));
let passed = 0;
let failed = 0;

// 记一次检查结果，对了加分、错了记失败
function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`✅ ${name}${extra ? ' — ' + extra : ''}`);
  } else {
    failed += 1;
    console.error(`❌ ${name}${extra ? ' — ' + extra : ''}`);
  }
}

// 1. 配置
// 这些模型能看图；配置里必须选其中一个
// deepseek-flash 是新名字，另一个是旧名字
const MULTIMODAL_MODELS = ['deepseek-flash', 'deepseek-v4-flash-vision-exp'];
check('config.dsh.model 为多模态模型', MULTIMODAL_MODELS.includes(config.dsh?.model), `当前 ${config.dsh?.model}`);
check('config.dsh.reasoningEffort 为 max', config.dsh?.reasoningEffort === 'max', `当前 ${config.dsh?.reasoningEffort}`);
check('memory/模式配置中的 getImages 默认开启', config.socialV2?.tools?.getImages !== false);

// 2. 取网页的函数会不会拦本机地址
try {
  await safeFetchBuffer('http://127.0.0.1/');
  check('safe-fetch 拒绝本机地址', false, '未抛出异常');
} catch (error) {
  check('safe-fetch 拒绝本机地址', /内网|本机|禁止/.test(String(error?.message ?? error)), error?.message);
}

// 3. 桥接在跑时，试发图片的接口（可选）
const consoleTokenFile = path.join(ROOT, 'state', 'console-token');
const conversationFiles = conversationDocumentPaths(path.join(ROOT, 'state', 'social-v2.json'));
if (fs.existsSync(consoleTokenFile) && (fs.existsSync(conversationFiles.windows) || fs.existsSync(conversationFiles.legacy))) {
  try {
    const consoleToken = fs.readFileSync(consoleTokenFile, 'utf8').trim();
    const social = readConversationState(conversationFiles);
    const conv = social?.conversations ? Object.entries(social.conversations)[0] : null;
    if (conv) {
      const [key, st] = conv;
      const agentToken = st?.agentToken;
      const messageId = st?.recentMessages?.find((m) => m && !m.isSelf)?.messageId || st?.recentMessages?.[0]?.messageId;
      if (agentToken && messageId) {
        const url = `http://127.0.0.1:${config.consolePort || 3100}/api/agent/images/message?key=${encodeURIComponent(key)}&messageId=${encodeURIComponent(String(messageId))}`;
        const res = await fetch(url, { headers: { 'x-agent-call': '1', 'x-agent-token': agentToken, 'x-console-token': consoleToken }, signal: AbortSignal.timeout(10000) });
        const body = await res.json().catch(() => ({}));
        check('桥接 /api/agent/images/message 端点可访问', res.ok === true && body.ok === true, `HTTP ${res.status}`);
      } else {
        console.log('⚠️ 跳过桥接端点检查：没有可用 agentToken/messageId');
      }
    }
  } catch (error) {
    console.log(`⚠️ 桥接端点检查跳过：${error?.message ?? error}`);
  }
} else {
  console.log('⚠️ 跳过桥接端点检查：缺少 state/console-token 或会话状态');
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
