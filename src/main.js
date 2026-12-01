import { createMemoryAPI } from './memory/api.js';
import { createIdentityProjection } from './identity/projection.js';
import { createAliasMemory } from './memory/aliases.js';
import { createInboundCommands } from './inbound/commands.js';
import { createOutbound } from './outbound/router.js';
import { resolveInstalledPreset, synchronizePreset } from './preset-sync.js';
import { renderPatch } from './preset-patch.js';
import { readJsonSafe, readConfigObject, renameWithRetry, atomicWriteJson, atomicWriteText } from './store/fs-atomic.js';
import { migrateDocument, stampSchema } from './store/schema.js';
import { createMessageArchive } from './store/archive.js';
import { startArchiveRetention, compressCursorFrom } from './store/archive-retention.js';
import { createAppContext } from './app-context.js';
import { MODE_INPUT_ALIASES, VALID_MODES, normalizeModeInput, settingFromDshNamespace, REASONING_EFFORT_OPTIONS, REASONING_EFFORT_DEFAULT, REASONING_EFFORT_NONE, normalizeReasoningEffort } from './policy/mode.js';
import { normalizeOwnerQQ, normalizeIdList, ignoredSender, allowed, canonicalV2Key, convKey } from './policy/access.js';
import { SILENT_MARKER, isSilentMarker, SEND_TOOL_RE, isSendToolName, createAgentTokenRegistry, createTokenAudit, escapeCqText, unquoteJsonString } from './policy/audit.js';

import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import yaml from 'js-yaml';
import { extractPresetPrefix, presetPromptBlockers, presetPromptWarnings, renderPresetPromptYaml } from './preset-prompt.js';
import { GEN1_ROLE_LINE_RE, parseRoleSections, roleCharStats, roleSectionReport, selectRoleText } from './role-card.js';
import { fileURLToPath } from 'node:url';
import { SnowLumaWebSocketClient, text } from '@snowluma/sdk';
import { NodeApiClient, unwrap, createTurnCollector, discoverDshLaunchToken } from './dsh-client.js';
import { discoverDshBaseUrl } from './dsh-endpoint.js';
import { mdToPlain, splitForQQ, truncateText, truncateTextTail } from './md-to-plain.js';
import { SENSITIVE_RE } from './sensitive.js';
import { looksLikeUnfinished } from './v2-wait.js';
import { compactModelMessage, describeAge, sanitizeUntrustedText } from './qq-model-view.js';
import { safeFetchBuffer, looksLikeImageBuffer } from './safe-fetch.js';
import { normalizeImageForModel } from './media-normalize.js';
import { AUDIO_EXTS, cleanupTemp, describeAudio, formatBytes, formatDuration, inspectAudio, listAudioFiles, parseTargetKey, processAudioVolume, resolveAudioProcessing, resolveAudioSource, safeJoinLibrary } from './send-voice-lib.js';
import { discoverSnowLumaConnection, persistSnowLumaEndpoint, persistToken } from './snowluma-conn.js';
import { hardenDir, manualDirCommand } from './state-acl.mjs';
import { boundedTimerDelay, createAsyncHelpers } from './infra/async.js';
import { createCappedLogger, createBridgeLog, createActivityLog } from './infra/log.js';
import { createInstanceLock } from './infra/lock.js';
import { loadConfig } from './infra/config.js';
import { createOneBotHttp } from './gateway/onebot-http.js';
import { createTokenHeal } from './gateway/token-heal.js';
import { createUpstreamHealth } from './gateway/upstream-health.js';
import { createSnowlumaWs } from './gateway/snowluma-ws.js';
import { segmentsToText, sanitizeMediaSummary, extractMediaFromSegments } from './inbound/normalize.js';
import { createInboundMedia } from './inbound/media.js';
import { createInboundContext } from './inbound/context.js';
import { createForwardMediaRegistry } from './inbound/forward.js';
import { createModeMemory } from './conversations/mode-memory.js';
import { createModeDispatch } from './conversations/mode-dispatch.js';
import { createInboundFilter } from './inbound/filter.js';
import { createPipelineAccept } from './pipeline/accept.js';
import { createPokeHandler } from './inbound/poke.js';
import { createRecallHandler } from './inbound/recall.js';
import { createConversationPolicy } from './conversations/policy.js';
import { createPendingQuestions } from './conversations/pending.js';
import { createOutbox } from './conversations/outbox.js';
import { createWakeLeases } from './conversations/turns.js';
import { createDshEvents } from './dsh/events.js';
import { createConsoleTokenLoader } from './features/console/token.js';
import { createActivityTailReader } from './features/console/activity.js';
import { createConsoleServer } from './http-server.js';
import { createToolGate } from './features/tools/gate.js';
import { createSessionStore } from './store/sessions.js';
import { createFeedbackStore } from './store/feedback.js';
import { createInitialPromptStore } from './store/initial-prompts.js';
import { createConversationStore } from './store/conversations.js';
import { createMemberPolicyStore } from './store/member-policy.js';
import { createIdentityStore } from './identity/store.js';
import { createMemoryPool } from './store/pool.js';
import { writeMemoryView, removeMemoryView } from './store/views.js';
import { createCompressCursor } from './memory/cursor.js';
import { createMemoryLearnerSession } from './memory/learner-session.js';
import { createMemoryCompressor } from './memory/compress.js';
import { createMemoryIndex, loadSqlite } from './memory/index.js';
import { createTerms } from './memory/terms.js';
import { createContextPreamble } from './memory/preamble.js';
import { createSocialV2Store } from './store/social-v2.js';
import { createDeliveryCursors } from './store/delivery-cursors.js';
import { createArchiveWiring } from './store/archive-wiring.js';
import { createUsageRecorder } from './features/usage/record.js';
import { createStickerSender } from './features/sticker/send.js';
import { createStickerStore } from './features/sticker/store.js';
import { createVoiceSender } from './features/voice/send.js';
import { createVoiceBudget } from './features/voice/budget.js';
import { createVoiceConfig } from './features/voice/config.js';
import { createSendGuard } from './policy/send-guard.js';
import { BOUND_SESSION_ID_RE, encodeSelfKey } from './policy/self-key.js';
import { createSenderV2 } from './features/send/v2.js';
import { createSendTimeline } from './features/send/timeline.js';
import { createSplitter } from './features/send/split.js';
import { createSender } from './features/send/sender.js';
import { createSendQueue } from './features/send/queue.js';
import { createSocialLoopV1 } from './features/simulation-v1/loop.js';
import { createSocialPromptsV1 } from './features/simulation-v1/prompts.js';
import { createSocialStateMachineV1 } from './features/simulation-v1/state-machine.js';
import { createSchedulerV2 } from './features/social-v2/scheduler.js';
import { createWakePromptV2 } from './features/social-v2/prompt.js';
import { createTimeSenseV2 } from './features/social-v2/time-sense.js';
import { createTriggersV2 } from './features/social-v2/triggers.js';
import { createParticipationV2 } from './features/social-v2/participation.js';
import { createWakeConfigV2 } from './features/social-v2/wake-config.js';
import { createRoleInject } from './features/roles/inject.js';
import { createRoleInjectStore } from './store/role-inject.js';
import { createRoleState } from './features/roles/state.js';
import { createPresetPrompts } from './features/presets/prompt.js';
import { createRoleCards } from './features/roles/card.js';
import { createDshDeliver } from './dsh/deliver.js';
import { createSchedulerExecutor } from './scheduler/executor.js';
import { createBackendRuntime } from './backends/runtime.js';
import { createDshSession } from './dsh/session.js';
import { createDshWatch } from './dsh/watch.js';
import { createDshModel } from './dsh/model.js';
import { hardenStateDirAcl } from './infra/state-acl.js';
import { extractForwardIds, forwardIdFromData, sanitizeForwardId, formatForwardResponse } from './forward.js';
import { resolvePriceTable } from './model-prices.js';
import { createTokenLedger } from './token-ledger.js';
import {
  loadStickerStore,
  saveStickerStore,
  mergeStickerLibrary,
  findSticker,
  stickerForScope,
  formatStickerList,
  buildStickerContext,
  buildStickerStrategyHint,
  applyStickerNote,
  markStickerUsed
} from './sticker-lib.js';

