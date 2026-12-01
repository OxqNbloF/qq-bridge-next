import { ROUTE_NEXT } from '../../infra/http/route-next.js';
import { modelMemberVisible } from '../../gate/model-visibility.js';
import { resolveMemberTarget } from '../../identity/target.js';
import { canonicalV2Key } from '../../policy/access.js';
import { MEMBER_REF_RE } from '../../identity/project-core.js';
import { impressionRef } from '../../memory/light.js';
import { assertMemoryWriteAllowed } from '../../memory/write-guard.js';

async function impressionTarget(b, key, text, state) {
  const target = String(text ?? '').trim();
  if (/^[1-9]\d{0,15}$/.test(target)) return target;
  const resolved = b.resolveIdentityAlias({ conv: key, group: key.startsWith('group:') ? key.slice(6) : null, text: target });
  if (resolved?.ambiguous) return null;
  const hits = Object.entries(state?.memberImpressions ?? {}).filter(([id, item]) => id === target || impressionRef(id) === target || item.displayName === target).map(([id]) => id);
  if (resolved?.qq) hits.push(resolved.qq);
  const unique = [...new Set(hits)];
  if (unique.length === 1) return unique[0];
  if (!unique.length && MEMBER_REF_RE.test(target)) {
    return await resolveMemberTarget(b, key, target, { fieldName: 'target', state, allowDisplayName: false }).catch(() => null);
  }
  return null;
}

async function handleExtraMemoryCategories(b, rq) {
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const body = rq.req.method === 'GET' ? Object.fromEntries(rq.url.searchParams) : await rq.readBody();
  if (body.category === 'alias' || ['event', 'preference', 'commitment', 'summary'].includes(body.category)) {
    const key = canonicalV2Key(body.key);
    if (!key) { rq.sendJson({ ok: false, error: '会话 key 非法' }, 400); return; }
    try {
      if (rq.req.method === 'GET') {
        const items = b.memoryAPI.retrieve(key, body.category).filter(item => !isAgent || modelMemberVisible(b, key, item?.subject_uid));
        rq.sendJson({ ok: true, items });
      } else if (body.category === 'alias' && rq.url.pathname.endsWith('append')) {
        const extra = body.extra && typeof body.extra === 'object' && !Array.isArray(body.extra) ? { ...body.extra } : {};
        const rawTarget = extra.target;
        if (rawTarget !== undefined && typeof rawTarget !== 'string' && typeof rawTarget !== 'number') {
          throw Object.assign(new Error('称呼候选需要合法会话、extra.target（member-* 标识、无歧义称呼或 QQ）和安全称呼'), { statusCode: 400 });
        }
        const target = String(rawTarget ?? '').trim();
        if (['__proto__', 'constructor', 'prototype'].includes(target)) {
          throw Object.assign(new Error('非法的成员目标'), { statusCode: 400 });
        }
        if (target) {
          extra.target = await resolveMemberTarget(b, key, target, {
            fieldName: 'extra.target',
            state: b.getSocialV2State(key),
            checkVisibility: isAgent,
          });
        }
        rq.assertCurrent?.();
        rq.sendJson({ ok: true, item: b.memoryAPI.append(key, 'alias', body.content, extra) });
      }
      else if (rq.url.pathname.endsWith('remove') || rq.url.pathname.endsWith('clear')) {
        const remove = rq.url.pathname.endsWith('remove');
        const targetContent = body.category === 'alias' && remove ? String(body.content ?? '').trim() : body.content;
        if (remove && !targetContent) throw new Error('删除需要 content');
        b.memoryAPI.remove(key, body.category, remove ? targetContent : undefined);
        rq.sendJson({ ok: true });
      } else rq.sendJson({ ok: false, error: '长期记忆由压缩器写入' }, 400);
    } catch (error) { rq.sendJson({ ok: false, error: error.message }, error.statusCode ?? 400); }
    return;
  }
  if (body.category === 'term') {
    const key = canonicalV2Key(body.key);
    if (!key) { rq.sendJson({ ok: false, error: '会话 key 非法' }, 400); return; }
    if (!b.termsWritable && rq.req.method !== 'GET') { rq.sendJson({ ok: false, error: '词汇记忆只读' }, 503); return; }
    try {
      const termScope = isAgent && key.startsWith('private:') && !modelMemberVisible(b, key) ? 'global' : key;
      if (rq.req.method === 'GET') rq.sendJson({ ok: true, key, category: 'term', items: b.terms.query(termScope, body.q), formatted: b.terms.buildContext(termScope) });
      else if (rq.url.pathname.endsWith('append')) rq.sendJson({ ok: true, item: b.memoryAPI.append(key, 'term', body.content, body.extra) });
      else if (rq.url.pathname.endsWith('remove')) {
        if (!body.content) throw new Error('删除词汇需要 content');
        rq.sendJson({ ok: true, removed: b.terms.remove(key, body.content) });
      } else rq.sendJson({ ok: true, removed: b.terms.remove(key) });
    } catch (error) { rq.sendJson({ ok: false, error: error.message }, error.statusCode ?? 400); }
    return;
  }
  return ROUTE_NEXT;
}

