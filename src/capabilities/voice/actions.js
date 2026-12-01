import path from 'node:path';
import { parseTargetKey, describeAudio, resolveAudioProcessing, listAudioFiles } from '../../send-voice-lib.js';
import { actionReply as reply } from '../../runtime/define-capability.js';

export async function sendOperatorVoice(b, key, body, assertCurrent) {
  const voice = b.voiceCfg();
  // 这条是给人用的：不看「AI 能否发语音」那个总开关
  const parsedTarget = parseTargetKey(key);
  if (!parsedTarget) { return reply({ ok: false, error: 'target 格式应为 group:群号 或 private:QQ号' }, 400); }
  if (!b.modeAllowed(key, parsedTarget.kind, Number(parsedTarget.id), b.cfg, b.currentMode)) {
    const a = b.cfg.allow ?? {};
    return reply({
      ok: false,
      error: `目标 ${key} 不在白名单内（config.json allow.groups / allow.private：群 ${(a.groups ?? []).join(', ') || '空'}；私聊 ${(a.private ?? []).join(', ') || '空'}）`
    }, 403);
  }
  let resolved;
  try {
    resolved = b.resolveVoicePathForOperator(body.file ?? body.path ?? '');
  } catch (error) {
    return reply({ ok: false, error: error?.message ?? String(error) }, 400);
  }
  // 音量先检查一下，写错了马上说，别等到发的时候才报错
  try {
    resolveAudioProcessing({
      volume: body.volume ?? voice.defaultVolume,
      normalize: body.normalize === true,
      loudness: body.loudness ?? voice.loudness
    });
  } catch (error) {
    return reply({ ok: false, error: error.message }, 400);
  }
  const probe = await b.inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
  if (!probe.ok) { return reply({ ok: false, error: probe.error }, 400); }
  const preview = {
    key,
    file: resolved.path,
    via: resolved.via,
    bytes: probe.size,
    duration: probe.duration,
    codec: probe.codec,
    detail: describeAudio(probe),
    warnings: probe.warnings ?? [],
    limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour }
  };
  if (body.dryRun === true) { return reply({ ok: true, dryRun: true, ...preview }); }
  try {
    const sent = await b.withVoiceBudget('operator:cli', voice, () => b.sendVoiceV2(key, resolved.path, {
      guard: false,
      assertCurrent,
      audit: true,
      audio: {
        volume: body.volume ?? voice.defaultVolume,
        normalize: body.normalize === true,
        loudness: body.loudness ?? voice.loudness
      }
    }));
    b.log(`[voice] (操作者) ${key} 已发送语音 ${path.basename(resolved.path)} (${sent.detail}${sent.audioMode === 'original' ? '' : '，' + sent.audioProcessing}, messageId=${sent.messageId ?? '?'})`);
    b.appendActivity(`${key} [voice] (操作者) 发送语音 ${path.basename(resolved.path)} (${sent.detail})`);
    // 默认要确认真的发出去了，只有做实验时才回读文字
    const verification = body.verify === false ? null : await b.verifyVoiceMessageSent(sent.messageId);
    let readbackText = null;
    if (body.readback === true && sent.messageId) {
      try {
        const httpUrl = String(b.cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
        const res = await b.fetch(`${httpUrl}/fetch_ptt_text`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(b.cfg.snowluma?.accessToken ? { authorization: `Bearer ${b.cfg.snowluma.accessToken}` } : {})
          },
          body: JSON.stringify({ message_id: String(sent.messageId) }),
          signal: AbortSignal.timeout(30000)
        });
        const rb = await res.json().catch(() => ({}));
        if (res.ok && rb.status === 'ok' && rb.retcode === 0) readbackText = rb.data?.text ?? '';
      } catch (error) {
        b.log(`[voice] 转写回读失败：${error?.message ?? error}`);
      }
    }
    return reply({
      ok: true,
      ...preview,
      messageId: sent.messageId,
      verified: verification?.confirmed === true,
      readback: readbackText,
      audioProcessing: sent.audioProcessing,
      volume: sent.volume,
      loudness: sent.loudness
    });
  } catch (error) {
    if (error instanceof b.VoiceRateLimitError) {
      return reply({ ok: false, error: error.message }, 429);
    }
    return reply({ ok: false, error: error?.message ?? String(error) }, error?.statusCode ?? 500);
  }
}

export async function sendScopedVoice(b, key, body, assertCurrent, { agentCall = true } = {}) {
  const voice = b.voiceCfg();
  // 只取文件名不取内容；试发也要和真发一样检查一遍
  let resolved;
  try {
    resolved = b.resolveVoicePathForV2(body.voice ?? body.file ?? '');
  } catch (error) {
    const message = agentCall && error?.code ? '无法读取语音库中的音频' : error?.message ?? String(error);
    return reply({ ok: false, error: message }, 400);
  }
  try {
    b.voiceBudgetCheck(key, voice);
    if (body.dryRun === true) {
      const probe = await b.inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
      if (!probe.ok) { return reply({ ok: false, error: probe.error }, 400); }
      return reply({ ok: true, dryRun: true, key, file: resolved.path, detail: describeAudio(probe) });
    }
    const sent = await b.sendVoiceForV2(key, body.voice ?? body.file, {
      assertCurrent,
      agentCall,
      label: body.label ? String(body.label).slice(0, 100) : '',
      verify: body.verify,
      readback: body.readback === true,
      // AI 也可以调音量（默认走 config 的 defaultVolume）
      audio: (body.volume !== undefined || body.normalize === true || body.loudness !== undefined)
        ? { volume: body.volume, normalize: body.normalize === true, loudness: body.loudness }
        : null
    });
    return reply({
      ok: true,
      key,
      messageId: sent.messageId,
      file: path.basename(sent.file),
      detail: sent.detail,
      audioProcessing: sent.audioProcessing,
      // verified=true 表示真的查到了这条消息，不是猜的
      verified: sent.verification?.confirmed === true,
      readback: sent.readback,
      warnings: sent.warnings
    });
  } catch (error) {
    // 额度只在真正发出后才记账（voiceBudgetCommit），所以失败路径无需回滚。
    if (error instanceof b.VoiceRateLimitError) {
      return reply({ ok: false, error: error.message }, 429);
    }
    return reply({ ok: false, error: error?.message ?? String(error) }, error?.statusCode ?? 500);
  }
}

export async function listVoices(b, key, { probe = true }, { agentCall = true } = {}) {
  const voice = b.voiceCfg();
  try {
    const files = listAudioFiles(voice.dir);
    const items = [];
    for (const f of files.slice(0, 100)) {
      const entry = { name: path.relative(voice.dir, f).split(path.sep).join('/') };
      if (probe) {
        const info = await b.inspectAudio(f, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
        entry.ok = info.ok;
        entry.bytes = info.size;
        entry.detail = info.ok ? describeAudio(info) : null;
        entry.seconds = info.duration ?? null;
        if (!info.ok) entry.error = agentCall ? '音频检查失败或超过限制' : info.error;
      }
      items.push(entry);
    }
    return reply({
      ok: true,
      key: key || null,
      dir: agentCall ? undefined : voice.dir,
      count: items.length,
      voices: items,
      limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour },
      // 提示里也别放完整路径，AI 那边要保密
      hint: items.length
        ? '用 qq_send_voice 传 name 即可把其中一个当语音发出去'
        : (agentCall ? '语音库为空：请让管理员先把音频放进语音库' : `语音库为空：把音频文件放进 ${voice.dir} 后重试`)
    });
  } catch (error) {
    return reply({ ok: false, error: `读取语音库失败：${error?.message ?? error}` }, 500);
  }
}