const services = {
  roleCards: [
    "applyRoleInjectLimit", "roleFilePath", "firstMeaningfulLine", "roleWarnings", "roleSummaries",
    "validateRoleName", "validateRoleContent", "readRoleContent", "writeRoleContent",
    "ROLE_CONTENT_MAX_BYTES", "ROLE_NAME_MAX", "ROLES_DIR",
  ],
  presetPrompts: [
    "knownPresetName", "presetSourceYaml", "dshHomeDir", "installedPresetYaml", "syncInstalledPreset",
    "readPresetPromptText", "presetBackupPrefix", "backupPresetFile", "listPresetBackups", "presetStatus",
    "PRESET_BACKUP_DIR", "PRESET_NAMES",
  ],
  roleState: ["listRoles", "readRoleState", "writeRoleState", "sanitizeRoleName"],
  sessionStore: ["loadState", "saveState"],
  voiceConfig: ["voiceCfg", "voiceLibrary", "voicePathInsideLibrary", "resolveVoicePathForV2", "resolveVoicePathForOperator"],
  voiceBudget: ["voiceSendTimes", "voiceBudgetCheck", "voiceBudgetCommit", "withVoiceBudget", "recordVoiceSentV2", "VoiceRateLimitError"],
  voiceSender: ["sendVoiceV2", "verifyVoiceMessageSent", "sendVoiceForV2"],
  stickerStore: ["stickerEnabled", "saveStickerStoreSafe", "syncStickerLibrary", "listStickersForV2", "getStickerImageData"],
  stickerSender: ["sendStickerV2", "applyStickerNoteV2", "setStickerRemarkV2", "collectStickerV2"],
  conversationPolicy: [
    "modeAdapterForKey", "resolveConversationMode", "conversationEpoch", "refreshMode", "loadLocalMode",
    "refreshPresetList", "modeForKey", "modeAllowed", "resolvePresetName", "modePreset",
    "isSessionAllowedInCurrentMode", "sessionPolicy", "isCurrentSession", "stopRetiredSessionWork",
    "forgetConversationCaches", "retireSession", "reconcileSessionPolicies",
  ],
  outbox: ["sendQueueHintOnce", "enqueueForRetry", "flushQueue", "queuedHintAt", "queued", "QUEUE_MAX"],
  dshWatch: ["rediscoverDshBase", "checkDsh", "startDshWatch"],
  toolGate: ["v2ToolEnabled", "toolFlagAllowed"],
  consoleServer: ["startConsoleServer", "invokeCapability", "agentBridgeUrl", "scriptRunner", "composePromptHints"],
  outbound: ["enqueueOutbound", "resetOutbound"],
  sendTimeline: ["planSocialTimeline", "sendBurstToQQ", "clampGapV2", "computeGapsV2"],
  senderV2: ["turnNoticeTimes", "sendMessagesV2", "reportTurnFailure", "auditAndSend"],
  sendGuard: ["shouldAuditKey", "captureSendGuard", "shouldBlockSilentReply", "assertOutboundAuditOk"],
  wakeConfigV2: [
    "normalizeSpeakerIdsV2", "pickWakeTriggersV2", "defaultWakeConfigV2", "refreshDefaultWakeConfigV2",
    "refreshAllDefaultWakeConfigsV2", "hasExplicitEndV2", "isSleepingConfigV2", "preSleepWaitBlockedV2",
    "computeWakeSafetyV2", "ensureWakeableV2", "WAKE_TRIGGER_KEYS",
  ],
  socialV2Store: [
    "seenForwardIds", "seenMessageIds", "getSocialV2State", "loadSocialV2State", "saveSocialV2State",
    "flushSocialV2State", "markSocialV2Dirty", "forgetLightMemory", "removeLightMemoryItem",
    "appendSocialV2Message", "appendSocialV2Poke", "recordSentMessagesV2",
  ],
  conversationStore: ["loadConversationOverrides", "listConversationOverrides", "setConversationOverride", "deleteConversationOverride"],
  memberPolicyStore: [
    "loadMemberPolicy", "ensureMemberPolicyLoaded", "memberPolicySnapshot", "gateDecide",
    "setGroupPolicy", "setMemberRule", "deleteMemberRule", "migrateIgnoreList",
  ],
  identityStore: [
    "resetIdentityContext", "redactIdentitySource", "revokeIdentityAliases", "editIdentity",
    "loadIdentity", "observeIdentity", "resolveIdentityAlias", "resolveIdentityMentions",
    "observeResolvedIdentity", "activateLearnedAlias", "identityDisplayName", "identityAliases",
    "renderIdentityRoster", "identitySnapshot", "identityWritable", "flushIdentity",
  ],
  identityProjection: ["projectForModel"],
  initialPromptStore: [
    "initialPromptMaxChars", "normalizeInitialPromptText", "loadInitialPrompts", "saveInitialPrompts",
    "getInitialPrompt", "setInitialPrompt",
  ],
  memoryLearnerSession: [
    "learnerCollectors", "learnerWaiters", "queueMemoryTask", "runMemoryLearnerTurn",
    "ensureMemoryLearnerSession", "invalidateMemoryLearnerSession", "waitLearnerTurn",
  ],
  contextPreamble: ["withContextPreamble"],
  aliasMemory: ["appendAlias", "observeAliasEvidence"],
  participationV2: ["formatParticipationV2", "suggestQuietMsV2", "formatMemoryV2", "appendMemoryV2"],
  memoryCompressor: [
    "compressConversation", "memoryTick", "getMemoryContext", "startMemoryCompressor",
    "forgetConversationMemory", "forgetMemorySource",
  ],
  socialStateMachineV1: [
    "isSocialEnabled", "socialState", "isDirectAddress", "isDirectedAtAi", "isMustReplyText",
    "appendRecentMessage", "appendSummary", "buildContextBlock", "enterActive", "cancelSocialTimers",
    "cancelAllSocialTimers", "cleanupSocialForModeChange", "leaveActive",
  ],
  socialPromptsV1: ["buildBatchPrompt", "buildProbePrompt", "buildActiveExitPrompt", "triggerActiveDurationExit", "buildProactivePrompt"],
  socialLoopV1: [
    "armSocialTimer", "cancelSocialPhaseTimer", "randInt", "scheduleSocialReply", "socialLoopTick",
    "startSocialLoop", "flushSummaries",
  ],
  roleInjectStore: ["roleCardSignature", "roleInjectStore", "saveRoleInjectStore"],
  roleInject: [
    "roleRawContent", "roleHintForMode", "currentRoleHint", "isCjkLikeChar",
    "convertExampleSpacesToComma", "findCjkSpaceWarning", "findSplitBoundaryWarning", "roleForWake",
    "currentRoleHintV2",
  ],
  triggersV2: ["evaluateWakeTriggerV2", "readThroughSeqV2", "noteModelMessagesV2", "requestedReadThroughSeqV2", "acknowledgeMessagesV2"],
  timeSenseV2: [
    "pad2", "localClockText", "timeSenseCfg", "wakeReasonSeq", "findV2MessageBySeq", "buildTimeSenseLine",
    "buildWakeSnapshotV2", "replyTimingV2", "selfIdentityTextV2",
  ],
  wakePromptV2: ["formatInitialPromptV2", "buildWakePromptV2", "buildWakeReminderPromptV2", "sendWakePromptV2", "executeWakePromptV2"],
  schedulerV2: [
    "cancelPendingWakeV2", "cancelReplyCheckV2", "scheduleReplyCheckV2", "busyReasonV2",
    "isConversationBusyV2", "wakePriorityV2", "isDirectedWakeReason", "isTimerWakeReason",
    "scheduleWakeV2", "replayPendingWakeReasonsV2", "setupSleepTimerV2", "cancelProactiveCheckV2",
    "scheduleProactiveCheckV2", "clearSocialV2Timers", "clearAllSocialV2Timers",
  ],
  modeMemory: ["buildModeMemory"],
  modeDispatch: ["dispatchModeMessage"],
  inboundCommands: ["handleInboundCommand"],
  inboundFilter: ["prepareIncoming", "processIncoming"],
  pipelineAccept: ["acceptPipelineMessage"],
  pendingQuestions: [
    "cancelPendingEntry", "handlePendingAnswer", "registerPending", "clearPendingCompensations",
    "restorePendingCompensations", "getPendingCompensationCount",
  ],
  recallHandler: ["handleRecallNotice"],
  pokeHandler: ["handlePokeNotice"],
  archiveWiring: ["archiveSafely", "archiveIncoming", "archiveOutgoing"],
  dshModel: ["modelAppliedSessions", "nominalModel", "fetchModelCatalog", "ensureChatModel", "modelCatalogErrorLogged"],
  deliveryCursors: [
    "deliveryCursors", "pendingDeliveryReplays", "deliveryLocks", "runWithDeliveryLock",
    "loadDeliveryCursors", "saveDeliveryCursors", "markTurnStarted", "markTurnDelivered",
    "forgetDeliveryCursor", "completedTurnsFromRecords", "replayCompletedTurns", "handleSessionSnapshot",
    "replayDeferredDeliveries",
  ],
  usageRecorder: ["rememberModel", "recordSessionUsage", "recordSessionSnapshot", "sessionModels"],
  wakeLeases: ["pendingWakeLeaseTimers", "armPendingWakeLease", "disarmPendingWakeLease", "clearAllPendingWakeLeases"],
  sender: ["sendToQQ"],
  dshSession: ["sessionCreationPolicies", "sessionPromises", "ensureSession"],
  dshDeliver: ["promptQueues", "deliverPromptNow", "deliverPrompt", "processPromptQueue", "drainPromptQueue", "drainAllPromptQueues"],
  schedulerExecutor: [
    "schedulerDiagnostics", "schedulerSetTimer", "clearSchedulerTimer", "scheduleDelayedPrompt",
    "cancelDelayedSocialReplies", "cancelAllDelayedSocialReplies", "turnEngine", "schedulerRuntime",
    "schedulePrompt", "scheduleWakeTurn", "replayScheduledTurns", "failScheduledTurn",
    "suspendScheduledTurns", "cancelScheduledTurns", "cancelAllScheduledTurns", "scheduledTurnEvent",
    "settleScheduledTurn", "prepareScheduledSnapshot", "reconcileScheduledSnapshot",
  ],
  feedbackStore: ["readFeedbackEntries", "appendFeedbackEntry", "readToolLog", "appendToolLog", "redactSensitive", "sanitizeToolArgs"],
  dshEvents: [
    "dispatchSessionTask", "finishBackendTurn", "sendToolSucceededSessions", "v2TurnStartAt",
    "toolCallNames", "toolCallAt", "isSessionTurnBusy", "pendingSendToolCalls", "pendingWakeKeys",
    "turnLeaseNoted", "wakeConfigUpdatedKeys", "markReadCalledKeys", "wakeConfigMissCount",
    "trackTurnEvent", "pumpMux", "rebuildInFlightCollector", "sessionEvents", "dispatchStats",
    "checkStalledTurns",
  ],
  tokenHeal: ["applyHealedTokens", "syncTokenToFile", "healTokenIfStale"],
  snowlumaWs: ["startSnowlumaClient"],
};