export async function appendMemory(b, rq) {
  if (await handleExtraMemoryCategories(b, rq) !== ROUTE_NEXT) return;
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  const content = String(body.content ?? '').trim();
  const extra = body.extra && typeof body.extra === 'object' ? body.extra : {};
  if (!key || !category || !content) { rq.sendJson({ ok: false, error: 'key/category/content 不能为空' }, 400); return; }
  if (!['activeTopic', 'pendingThought', 'memberImpression'].includes(category)) { rq.sendJson({ ok: false, error: 'category 必须是 activeTopic / pendingThought / memberImpression' }, 400); return; }
  if (category === 'memberImpression' && !String(extra.target || '').trim()) { rq.sendJson({ ok: false, error: 'memberImpression 需要 extra.target 指定群友名字' }, 400); return; }
  if (category === 'memberImpression' && ['__proto__', 'constructor', 'prototype'].includes(String(extra.target).trim())) { rq.sendJson({ ok: false, error: '非法的群友名字' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('memory')) { rq.sendJson({ ok: false, error: '工具未启用：qq_memory_append' }, 403); return; }
  if (category === 'memberImpression') {
    const rawTarget = String(extra.target ?? '').trim();
    const qq = await impressionTarget(b, key, extra.target, b.getSocialV2State(key));
    if (!qq) { rq.sendJson({ ok: false, error: '群友称呼无法唯一解析，请指定 member-* 标识或 QQ' }, 400); return; }
    extra.targetName = b.identityDisplayName(qq, key.startsWith('group:') ? key.slice(6) : null) || (/^[1-9]\d*$/.test(rawTarget) || MEMBER_REF_RE.test(rawTarget) ? '群友' : rawTarget);
    extra.target = qq;
  }
  const st = b.getSocialV2State(key);
  rq.assertCurrent?.();
  b.memoryAPI.append(key, category, content, extra);
  rq.sendJson({ ok: true, key, category, content, memory: b.formatMemoryV2(st, key) });
}

export async function updateMemory(b, rq) {
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  const oldContent = String(body.oldContent ?? '').trim();
  const target = b.redactKnownTokensOnly(String(body.target ?? '').trim());
  const newContent = body.newContent !== undefined && body.newContent !== null ? b.redactKnownTokensOnly(String(body.newContent).trim()) : undefined;
  const newExtra = body.newExtra && typeof body.newExtra === 'object' && !Array.isArray(body.newExtra) ? body.newExtra : {};
  const redactExtra = (v) => b.redactKnownTokensOnly(String(v ?? '')).trim();
  const cleanNewExtra = {
    ...newExtra,
    pendingQuestion: newExtra.pendingQuestion !== undefined ? redactExtra(newExtra.pendingQuestion) : undefined,
    participants: Array.isArray(newExtra.participants) ? newExtra.participants.map((p) => redactExtra(p)) : undefined,
    motivation: newExtra.motivation !== undefined ? redactExtra(newExtra.motivation) : undefined,
    target: newExtra.target !== undefined ? redactExtra(newExtra.target) : undefined
  };
  if (!key || !category) { rq.sendJson({ ok: false, error: 'key/category 不能为空' }, 400); return; }
  if (!['activeTopic', 'pendingThought', 'memberImpression'].includes(category)) { rq.sendJson({ ok: false, error: 'category 必须是 activeTopic / pendingThought / memberImpression' }, 400); return; }
  if (category === 'memberImpression' && !target) { rq.sendJson({ ok: false, error: 'memberImpression 需要 target 指定原群友名字' }, 400); return; }
  if (category === 'memberImpression' && [target, cleanNewExtra.target].some((value) => ['__proto__', 'constructor', 'prototype'].includes(value))) { rq.sendJson({ ok: false, error: '非法的群友名字' }, 400); return; }
  if (category !== 'memberImpression' && !oldContent) { rq.sendJson({ ok: false, error: '该类别需要 oldContent 指定要编辑的记忆内容' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('memory')) { rq.sendJson({ ok: false, error: '工具未启用：qq_memory_*' }, 403); return; }
  b.memoryAPI.assertWritable(key, category);
  const st = b.getSocialV2State(key);
  if (category !== 'memberImpression') assertMemoryWriteAllowed(b, key, { state: st });
  if (category === 'activeTopic' && Array.isArray(st.activeTopics)) {
    const idx = st.activeTopics.findIndex((t) => String(t?.text ?? '') === oldContent);
    if (idx < 0) { rq.sendJson({ ok: false, error: '找不到要编辑的 activeTopic' }, 404); return; }
    st.activeTopics[idx].sourceMessageIds = [];
    if (newContent !== undefined) st.activeTopics[idx].text = newContent.slice(0, 200);
    if (cleanNewExtra.pendingQuestion !== undefined) st.activeTopics[idx].pendingQuestion = String(cleanNewExtra.pendingQuestion).slice(0, 200);
    if (Array.isArray(cleanNewExtra.participants)) st.activeTopics[idx].participants = cleanNewExtra.participants.map(String).slice(0, 10);
  } else if (category === 'pendingThought' && Array.isArray(st.pendingThoughts)) {
    const idx = st.pendingThoughts.findIndex((t) => String(t?.text ?? '') === oldContent);
    if (idx < 0) { rq.sendJson({ ok: false, error: '找不到要编辑的 pendingThought' }, 404); return; }
    st.pendingThoughts[idx].sourceMessageIds = [];
    if (newContent !== undefined) st.pendingThoughts[idx].text = newContent.slice(0, 200);
    if (cleanNewExtra.motivation !== undefined) st.pendingThoughts[idx].motivation = String(cleanNewExtra.motivation).slice(0, 50);
    if (cleanNewExtra.expiresAtMs !== undefined) st.pendingThoughts[idx].expiresAt = Date.now() + Math.max(0, Number(cleanNewExtra.expiresAtMs) || 0);
  } else if (category === 'memberImpression' && st.memberImpressions && typeof st.memberImpressions === 'object') {
    const oldTarget = await impressionTarget(b, key, target, st);
    if (!oldTarget) { rq.sendJson({ ok: false, error: '找不到唯一的群友印象，请指定 member-* 标识或 QQ' }, 404); return; }
    if (oldTarget.startsWith('legacy:')) { rq.sendJson({ ok: false, error: '未解析的历史印象只读，请指定 QQ 重新记录' }, 400); return; }
    if (['__proto__', 'constructor', 'prototype'].includes(oldTarget)) { rq.sendJson({ ok: false, error: '非法的群友名字' }, 400); return; }
    assertMemoryWriteAllowed(b, key, { state: st, targetQq: oldTarget });
    if (!Object.prototype.hasOwnProperty.call(st.memberImpressions, oldTarget)) {
      rq.sendJson({ ok: false, error: '找不到要编辑的群友印象（新印象请用 qq_memory_append 添加）' }, 404);
      return;
    }
    const im = st.memberImpressions[oldTarget];
    const newTarget = cleanNewExtra.target ? await impressionTarget(b, key, cleanNewExtra.target, st) : oldTarget;
    if (newTarget !== oldTarget) { rq.sendJson({ ok: false, error: '印象不能改变所属 QQ，请移除再添加' }, 400); return; }
    if (!newTarget || ['__proto__', 'constructor', 'prototype'].includes(newTarget)) { rq.sendJson({ ok: false, error: '非法的群友名字' }, 400); return; }
    rq.assertCurrent?.();
    assertMemoryWriteAllowed(b, key, { state: st, targetQq: oldTarget });
    im.sourceMessageIds = [];
    if (newContent !== undefined) {
      im.traits = newContent.split(/[,，、]/).map((s) => s.trim()).filter(Boolean).slice(0, 20);
    }
    if (cleanNewExtra.interactionCount !== undefined) im.interactionCount = Math.max(0, Number(cleanNewExtra.interactionCount) || 0);
    if (newTarget !== oldTarget) delete st.memberImpressions[oldTarget];
    st.memberImpressions[newTarget] = im;
    const impressionEntries = Object.entries(st.memberImpressions);
    if (impressionEntries.length > 50) {
      impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
      for (let i = 0; i < impressionEntries.length - 50; i += 1) delete st.memberImpressions[impressionEntries[i][0]];
    }
  }
  b.saveSocialV2State();
  rq.sendJson({ ok: true, key, category, memory: b.formatMemoryV2(st, key) });
}

export async function queryMemory(b, rq) {
  if (await handleExtraMemoryCategories(b, rq) !== ROUTE_NEXT) return;
  const key = String(rq.url.searchParams.get('key') ?? '').trim();
  const category = String(rq.url.searchParams.get('category') ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('memory')) { rq.sendJson({ ok: false, error: '工具未启用：qq_memory_query' }, 403); return; }
  const st = b.getSocialV2State(key);
  const isAgent = rq.namespace === 'agent' || Boolean(rq.req.headers['x-agent-token'] || rq.req.headers['x-agent-call']);
  const canonical = canonicalV2Key(key);
  const privateVisible = !isAgent || !canonical?.startsWith('private:') || modelMemberVisible(b, canonical);
  const allImpressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};
  const visibleImpressions = Object.fromEntries(Object.entries(allImpressions).filter(([qq]) => !isAgent || modelMemberVisible(b, canonical, qq, { isImpression: true })));
  const raw = {
    activeTopics: privateVisible && Array.isArray(st.activeTopics) ? st.activeTopics.slice(-20) : [],
    pendingThoughts: privateVisible && Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => !t.expiresAt || Date.now() < t.expiresAt).slice(-20) : [],
    memberImpressions: visibleImpressions
  };
  if (category === 'activeTopic') {
    raw.pendingThoughts = [];
    raw.memberImpressions = {};
  } else if (category === 'pendingThought') {
    raw.activeTopics = [];
    raw.memberImpressions = {};
  } else if (category === 'memberImpression') {
    raw.activeTopics = [];
    raw.pendingThoughts = [];
  }
  const long = category ? [] : b.memoryAPI.longKinds.flatMap(kind => b.memoryAPI.retrieve(key, kind)).filter(item => !isAgent || modelMemberVisible(b, canonical, item?.subject_uid));
  const termScope = privateVisible ? key : 'global';
  rq.sendJson({ ok: true, key, category, formatted: b.formatMemoryV2({ ...st, ...raw }, key, { filterVisibility: isAgent }), raw, terms: category ? [] : b.terms.query(termScope), long });
}

export async function removeMemory(b, rq) {
  if (await handleExtraMemoryCategories(b, rq) !== ROUTE_NEXT) return;
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  const content = String(body.content ?? '').trim();
  const target = String(body.target ?? '').trim();
  if (!key || !category) { rq.sendJson({ ok: false, error: 'key/category 不能为空' }, 400); return; }
  if (!['activeTopic', 'pendingThought', 'memberImpression'].includes(category)) { rq.sendJson({ ok: false, error: 'category 必须是 activeTopic / pendingThought / memberImpression' }, 400); return; }
  if (category === 'memberImpression' && !target) { rq.sendJson({ ok: false, error: 'memberImpression 需要 target 指定群友名字' }, 400); return; }
  if (category === 'memberImpression' && ['__proto__', 'constructor', 'prototype'].includes(target)) { rq.sendJson({ ok: false, error: '非法的群友名字' }, 400); return; }
  if (category !== 'memberImpression' && !content) { rq.sendJson({ ok: false, error: '该类别需要 content 指定要删除的记忆内容' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('memory')) { rq.sendJson({ ok: false, error: '工具未启用：qq_memory_remove' }, 403); return; }
  const st = b.getSocialV2State(key);
  if (category === 'activeTopic' && Array.isArray(st.activeTopics)) {
    st.activeTopics = st.activeTopics.filter((t) => String(t?.text ?? '') !== content);
  } else if (category === 'pendingThought' && Array.isArray(st.pendingThoughts)) {
    st.pendingThoughts = st.pendingThoughts.filter((t) => String(t?.text ?? '') !== content);
  } else if (category === 'memberImpression' && st.memberImpressions && typeof st.memberImpressions === 'object') {
    const resolved = await impressionTarget(b, key, target, st);
    if (!resolved || !Object.hasOwn(st.memberImpressions, resolved)) { rq.sendJson({ ok: false, error: '找不到唯一的群友印象' }, 404); return; }
    rq.assertCurrent?.();
    delete st.memberImpressions[resolved];
  }
  b.saveSocialV2State();
  rq.sendJson({ ok: true, key, category, memory: b.formatMemoryV2(st, key) });
}

export async function clearMemory(b, rq) {
  if (await handleExtraMemoryCategories(b, rq) !== ROUTE_NEXT) return;
  const body = await rq.readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  if (!key) { rq.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (category && !['activeTopic', 'pendingThought', 'memberImpression'].includes(category)) { rq.sendJson({ ok: false, error: 'category 必须是 activeTopic / pendingThought / memberImpression' }, 400); return; }
  if (rq.req.headers['x-agent-token'] && !b.agentTokenOk(key, rq.req.headers['x-agent-token'])) { rq.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2SessionAllowed(key)) { rq.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (rq.req.headers['x-agent-token'] && !b.v2ToolEnabled('memory')) { rq.sendJson({ ok: false, error: '工具未启用：qq_memory_clear' }, 403); return; }
  const st = b.getSocialV2State(key);
  if (!category || category === 'activeTopic') st.activeTopics = [];
  if (!category || category === 'pendingThought') st.pendingThoughts = [];
  if (!category || category === 'memberImpression') st.memberImpressions = {};
  b.saveSocialV2State();
  rq.sendJson({ ok: true, key, category: category || 'all', memory: b.formatMemoryV2(st, key) });
}