function dependencies(context, names) {
  const view = {};
  for (const name of names) Object.defineProperty(view, name, {
    get: () => context[name], set: value => { context[name] = value; },
  });
  return view;
}

function provide(context, names, service) {
  for (const name of names) {
    if (!Object.hasOwn(service, name)) throw new Error(`服务未提供接口：${name}`);
    context[name] = service[name];
  }
  return service;
}

const app = {
  get ACTIVITY_LOG() { return ACTIVITY_LOG; },
  get APPROVE_WORDS() { return APPROVE_WORDS; },
  get BOUND_SESSION_ID_RE() { return BOUND_SESSION_ID_RE; },
  get CONVERSATION_TOKENS() { return CONVERSATION_TOKENS; },
  get DIRECTION_HINT() { return DIRECTION_HINT; },
  get DSH_CONTROL_TIMEOUT_MS() { return DSH_CONTROL_TIMEOUT_MS; },
  get FEEDBACK_FILE() { return FEEDBACK_FILE; },
  get CONVERSATIONS_FILE() { return CONVERSATIONS_FILE; },
  get MEMBER_POLICY_FILE() { return MEMBER_POLICY_FILE; },
  get INITIAL_PROMPTS_FILE() { return INITIAL_PROMPTS_FILE; },
  get IDENTITY_FILE() { return IDENTITY_FILE; },
  get KNOWN_AGENT_TOKENS() { return KNOWN_AGENT_TOKENS; },
  get memoryPool() { return memoryPool; },
  get REJECT_WORDS() { return REJECT_WORDS; },
  get ROLE_INJECT_MAX_CHARS_DEFAULT() { return ROLE_INJECT_MAX_CHARS_DEFAULT; },
  get ROLE_STATE_FILE() { return ROLE_STATE_FILE; },
  get ROOT() { return ROOT; },
  get SEND_TIMEOUT_MS() { return SEND_TIMEOUT_MS; },
  get SOCIAL_V2_FILE() { return SOCIAL_V2_FILE; },
  get SPACE_SPLIT_HINT() { return SPACE_SPLIT_HINT; },
  get STATE_DIR() { return STATE_DIR; },
  get STATE_FILE() { return STATE_FILE; },
  get STICKER_FILE() { return STICKER_FILE; },
  get TOOL_LOG_FILE() { return TOOL_LOG_FILE; },
  get appendActivity() { return appendActivity; },
  get cleanupTemp() { return cleanupTemp; },
  get clearInterval() { return clearInterval; },
  get clearTimeout() { return clearTimeout; },
  get compactModelMessage() { return compactModelMessage; },
  get console() { return console; },
  get convKey() { return convKey; },
  get describeAge() { return describeAge; },
  get discoverDshBaseUrl() { return discoverDshBaseUrl; },
  get encodeSelfKey() { return encodeSelfKey; },
  get fetch() { return fetch; },
  get forgetAgentToken() { return forgetAgentToken; },
  get hardenDir() { return hardenDir; },
  get hasKnownTokenFragment() { return hasKnownTokenFragment; },
  get http() { return http; },
  get inspectAudio() { return inspectAudio; },
  get loadOrCreateConsoleToken() { return loadOrCreateConsoleToken; },
  get log() { return log; },
  get modelCatalogInFlight() { return modelCatalogInFlight; }, set modelCatalogInFlight(v) { modelCatalogInFlight = v; },
  get modelSelectionEpoch() { return modelSelectionEpoch; }, set modelSelectionEpoch(v) { modelSelectionEpoch = v; },
  get process() { return process; },
  get processAudioVolume() { return processAudioVolume; },
  get readActivityTail() { return readActivityTail; },
  get redactKnownTokensOnly() { return redactKnownTokensOnly; },
  get redactSensitiveText() { return redactSensitiveText; },
  get releaseLock() { return releaseLock; },
  get rememberAgentToken() { return rememberAgentToken; },
  get renderPatch() { return renderPatch; },
  get roleInjectMaxChars() { return roleInjectMaxChars; }, set roleInjectMaxChars(v) { roleInjectMaxChars = v; },
  get safeFetchBuffer() { return safeFetchBuffer; },
  get sanitizeUntrustedText() { return sanitizeUntrustedText; },
  get setInterval() { return setInterval; },
  get setTimeout() { return setTimeout; },
  get sleep() { return sleep; },
  get state() { return state; }, set state(v) { state = v; },
  get stateDirHardened() { return stateDirHardened; }, set stateDirHardened(v) { stateDirHardened = v; },
  get text() { return text; },
  get withTimeout() { return withTimeout; },
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STATE_DIR = path.join(ROOT, 'state');
const STATE_FILE = path.join(STATE_DIR, 'sessions.json');
const ROLE_STATE_FILE = path.join(STATE_DIR, 'current-role.json');
const POOL_FILE = path.join(STATE_DIR, 'pool', 'items.jsonl');

const memoryPool = createMemoryPool({ file: POOL_FILE });
const MEMORY_SESSION_FILE = path.join(STATE_DIR, 'memory-session.json');
const SOCIAL_V2_FILE = path.join(STATE_DIR, 'social-v2.json');

const INITIAL_PROMPTS_FILE = path.join(STATE_DIR, 'initial-prompts.json');
const CONVERSATIONS_FILE = path.join(STATE_DIR, 'conversations.json');
const MEMBER_POLICY_FILE = path.join(STATE_DIR, 'member-policy.json');
const IDENTITY_FILE = path.join(STATE_DIR, 'identity.json');
const STICKER_FILE = path.join(STATE_DIR, 'stickers.json');
const FEEDBACK_FILE = path.join(STATE_DIR, 'feedback.json');
const TOOL_LOG_FILE = path.join(STATE_DIR, 'tool-calls.jsonl');
const TOKEN_USAGE_FILE = path.join(STATE_DIR, 'token-usage.jsonl');
const ACTIVITY_LOG = path.join(STATE_DIR, 'qq-activity.log');
const BRIDGE_LOG = path.join(STATE_DIR, 'bridge.log');

const loadOrCreateConsoleToken = createConsoleTokenLoader({ stateDir: STATE_DIR, atomicWriteText });

const readActivityTail = createActivityTailReader(ACTIVITY_LOG);

const ROLE_INJECT_MAX_CHARS_DEFAULT = 8000;
let roleInjectMaxChars = ROLE_INJECT_MAX_CHARS_DEFAULT;

const { applyRoleInjectLimit, roleFilePath, firstMeaningfulLine, roleWarnings, roleSummaries, validateRoleName, validateRoleContent, readRoleContent, writeRoleContent, ROLE_CONTENT_MAX_BYTES, ROLE_NAME_MAX, ROLES_DIR } = provide(app, services.roleCards, createRoleCards(dependencies(app, [
  "ROLE_INJECT_MAX_CHARS_DEFAULT", "ROOT", "listRoles", "roleInjectMaxChars", "sanitizeRoleName",
])));

const { knownPresetName, presetSourceYaml, dshHomeDir, installedPresetYaml, syncInstalledPreset, readPresetPromptText, presetBackupPrefix, backupPresetFile, listPresetBackups, presetStatus, PRESET_BACKUP_DIR, PRESET_NAMES } = provide(app, services.presetPrompts, createPresetPrompts(dependencies(app, [
  "ROOT", "STATE_DIR", "process", "renderPatch",
])));

const SPACE_SPLIT_HINT = '想分多条消息时用空格分隔；不想分条就不要加空格，用标点连接。注意：中英文/数字之间的空格也会被当作分条信号。';

const DIRECTION_HINT = '注意：消息里的 [引用 某人：...] 表示这句话是在回应被引用的人；引用的是你的消息才是在找你，引用别人时别默认是在找你。';

const agentTokenRegistry = createAgentTokenRegistry({ max: 512 });
const KNOWN_AGENT_TOKENS = agentTokenRegistry.known;
const CONVERSATION_TOKENS = agentTokenRegistry.byConversation;

const { rememberAgentToken, forgetAgentToken, hasKnownTokenFragment, redactSensitiveText, redactKnownTokensOnly } = createTokenAudit({ registry: agentTokenRegistry, sensitiveRe: SENSITIVE_RE });

let modelCatalogInFlight = null;

let modelSelectionEpoch = 0;

const appendActivity = createActivityLog({ file: ACTIVITY_LOG, maxLines: 500, redact: (text) => redactSensitiveText(text) });

const { listRoles, readRoleState, writeRoleState, sanitizeRoleName } = provide(app, services.roleState, createRoleState(dependencies(app, [
  "ROLE_STATE_FILE", "ROOT",
])));

let state = { sessions: {} };

const { loadState, saveState } = provide(app, services.sessionStore, createSessionStore(dependencies(app, ["STATE_FILE", "log", "state"])));

const LOCK_FILE = path.join(STATE_DIR, 'bridge.lock');

const { acquireLock, releaseLock } = createInstanceLock({
  lockFile: LOCK_FILE,
  configFile: path.join(ROOT, 'config.json'),
  readJsonSafe,
  proc: process,
  execFileSync,
  error: (msg) => console.error(msg),
});

const log = createBridgeLog({ file: BRIDGE_LOG, maxLines: 2000, redact: (text) => redactSensitiveText(text), console });

const { sleep, withTimeout } = createAsyncHelpers({ setTimeout, clearTimeout });
const SEND_TIMEOUT_MS = 15000;

const DSH_CONTROL_TIMEOUT_MS = 15000;

const APPROVE_WORDS = new Set(['通过', '同意', '允许', '批准', 'yes', 'y', 'approve', 'ok']);
const REJECT_WORDS = new Set(['拒绝', '不同意', '不允许', '驳回', 'no', 'n', 'reject', 'deny']);

let stateDirHardened = null;

function assembleVoice() {

  provide(app, services.voiceConfig, createVoiceConfig(dependencies(app, ["ROOT", "cfg", "process"])));

  provide(app, services.voiceBudget, createVoiceBudget(dependencies(app, ["getSocialV2State", "saveSocialV2State"])));

  provide(app, services.voiceSender, createVoiceSender(dependencies(app, [
    "appendActivity", "assertOutboundAuditOk", "captureSendGuard", "cfg", "cleanupTemp",
    "enqueueOutbound", "fetch", "inspectAudio", "log", "processAudioVolume", "recordVoiceSentV2",
    "resolveVoicePathForV2", "voiceCfg", "withVoiceBudget",
  ])));
}

function assembleSticker() {

  provide(app, services.stickerStore, createStickerStore(dependencies(app, [
    "STICKER_FILE", "bot", "cfg", "log", "onebotHttpAction", "stickerEntries", "stickerStoreWritable",
    "stickerSyncedAt",
  ])));

  provide(app, services.stickerSender, createStickerSender(dependencies(app, [
    "MAX_MEDIA_BYTES", "MEDIA_FETCH_ALLOW_PORTS", "bot", "captureSendGuard", "cfg", "enqueueOutbound",
    "fetchFaceMedia", "fetchOneBotImage", "gateDecide", "getSocialV2State", "identityDisplayName",
    "identitySnapshot", "log", "onebotHttpAction", "randInt", "resolveIdentityAlias", "safeFetchBuffer",
    "saveStickerStoreSafe", "selfUserId", "socialV2", "stickerEntries", "syncStickerLibrary",
  ])));
}

function assembleDshLifecycle() {

  provide(app, services.conversationPolicy, createConversationPolicy(dependencies(app, [
    "DSH_CONTROL_TIMEOUT_MS", "STATE_DIR", "activeWaits", "api", "backendRuntime", "cancelPendingEntry",
    "cancelScheduledTurns", "cancelSocialTimers", "cfg", "clearSocialV2Timers", "clearTimeout",
    "closedAgentPreset", "collectors", "currentMode", "disarmPendingWakeLease", "drainPromptQueue",
    "dshDefaultPreset", "dshPresetIds", "feedbackTimes", "forgetDeliveryCursor", "lastSendFailed",
    "listConversationOverrides", "log", "markReadCalledKeys", "modeKnown", "modelAppliedSessions",
    "pending", "pendingSendToolCalls", "pendingWakeKeys", "queuedHintAt", "rememberAgentToken",
    "resetOutbound", "reverse", "saveSocialV2State", "saveState", "sendToolSucceededSessions",
    "sessionCreationPolicies", "sessionModels", "sessionPromises", "social", "socialV2", "state",
    "toolCallNames", "turnLeaseNoted", "turnNoticeTimes", "v2TurnStartAt", "wakeConfigMissCount",
    "wakeConfigUpdatedKeys", "withTimeout",
  ])));

  provide(app, services.outbox, createOutbox(dependencies(app, [
    "cfg", "currentMode", "deliverPrompt", "log", "modeAllowed", "sendToQQ", "setTimeout",
  ])));

  provide(app, services.dshWatch, createDshWatch(dependencies(app, [
    "api", "cancelAllScheduledTurns", "cfg", "cleanupSocialForModeChange", "clearAllSocialV2Timers",
    "currentMode", "discoverDshBaseUrl", "drainAllPromptQueues", "dshCheckStarted", "dshPresetIds",
    "dshReady", "flushQueue", "lastMode", "log", "modeForKey", "reconcileSessionPolicies", "refreshMode",
    "refreshPresetList", "replayDeferredDeliveries", "replayScheduledTurns",
    "restorePendingCompensations", "scheduleProactiveCheckV2", "setInterval", "setupSleepTimerV2",
    "socialV2",
  ])));
}

async function assembleHttp() {

  provide(app, services.toolGate, createToolGate(dependencies(app, [
    "appendActivity", "cfg", "conversationEpoch", "currentMode", "gateDecide", "hasKnownTokenFragment",
    "isSessionAllowedInCurrentMode", "log", "modeAdapterForKey", "modeAllowed", "modeForKey",
    "readRoleState", "selfUserId", "sessionPolicy", "social", "socialV2", "state", "turnEngine",
  ])));

  provide(app, services.consoleServer, await createConsoleServer(app));
}

function assembleSendV2() {
  provide(app, services.outbound, createOutbound(dependencies(app, [
    "SEND_TIMEOUT_MS", "archiveOutgoing", "assertGroupMember", "bot", "captureSendGuard", "cfg",
    "conversationEpoch", "gateDecide", "getSocialV2State", "hasKnownTokenFragment", "identityDisplayName",
    "identitySnapshot", "lastSendFailed", "log", "modeAdapterForKey", "modeForKey", "onebotHttpAction",
    "onebotSend", "redactKnownTokensOnly", "redactSensitiveText", "rememberSendChain",
    "resolveIdentityAlias", "resolveReplyTargetV2", "selfUserId", "sendChainFor", "shouldAuditKey",
    "singleLineForQQ", "sleep", "socialV2", "splitByCjkSpaces", "splitLongSegment", "state", "text",
    "turnEngine", "v2ToolEnabled", "withTimeout",
  ])));

  provide(app, services.sendTimeline, createSendTimeline(dependencies(app, [
    "assertGroupMember", "bot", "cfg", "enqueueOutbound", "gateDecide", "getSocialV2State", "log",
    "onebotHttpAction", "randInt", "resolveIdentityAlias", "resolveReplyTargetV2", "selfUserId",
    "singleLineForQQ", "socialV2", "splitByCjkSpaces", "splitLongSegment",
  ])));

  provide(app, services.senderV2, createSenderV2(dependencies(app, [
    "appendActivity", "cfg", "enqueueOutbound", "log", "modeForKey", "redactKnownTokensOnly",
    "redactSensitiveText", "sendToQQ", "shouldBlockSilentReply",
  ])));

  provide(app, services.sendGuard, createSendGuard(dependencies(app, [
    "appendActivity", "cfg", "conversationEpoch", "currentMode", "gateDecide", "hasKnownTokenFragment",
    "isSessionAllowedInCurrentMode", "log", "modeAdapterForKey", "modeAllowed", "modeForKey",
    "readRoleState", "selfUserId", "sessionPolicy", "social", "socialV2", "state", "turnEngine",
  ])));
}

function assembleSocialV2Store() {

  provide(app, services.wakeConfigV2, createWakeConfigV2(dependencies(app, [
    "cfg", "clearSchedulerTimer", "clearTimeout", "log", "saveSocialV2State", "schedulerRuntime",
    "setupSleepTimerV2", "socialV2",
  ])));

  provide(app, services.socialV2Store, createSocialV2Store(dependencies(app, [
    "MAX_SEEN_MESSAGE_IDS", "SOCIAL_V2_FILE", "cfg", "clearTimeout", "defaultWakeConfigV2",
    "ensureWakeableV2", "log", "memoryPool", "normalizeSpeakerIdsV2", "observeIdentity",
    "pickWakeTriggersV2", "redactKnownTokensOnly", "refreshDefaultWakeConfigV2", "rememberAgentToken",
    "resolveIdentityAlias", "scheduleProactiveCheckV2", "setTimeout", "setupSleepTimerV2", "socialV2",
    "state",
  ])));
}

function assembleConversationStores() {

  provide(app, services.conversationStore, createConversationStore(dependencies(app, [
    "CONVERSATIONS_FILE", "appendActivity", "armSocialTimer", "cfg", "closedAgentPreset",
    "isSocialEnabled", "log", "modeForKey", "resolvePresetName", "retireSession",
    "scheduleProactiveCheckV2", "sessionPolicy", "setupSleepTimerV2",
  ])));

  provide(app, services.memberPolicyStore, createMemberPolicyStore(dependencies(app, [
    "MEMBER_POLICY_FILE", "appendActivity", "cfg", "currentMode", "log", "modeForKey",
  ])));
  provide(app, services.identityStore, createIdentityStore(dependencies(app, [
    "IDENTITY_FILE", "cfg", "clearTimeout", "describeAge", "gateDecide", "lastSeenAt", "length", "log",
    "sanitizeUntrustedText", "setTimeout",
  ])));
  provide(app, services.identityProjection, createIdentityProjection(dependencies(app, ["cfg", "identityDisplayName", "identitySnapshot"])));

  provide(app, services.initialPromptStore, createInitialPromptStore(dependencies(app, [
    "INITIAL_PROMPTS_FILE", "cfg", "initialPrompts", "initialPromptsWritable", "log",
  ])));
}

function assembleMemory() {
  provide(app, services.memoryLearnerSession, createMemoryLearnerSession(dependencies(app, [
    "MEMORY_SESSION_FILE", "STATE_DIR", "api", "cfg", "clearTimeout", "ensureChatModel",
    "learnerSessions", "log", "memoryLearnerSessionId", "modelAppliedSessions", "resolvePresetName",
    "setTimeout", "socialV2", "stopRetiredSessionWork",
  ])));
  provide(app, services.contextPreamble, createContextPreamble());
  provide(app, services.aliasMemory, createAliasMemory(dependencies(app, [
    "activateLearnedAlias", "cfg", "identityWritable", "log", "memoryPool", "termsWritable",
  ])));

  provide(app, services.participationV2, createParticipationV2(dependencies(app, [
    "appendActivity", "cfg", "gateDecide", "identityDisplayName", "identitySnapshot", "isDirectedAtAi",
    "log", "redactKnownTokensOnly", "resolveIdentityAlias", "sanitizeUntrustedText", "saveSocialV2State",
    "selfUserId", "socialV2", "turnEngine",
  ])));

  provide(app, services.memoryCompressor, createMemoryCompressor(dependencies(app, [
    "ACTIVITY_LOG", "SOCIAL_V2_FILE", "STATE_DIR", "cfg", "compressCursor", "dshReady",
    "forgetLightMemory", "formatMemoryV2", "gateDecide", "getSocialV2State",
    "invalidateMemoryLearnerSession", "log", "memoryIndex", "memoryPool", "messageArchive",
    "modeForKey", "queueMemoryTask", "redactIdentitySource", "redactKnownTokensOnly",
    "removeMemoryView", "resolveIdentityAlias", "runMemoryLearnerTurn", "sanitizeUntrustedText",
    "saveSocialV2State", "selfUserId", "setInterval", "socialV2", "state", "terms", "writeMemoryView",
  ])));
  app.memoryAPI = createMemoryAPI(dependencies(app, [
    "SOCIAL_V2_FILE", "appendActivity", "appendAlias", "appendMemoryV2", "archiveIncoming", "cfg",
    "compressCursor", "defaultWakeConfigV2", "forgetConversationMemory", "forwardMediaRefs",
    "gateDecide", "getMemoryContext", "getSocialV2State", "identityDisplayName", "identitySnapshot",
    "invalidateMemoryLearnerSession", "log", "memoryIndex", "memoryPool", "messageArchive",
    "messageMediaStore", "modeAdapterForKey", "queued", "removeLightMemoryItem", "removeMemoryView",
    "replyInfoCache", "resetIdentityContext", "resolveIdentityAlias", "retireSession",
    "revokeIdentityAliases", "saveSocialV2State", "saveState", "seenForwardIds", "selfUserId",
    "social", "socialV2", "state", "terms", "turnEngine",
  ]));
}

function assembleSimulationV1() {

  provide(app, services.socialStateMachineV1, createSocialStateMachineV1(dependencies(app, [
    "armSocialTimer", "cancelAllDelayedSocialReplies", "cancelDelayedSocialReplies",
    "cancelSocialPhaseTimer", "cfg", "clearTimeout", "currentMode", "gateDecide", "getSocialV2State",
    "identityAliases", "mediaHintFor", "messageMediaStore", "modeForKey", "promptQueues", "randInt",
    "sanitizeUntrustedText", "saveSocialV2State", "selfNickname", "selfUserId", "social", "socialV2",
  ])));

  provide(app, services.socialPromptsV1, createSocialPromptsV1(dependencies(app, [
    "DIRECTION_HINT", "SPACE_SPLIT_HINT", "armSocialTimer", "buildContextBlock", "cancelSocialTimers",
    "cfg", "currentRoleHint", "gateDecide", "getSocialV2State", "log", "mediaHintFor",
    "sanitizeUntrustedText", "saveSocialV2State", "scheduleSocialReply", "selfUserId", "socialV2",
  ])));

  provide(app, services.socialLoopV1, createSocialLoopV1(dependencies(app, [
    "appendSummary", "buildBatchPrompt", "buildContextBlock", "buildProactivePrompt", "buildProbePrompt",
    "cfg", "clearInterval", "clearSchedulerTimer", "currentRoleHint", "deliverPrompt", "enterActive",
    "gateDecide", "getSocialV2State", "isMustReplyText", "isSessionAllowedInCurrentMode", "isSocialEnabled",
    "leaveActive", "log", "mediaHintFor", "sanitizeUntrustedText", "saveSocialV2State",
    "scheduleDelayedPrompt", "schedulerSetTimer", "selfUserId", "social", "socialState", "socialV2",
    "state", "triggerActiveDurationExit",
  ])));
}

function assembleRoles() {

  provide(app, services.roleInjectStore, createRoleInjectStore(dependencies(app, [
    "ROLES_DIR", "STATE_DIR", "log", "readRoleState", "sanitizeRoleName",
  ])));

  provide(app, services.roleInject, createRoleInject(dependencies(app, [
    "ROLES_DIR", "ROLE_STATE_FILE", "cfg", "readRoleState", "roleCardSignature", "roleInjectMaxChars",
    "roleInjectStore", "sanitizeRoleName", "saveRoleInjectStore", "state",
  ])));
}

function assembleWakeV2() {

  provide(app, services.triggersV2, createTriggersV2(dependencies(app, [
    "gateDecide", "identityAliases", "isDirectedAtAi", "selfNickname", "selfUserId", "socialV2",
  ])));

  provide(app, services.timeSenseV2, createTimeSenseV2(dependencies(app, [
    "cfg", "compactModelMessage", "describeAge", "gateDecide", "getSocialV2State", "readThroughSeqV2",
    "selfDisplayName", "selfUserId", "socialV2", "suggestQuietMsV2", "v2ToolEnabled",
  ])));

  provide(app, services.wakePromptV2, createWakePromptV2(dependencies(app, [
    "armPendingWakeLease", "backendRuntime", "buildTimeSenseLine", "cancelReplyCheckV2", "cfg",
    "clearSchedulerTimer", "clearTimeout", "deliverPrompt", "describeAge", "disarmPendingWakeLease",
    "findV2MessageBySeq", "formatParticipationV2", "gateDecide", "getInitialPrompt", "getMemoryContext",
    "getSocialV2State", "identityDisplayName", "initialPromptMaxChars", "isSessionAllowedInCurrentMode",
    "log", "modeForKey", "pendingWakeKeys", "readRoleState", "renderIdentityRoster", "replyTimingV2",
    "roleForWake", "sanitizeUntrustedText", "saveSocialV2State", "scheduleWakeTurn", "schedulerRuntime",
    "selfIdentityTextV2", "selfUserId", "setupSleepTimerV2", "socialV2", "stickerEntries",
    "wakeReasonSeq",
  ])));

  provide(app, services.schedulerV2, createSchedulerV2(dependencies(app, [
    "TURN_BUSY_LEASE_MS", "cancelScheduledTurns", "cfg", "clearSchedulerTimer", "clearTimeout",
    "collectors", "ensureWakeableV2", "getSocialV2State", "isSessionAllowedInCurrentMode",
    "isSessionTurnBusy", "log", "markReadCalledKeys", "messageMediaStore", "modeForKey",
    "pendingWakeKeys", "promptQueues", "scheduleWakeTurn", "schedulerRuntime", "schedulerSetTimer",
    "sendWakePromptV2", "setTimeout", "socialV2", "state", "turnEngine", "turnLeaseNoted",
    "v2TurnStartAt", "wakeConfigMissCount", "wakeConfigUpdatedKeys",
  ])));
}

function assembleInbound() {

  provide(app, services.modeMemory, createModeMemory(dependencies(app, ["cfg", "memoryAPI", "modeForKey"])));
  provide(app, services.modeDispatch, createModeDispatch(dependencies(app, [
    "DIRECTION_HINT", "SPACE_SPLIT_HINT", "appendActivity", "appendRecentMessage",
    "appendSocialV2Message", "appendSummary", "backendRuntime", "buildContextBlock", "cfg",
    "currentMode", "currentRoleHint", "deliverPrompt", "dshReady", "enterActive",
    "evaluateWakeTriggerV2", "gateDecide", "getSocialV2State", "isDirectAddress", "isSocialEnabled",
    "log", "mediaHintFor", "modeForKey", "renderIdentityRoster", "sanitizeUntrustedText",
    "saveSocialV2State", "scheduleSocialReply", "scheduleWakeV2", "scriptRunner", "sendQueueHintOnce",
    "sendToQQ", "socialState", "socialV2", "triggerActiveDurationExit",
  ])));
  provide(app, services.inboundCommands, createInboundCommands(dependencies(app, [
    "DSH_CONTROL_TIMEOUT_MS", "ROOT", "api", "cancelPendingEntry", "cancelSocialTimers",
    "clearSocialV2Timers", "clearTimeout", "collectors", "currentMode", "drainPromptQueue",
    "forgetAgentToken", "forgetConversationMemory", "forgetDeliveryCursor", "log", "markReadCalledKeys",
    "messageMediaStore", "modeAllowed", "modelAppliedSessions", "pending", "pendingSendToolCalls",
    "pendingWakeKeys", "queued", "queuedHintAt", "readRoleState", "retireSession", "reverse",
    "sanitizeRoleName", "saveSocialV2State", "saveState", "seenForwardIds", "sendToQQ",
    "sendToolSucceededSessions", "sessionEpoch", "sessionPromises", "social", "socialV2", "state",
    "toolCallNames", "turnLeaseNoted", "v2TurnStartAt", "wakeConfigMissCount", "wakeConfigUpdatedKeys",
    "withTimeout", "writeRoleState",
  ])));
  provide(app, services.inboundFilter, createInboundFilter(dependencies(app, [
    "MAX_MEDIA_STORE_PER_KEY", "cfg", "convKey", "currentMode", "dispatchModeMessage", "gateDecide",
    "handleInboundCommand", "handlePendingAnswer", "isQuoteTargetSelf",
    "isSessionAllowedInCurrentMode", "log", "memoryAPI", "messageMediaStore", "modeAllowed",
    "modeForKey", "observeIdentity", "pending", "readRoleState", "scriptRunner", "sendToQQ",
  ])));
  provide(app, services.pipelineAccept, createPipelineAccept(dependencies(app, [
    "convKey", "gateDecide", "identityAliases", "identityDisplayName", "observeAliasEvidence",
    "observeResolvedIdentity", "prepareIncoming", "processIncoming", "resolveGroupMemberName",
    "resolveIdentityAlias", "resolveIdentityMentions", "resolveReplyInfo", "selfUserId", "socialV2",
  ])));

  provide(app, services.pendingQuestions, createPendingQuestions(dependencies(app, [
    "APPROVE_WORDS", "REJECT_WORDS", "api", "appendActivity", "cfg", "clearTimeout", "log", "pending",
    "reverse", "saveState", "sendToQQ", "setTimeout", "shutdownRequested", "state", "withTimeout",
  ])));

  provide(app, services.recallHandler, createRecallHandler(dependencies(app, [
    "archiveSafely", "convKey", "log", "messageMediaStore", "replyInfoCache", "saveSocialV2State",
    "seenForwardIds", "socialV2",
  ])));

  provide(app, services.pokeHandler, createPokeHandler(dependencies(app, [
    "appendActivity", "appendSocialV2Poke", "cfg", "convKey", "currentMode", "gateDecide",
    "getSocialV2State", "modeForKey", "readRoleState", "resolveGroupMemberName", "saveSocialV2State",
    "scheduleWakeV2", "socialV2",
  ])));
}

async function main() {

  Object.defineProperties(app, Object.getOwnPropertyDescriptors({
    get ACTIVE_WAIT_LEASE_MS() { return ACTIVE_WAIT_LEASE_MS; },
    get DELIVERY_CURSOR_FILE() { return DELIVERY_CURSOR_FILE; },
    get MAX_MEDIA_BYTES() { return MAX_MEDIA_BYTES; },
    get MAX_MEDIA_COUNT() { return MAX_MEDIA_COUNT; },
    get MAX_MEDIA_PIXELS() { return MAX_MEDIA_PIXELS; },
    get MAX_MEDIA_STORE_PER_KEY() { return MAX_MEDIA_STORE_PER_KEY; },
    get MAX_SEEN_MESSAGE_IDS() { return MAX_SEEN_MESSAGE_IDS; },
    get MEDIA_FETCH_ALLOW_PORTS() { return MEDIA_FETCH_ALLOW_PORTS; },
    get RESTORED_TURN_GRACE_MS() { return RESTORED_TURN_GRACE_MS; },
    get SILENT_TURN_TIMEOUT_MS() { return SILENT_TURN_TIMEOUT_MS; },
    get TURN_BUSY_LEASE_MS() { return TURN_BUSY_LEASE_MS; },
    get activeWaits() { return activeWaits; },
    get api() { return api; },
    get assertGroupMember() { return assertGroupMember; },
    get bot() { return bot; },
    get cfg() { return cfg; },
    get closedAgentPreset() { return closedAgentPreset; }, set closedAgentPreset(v) { closedAgentPreset = v; },
    get collectors() { return collectors; },
    get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; },
    get dshCheckStarted() { return dshCheckStarted; }, set dshCheckStarted(v) { dshCheckStarted = v; },
    get dshDefaultPreset() { return dshDefaultPreset; }, set dshDefaultPreset(v) { dshDefaultPreset = v; },
    get dshPresetIds() { return dshPresetIds; }, set dshPresetIds(v) { dshPresetIds = v; },
    get dshReady() { return dshReady; }, set dshReady(v) { dshReady = v; },
    get feedbackTimes() { return feedbackTimes; },
    get fetchFaceMedia() { return fetchFaceMedia; },
    get fetchMediaData() { return fetchMediaData; },
    get fetchOneBotImage() { return fetchOneBotImage; },
    get findMessageMedia() { return findMessageMedia; },
    get forwardMediaKey() { return forwardMediaKey; },
    get forwardMediaRefs() { return forwardMediaRefs; },
    get getImageDimensions() { return getImageDimensions; },
    get initialPrompts() { return initialPrompts; },
    get initialPromptsWritable() { return initialPromptsWritable; }, set initialPromptsWritable(v) { initialPromptsWritable = v; },
    get isQuoteTargetSelf() { return isQuoteTargetSelf; },
    get lastForcedAgentStickerSync() { return lastForcedAgentStickerSync; }, set lastForcedAgentStickerSync(v) { lastForcedAgentStickerSync = v; },
    get lastMode() { return lastMode; }, set lastMode(v) { lastMode = v; },
    get lastSendFailed() { return lastSendFailed; },
    get lastSendSucceeded() { return lastSendSucceeded; },
    get learnerSessions() { return learnerSessions; },
    get mediaHintFor() { return mediaHintFor; },
    get messageArchive() { return messageArchive; },
    get messageMediaStore() { return messageMediaStore; },
    get mimeFromBuffer() { return mimeFromBuffer; },
    get mimeFromUrl() { return mimeFromUrl; },
    get modeKnown() { return modeKnown; }, set modeKnown(v) { modeKnown = v; },
    get onebotHttpAction() { return onebotHttpAction; },
    get onebotSend() { return onebotSend; },
    get pending() { return pending; },
    get priceTable() { return priceTable; },
    get rememberForwardMedia() { return rememberForwardMedia; },
    get rememberSendChain() { return rememberSendChain; },
    get replyInfoCache() { return replyInfoCache; },
    get resolveGroupMemberName() { return resolveGroupMemberName; },
    get resolveMediaList() { return resolveMediaList; },
    get resolveReplyInfo() { return resolveReplyInfo; },
    get resolveReplyTargetV2() { return resolveReplyTargetV2; },
    get reverse() { return reverse; },
    get selfDisplayName() { return selfDisplayName; }, set selfDisplayName(v) { selfDisplayName = v; },
    get selfNickname() { return selfNickname; }, set selfNickname(v) { selfNickname = v; },
    get selfUserId() { return selfUserId; }, set selfUserId(v) { selfUserId = v; },
    get sendChainFor() { return sendChainFor; },
    get sessionEpoch() { return sessionEpoch; }, set sessionEpoch(v) { sessionEpoch = v; },
    get singleLineForQQ() { return singleLineForQQ; },
    get terms() { return terms; },
    get termsWritable() { return termsWritable; },
    get memoryLearnerSessionId() { return memoryLearnerSessionId; }, set memoryLearnerSessionId(v) { memoryLearnerSessionId = v; },
    get MEMORY_SESSION_FILE() { return MEMORY_SESSION_FILE; },
    get snowlumaHealthSnapshot() { return snowlumaHealthSnapshot; },
    get social() { return social; },
    get socialV2() { return socialV2; },
    get splitByCjkSpaces() { return splitByCjkSpaces; },
    get splitLongSegment() { return splitLongSegment; },
    get stickerEntries() { return stickerEntries; }, set stickerEntries(v) { stickerEntries = v; },
    get stickerStoreWritable() { return stickerStoreWritable; },
    get stickerSyncedAt() { return stickerSyncedAt; }, set stickerSyncedAt(v) { stickerSyncedAt = v; },
    get toModelMedia() { return toModelMedia; },
    get tokenLedger() { return tokenLedger; },
  }));
  const cfg = loadConfig({
    configFile: path.join(ROOT, 'config.json'),
    readJsonSafe,
    discoverDshLaunchToken,
    log,
    roleInjectMaxCharsDefault: ROLE_INJECT_MAX_CHARS_DEFAULT,
  });
  roleInjectMaxChars = applyRoleInjectLimit(cfg.role.maxInjectChars);
  if (roleInjectMaxChars !== cfg.role.maxInjectChars) {
    log(`人格注入上限已按范围校正为 ${roleInjectMaxChars} 字符（配置值 ${cfg.role.maxInjectChars}，允许 1000~20000）`);
  }
  fs.mkdirSync(STATE_DIR, { recursive: true });
  stateDirHardened = hardenStateDirAcl({ dir: STATE_DIR, hardenDir, manualDirCommand, log });
  acquireLock();
  loadState();

  const ctx = createAppContext({ root: ROOT, cfg, log });

  const messageArchive = cfg.archive.enabled
    ? ctx.register('archive', createMessageArchive({
      dir: ctx.paths.archive, log, onRedact: (key, id) => app.forgetMemorySource(key, id), maxShardBytes: cfg.archive.maxShardMb * 1024 * 1024,
    }))
    : null;
  if (messageArchive) log(`消息池 archive 已启用：${path.relative(ROOT, ctx.paths.archive)}（全量原文，只追加）`);

  if (messageArchive) {
    startArchiveRetention({
      archive: messageArchive,
      retentionDays: cfg.archive.retentionDays,
      cursorFor: compressCursorFrom(ctx.stores),
      log,
      timers: { setTimeout, setInterval, clearTimeout, clearInterval },
    });
  }

  const compressCursor = ctx.register('compressCursor', createCompressCursor({ file: ctx.paths.compressCursors }));
  app.compressCursor = compressCursor;
  app.writeMemoryView = (o) => writeMemoryView({ dir: ctx.paths.views, ...o });
  app.removeMemoryView = (o) => removeMemoryView({ dir: ctx.paths.views, ...o });
  app.memoryIndex = createMemoryIndex({ dir: ctx.paths.index, DatabaseSync: cfg.memory.enabled ? await loadSqlite() : null, log });

  const { archiveSafely, archiveIncoming, archiveOutgoing } = provide(app, services.archiveWiring, createArchiveWiring(dependencies(app, [
    "log", "messageArchive",
  ])));

  let termsWritable = true;
  const terms = createTerms({ pool: memoryPool, file: POOL_FILE, legacyFile: path.join(STATE_DIR, 'slang.json'), config: () => cfg.memory.terms, sanitize: (text) => app.sanitizeUntrustedText(app.redactKnownTokensOnly(text)) });
  try { terms.migrate(); }
  catch (error) { termsWritable = false; log(`⚠️ 词汇记忆迁移失败，保留原文件并停止写入：${error.message}`); }
  const feedbackTimes = new Map();
  const learnerSessions = new Set();
  let memoryLearnerSessionId = null;

  let stickerEntries = [];
  let stickerStoreWritable = true;
  try {
    stickerEntries = loadStickerStore(STICKER_FILE);
  } catch (error) {
    stickerStoreWritable = false;
    log(`⚠️ 表情库读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
  }
  let stickerSyncedAt = 0;
  let lastForcedAgentStickerSync = 0;

  const { onebotHttpAction, onebotSend } = createOneBotHttp({
    cfg, fetch, log, hasKnownTokenFragment, escapeCqText,
    onSent: (kind, id, message, data, opts) => archiveOutgoing(convKey(kind, id), message, data, opts),
  });

  assembleVoice();

  assembleSticker();

  if (!cfg.allow.private.length && !cfg.allow.groups.length && cfg.allowAllWhenEmpty) {
    log('⚠️  白名单为空且 allowAllWhenEmpty=true：将转发所有私聊/群聊消息给 agent');
  } else if (!cfg.allow.private.length && !cfg.allow.groups.length) {

    log(`⚠️  白名单为空且 allowAllWhenEmpty=false：不会响应任何 QQ 消息。请在 config.json 填 allow.private / allow.groups，或在控制台 http://127.0.0.1:${cfg.consolePort} 填写白名单`);
  }

  if (!cfg.ownerQQ) {
    log('⚠️  未配置 ownerQQ：审批/管理命令/封闭 agent 模式将全部不可用。请在 config.json 或控制台「访问与安全」页填写管理员 QQ');
  }
  if (cfg.socialV2?.voice?.allowAbsolutePath === true) {

    log('ℹ️  socialV2.voice.allowAbsolutePath=true 已不再放宽 AI 通道：AI 发的语音始终只允许来自语音库（库外文件请用语音工具/CLI 发送）');
  }

  const api = new NodeApiClient(cfg.dsh.baseUrl, undefined, {
    token: cfg.dsh.authToken,

    tokenExplicit: cfg.dsh.authTokenExplicit === true,
    header: cfg.dsh.authHeader,
    prefix: cfg.dsh.authPrefix,

    allowRemote: cfg.dsh.allowRemote === true
  });

  const { nominalModel, fetchModelCatalog, ensureChatModel, modelCatalogErrorLogged } = provide(app, services.dshModel, createDshModel(dependencies(app, [
    "api", "cfg", "listConversationOverrides", "log", "modelSelectionEpoch", "resolveConversationMode",
    "reverse", "sleep",
  ])));

  const collectors = new Map();

  const activeWaits = new Map();

  const ACTIVE_WAIT_LEASE_MS = 15 * 60 * 1000;

  const TURN_BUSY_LEASE_MS = 15 * 60 * 1000;

  const RESTORED_TURN_GRACE_MS = 45 * 1000;
  const reverse = new Map();
  for (const [key, sessionId] of Object.entries(state.sessions)) reverse.set(sessionId, key);

  const DELIVERY_CURSOR_FILE = path.join(STATE_DIR, 'delivery-cursors.json');

  const { runWithDeliveryLock, loadDeliveryCursors, saveDeliveryCursors, markTurnStarted, markTurnDelivered, forgetDeliveryCursor, completedTurnsFromRecords, replayCompletedTurns, handleSessionSnapshot, replayDeferredDeliveries, deliveryCursors } = provide(app, services.deliveryCursors, createDeliveryCursors(dependencies(app, [
    "DELIVERY_CURSOR_FILE", "appendActivity", "cfg", "currentMode", "hasKnownTokenFragment", "isCurrentSession",
    "lastSendSucceeded", "log", "modeForKey", "modeKnown", "prepareScheduledSnapshot",
    "reconcileScheduledSnapshot", "recordSessionSnapshot", "reverse", "sendToQQ", "shouldAuditKey",
    "shouldBlockSilentReply",
  ])));

  loadDeliveryCursors();

  const priceTable = resolvePriceTable(cfg.pricing);
  const tokenLedger = createTokenLedger({
    file: TOKEN_USAGE_FILE,
    log: (...args) => log(...args),
    priceTable,

    resolveKey: (sessionId) => reverse.get(sessionId) ?? app.backendRuntime?.keyForSession(sessionId)
      ?? (learnerSessions.has(sessionId) || (memoryLearnerSessionId && sessionId === memoryLearnerSessionId)
        ? 'internal:记忆整理'
        : undefined)
  });

  const { rememberModel, recordSessionUsage, recordSessionSnapshot, sessionModels } = provide(app, services.usageRecorder, createUsageRecorder(dependencies(app, [
    "cfg", "log", "nominalModel", "rebuildInFlightCollector", "tokenLedger",
  ])));

  const { armPendingWakeLease, disarmPendingWakeLease, clearAllPendingWakeLeases } = provide(app, services.wakeLeases, createWakeLeases(dependencies(app, [
    "clearTimeout", "pendingWakeKeys", "setTimeout",
  ])));

  let dshReady = false;
  let dshCheckStarted = false;
  let currentMode = 'chat';
  let lastMode = currentMode;

  let modeKnown = false;

  let closedAgentPreset = '';

  let dshPresetIds = [];
  let dshDefaultPreset = '';
  assembleDshLifecycle();

  const {
    health: snowlumaHealth,
    noteUpstreamPacket, noteReceiveHealth, snowlumaHealthSnapshot,
    reportSnowlumaHealth, pollSnowlumaStatus, startSnowlumaWatch,
  } = createUpstreamHealth({ cfg, log, fetch, timers: { setTimeout, setInterval } });
  app.snowlumaHealth = snowlumaHealth;
  app.noteUpstreamPacket = noteUpstreamPacket;
  app.noteReceiveHealth = noteReceiveHealth;
  app.reportSnowlumaHealth = reportSnowlumaHealth;
  app.pollSnowlumaStatus = pollSnowlumaStatus;

  await assembleHttp();

  let sessionEpoch = 0;

  const pending = new Map();

  const {
    mimeFromBuffer, mimeFromUrl, getImageDimensions, base64FromMaybe, maxMediaBytesLimit, MAX_MEDIA_COUNT,
    MAX_MEDIA_BYTES, MEDIA_FETCH_ALLOW_PORTS, MAX_MEDIA_PIXELS, MAX_MEDIA_STORE_PER_KEY, modelMediaLimits, toModelMedia,
    isSafeLocalMediaPath, isProbablySafeImageFileRef, emojiCdnCandidates, emojiIdFromFileName, acceptImageBuffer, fetchOneBotImage,
    fetchFaceMedia, resolveMediaList, fetchMediaData, mediaHintFor, findMessageMedia,
  } = createInboundMedia({
    cfg, log,

    getBot: () => bot,
    getMode: () => currentMode,
    getSocialV2: () => socialV2,
    getSocialV2State: (key) => app.getSocialV2State(key),
    getMessageMediaStore: () => messageMediaStore,
    safeFetchBuffer: (...args) => safeFetchBuffer(...args),
    looksLikeImageBuffer: (...args) => looksLikeImageBuffer(...args),
    normalizeImageForModel: (...args) => normalizeImageForModel(...args),
    env: process.env,
  });

  const { sendChainKey, sendChainFor, rememberSendChain, lastSendSucceeded, lastSendFailed } = createSendQueue({

  });

  const { sendToQQ } = provide(app, services.sender, createSender(dependencies(app, ["cfg", "enqueueOutbound", "log", "modeAdapterForKey"])));

  const { singleLineForQQ, splitLongSegment, isCjkChar, splitByCjkSpaces } = createSplitter({

  });

  assembleSendV2();

  const { ensureSession } = provide(app, services.dshSession, createDshSession(dependencies(app, [
    "saveSocialV2State", "BOUND_SESSION_ID_RE", "DSH_CONTROL_TIMEOUT_MS", "STATE_DIR", "api", "cfg",
    "conversationEpoch", "dshPresetIds", "encodeSelfKey", "ensureChatModel", "getSocialV2State",
    "isCurrentSession", "isSessionAllowedInCurrentMode", "log", "modeForKey", "modePreset",
    "retireSession", "reverse", "saveState", "sessionEpoch", "sessionPolicy", "state", "withTimeout",
  ])));

  let selfNickname = 'deepseek';

  let selfDisplayName = '';
  let selfUserId = '';
  const SILENT_TURN_TIMEOUT_MS = 300000;
  const social = {
    states: new Map(),
    recentMessages: new Map(),
    pendingSummaries: new Map(),
    silentContext: new Map(),
    loopTimer: null,
    silentTurns: new Map(),
    pendingTimers: new Map(),
    exitingSessions: new Set()
  };

  const socialV2 = {
    conversations: new Map(),
    paused: false,

    storeReadOnlyReason: '',
  };

  const messageMediaStore = new Map();

  const MAX_SEEN_MESSAGE_IDS = 500;

  const { forwardMediaRefs, forwardMediaKey, rememberForwardMedia } = createForwardMediaRegistry();

  assembleSocialV2Store();

  const initialPrompts = new Map();
  let initialPromptsWritable = true;

  assembleConversationStores();

  assembleMemory();

  const { promptQueues, deliverPromptNow, deliverPrompt, processPromptQueue, drainPromptQueue, drainAllPromptQueues } = provide(app, services.dshDeliver, createDshDeliver(dependencies(app, [
    "QUEUE_MAX", "api", "auditAndSend", "backendRuntime", "buildModeMemory", "buildWakePromptV2",
    "buildWakeReminderPromptV2", "buildWakeSnapshotV2", "cancelAllScheduledTurns",
    "cancelScheduledTurns", "cfg", "composePromptHints", "deliveryCursors", "disarmPendingWakeLease",
    "dshReady", "enqueueForRetry", "ensureSession", "gateDecide", "getSocialV2State",
    "isCurrentSession", "isSessionAllowedInCurrentMode", "log", "modeForKey", "noteModelMessagesV2",
    "pendingWakeKeys", "queued", "redactKnownTokensOnly", "renderIdentityRoster", "reportTurnFailure",
    "resolveMediaList", "saveSocialV2State", "schedulePrompt", "selfUserId", "shouldAuditKey", "social",
    "socialV2", "turnEngine", "withContextPreamble",
  ])));

  app.backendRuntime = createBackendRuntime(dependencies(app, [
    "STATE_DIR", "TURN_BUSY_LEASE_MS", "agentBridgeUrl", "api", "appendToolLog", "buildModeMemory",
    "buildWakeSnapshotV2", "cfg", "composePromptHints", "conversationEpoch", "currentMode", "dshReady",
    "ensureSession", "finishBackendTurn", "formatInitialPromptV2", "gateDecide", "getSocialV2State",
    "log", "modeAdapterForKey", "modeAllowed", "modeForKey", "modePreset", "noteModelMessagesV2",
    "recordSessionUsage", "redactKnownTokensOnly", "redactSensitiveText", "rememberAgentToken",
    "renderIdentityRoster", "resolveMediaList", "retireSession", "roleForWake", "saveSocialV2State",
    "saveState", "scheduledTurnEvent", "selfIdentityTextV2", "selfUserId", "shutdownRequested", "sleep",
    "social", "socialV2", "state", "turnEngine", "v2TurnStartAt", "withContextPreamble",
  ]));
  provide(app, services.schedulerExecutor, createSchedulerExecutor(dependencies(app, [
    "TURN_BUSY_LEASE_MS", "backendRuntime", "cfg", "clearTimeout", "collectors", "deliverPromptNow",
    "disarmPendingWakeLease", "dshReady", "ensureWakeableV2", "executeWakePromptV2", "getSocialV2State",
    "isSessionAllowedInCurrentMode", "isSessionTurnBusy", "log", "markTurnDelivered", "markTurnStarted",
    "modeForKey", "pendingWakeKeys", "promptQueues", "reverse", "setTimeout", "social", "socialV2",
    "state", "v2TurnStartAt",
  ])));

  assembleSimulationV1();

  assembleRoles();

  const {
    replyInfoCache,
    pruneGroupMemberNameCache, assertGroupMember, resolveGroupMemberName,
    pruneReplyInfoCache, resolveReplyInfo, resolveReplyTargetV2, isQuoteTargetSelf,
  } = createInboundContext({ getBot: () => bot, log });

  const { readFeedbackEntries, appendFeedbackEntry, readToolLog, appendToolLog, redactSensitive, sanitizeToolArgs } = provide(app, services.feedbackStore, createFeedbackStore(dependencies(app, [
    "FEEDBACK_FILE", "TOOL_LOG_FILE", "log", "redactSensitiveText",
  ])));

  assembleWakeV2();

  assembleInbound();

  const { trackTurnEvent, pumpMux, rebuildInFlightCollector, sessionEvents, v2TurnStartAt, turnLeaseNoted } = provide(app, services.dshEvents, createDshEvents(dependencies(app, [
    "DSH_CONTROL_TIMEOUT_MS", "RESTORED_TURN_GRACE_MS", "SILENT_TURN_TIMEOUT_MS", "TURN_BUSY_LEASE_MS",
    "activeWaits", "api", "appendActivity", "appendToolLog", "armSocialTimer", "backendRuntime",
    "cancelPendingEntry", "cfg", "clearTimeout", "collectors", "currentMode", "defaultWakeConfigV2",
    "deliverPrompt", "deliveryCursors", "disarmPendingWakeLease", "dshReady", "ensureSession",
    "ensureWakeableV2", "failScheduledTurn", "getSocialV2State", "handleSessionSnapshot",
    "hasKnownTokenFragment", "invalidateMemoryLearnerSession", "isCurrentSession", "isSocialEnabled",
    "lastSendSucceeded", "learnerCollectors", "learnerSessions", "learnerWaiters", "log",
    "markSocialV2Dirty", "markTurnDelivered", "markTurnStarted", "memoryLearnerSessionId",
    "modeAdapterForKey", "modeForKey", "modePreset", "modelAppliedSessions", "planSocialTimeline",
    "reconcileSessionPolicies", "recordSessionUsage", "refreshMode", "refreshPresetList",
    "registerPending", "replayPendingWakeReasonsV2", "reportTurnFailure", "reverse",
    "sanitizeToolArgs", "scheduledTurnEvent", "sendBurstToQQ", "sendToQQ", "setInterval", "setTimeout",
    "settleScheduledTurn", "shouldAuditKey", "shouldBlockSilentReply", "shutdownRequested", "sleep",
    "social", "socialState", "state", "suspendScheduledTurns", "turnEngine", "withTimeout",
  ])));

  app.loadIdentity();
  app.loadSocialV2State();

  app.loadInitialPrompts();
  app.loadConversationOverrides();
  if (Object.values(cfg.backends).some(({ type }) => type !== 'dsh-web')) app.loadLocalMode();

  {
    app.loadMemberPolicy();
    try {
      const report = app.migrateIgnoreList();
      if (report.migrated.length) log(`已把 ignore.sendQQ 迁移为成员策略：${report.migrated.length} 条，跳过 ${report.skipped.length} 条`);
    } catch (error) { log(`⚠️ ignore.sendQQ 迁移未执行：${error?.message ?? error}`); }
  }

  if (cfg.social?.enabled !== false) {
    app.startSocialLoop();
  }

  const bot = new SnowLumaWebSocketClient({
    url: cfg.snowluma.wsUrl,
    accessToken: cfg.snowluma.accessToken || undefined,
    reconnect: true
  });
  const { applyHealedTokens, syncTokenToFile, healTokenIfStale } = provide(app, services.tokenHeal, createTokenHeal({
    cfg, bot, configFile: path.join(ROOT, 'config.json'), log,
    persistSnowLumaEndpoint, persistToken,

    discoverSnowLumaConnection: (opts) => discoverSnowLumaConnection(opts),
  }));
  const { startSnowlumaClient } = provide(app, services.snowlumaWs, createSnowlumaWs(dependencies(app, [
    "acceptPipelineMessage", "cfg", "convKey", "handlePokeNotice", "handleRecallNotice",
    "healTokenIfStale", "log", "noteReceiveHealth", "noteUpstreamPacket", "observeIdentity",
    "pollSnowlumaStatus", "reportSnowlumaHealth", "scriptRunner", "selfDisplayName", "selfNickname",
    "selfUserId", "snowlumaHealth", "syncTokenToFile",
  ])));

  startSnowlumaClient(bot);
  log('桥接已启动。按 Ctrl+C 退出。');

  if (cfg.socialV2?.sticker?.enabled !== false) {
    app.syncStickerLibrary(true).catch((error) => log('启动预热表情库失败:', error?.message ?? error));
  }
  app.scriptRunner.start();
  app.startDshWatch();
  startSnowlumaWatch();
  app.startConsoleServer();

  await pumpMux();
}

export { main, app, log, saveState, releaseLock };
