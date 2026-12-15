import { Types } from 'mongoose';
import type { Server } from 'socket.io';
import { Conversation } from '../models/Conversation.ts';
import type { IUser } from '../models/User.ts';
import type { LivingActivityType } from '../models/VirtualCharacterLifeState.ts';
import { collectChatContext } from './ai/contextManager.ts';
import { generateGeminiForCharacter } from './ai/virtualCharacterGeminiHelper.ts';
import { resolveCharacterActivity, sampleNaturalMs } from './humanBehaviorEngine.ts';
import {
  formatLifeStateForPrompt,
  getOrAdvanceCharacterLifeState,
  resolveUnifiedLivingActivity,
} from './virtualCharacterLifeService.ts';
import {
  formatMemoryForPrompt,
  getCharacterMemoryForPeer,
  recordCharacterSelfStatementInMemory,
} from './virtualCharacterMemoryService.ts';

export interface ActiveVirtualCallEntry {
  callId: string;
  callerId: string;
  callerFirstName: string;
  recipientUser: IUser;
  callType: 'voice' | 'video';
  conversationId: string | null;
  startedAtMs: number;
  ringTimer?: ReturnType<typeof setTimeout>;
  declineTimer?: ReturnType<typeof setTimeout>;
  cancelled: boolean;
  isSleeping: boolean;
  io: Server | null;
  dispatchMessage: (params: {
    userId: string;
    senderFullName?: string;
    body: unknown;
    io: Server | null;
  }) => Promise<unknown>;
}

const activeVirtualCalls = new Map<string, ActiveVirtualCallEntry>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function ensureDirectConvId(
  callerId: string,
  vcId: string,
  preferredConvId: string | null
): Promise<string | null> {
  if (preferredConvId && Types.ObjectId.isValid(preferredConvId)) {
    return preferredConvId;
  }
  const callerObj = new Types.ObjectId(callerId);
  const vcObj = new Types.ObjectId(vcId);
  let conv = await Conversation.findOne({
    type: 'direct',
    'participants.userId': { $all: [callerObj, vcObj] },
    participants: { $size: 2 },
  }).select('_id');
  if (!conv) {
    conv = await Conversation.create({
      type: 'direct',
      name: '',
      avatar: '',
      communityId: null,
      participants: [
        { userId: callerObj, role: 'member' },
        { userId: vcObj, role: 'member' },
      ],
      createdBy: callerObj,
    });
  }
  return conv._id.toString();
}

async function emitTypingWithHeartbeats(params: {
  io: Server | null;
  convId: string;
  vcId: string;
  username: string;
  fullName: string;
  durationMs: number;
}): Promise<void> {
  const { io, convId, vcId, username, fullName, durationMs } = params;
  const emitStart = () => {
    io?.to(`conversation:${convId}`).emit('typing:start', {
      conversationId: convId,
      userId: vcId,
      username,
      fullName,
    });
  };
  const emitStop = () => {
    io?.to(`conversation:${convId}`).emit('typing:stop', {
      conversationId: convId,
      userId: vcId,
    });
  };

  let remaining = Math.max(800, durationMs);
  emitStart();
  while (remaining > 0) {
    const slice = Math.min(remaining, 2_200);
    await sleep(slice);
    remaining -= slice;
    if (remaining > 0) emitStart();
  }
  emitStop();
}

function pickFallbackCallExcuse(params: {
  lang?: string;
  callType: 'voice' | 'video';
  callerFirstName: string;
  mode: 'declined' | 'cancelled';
  activityType: LivingActivityType;
}): string {
  const { lang, callType, callerFirstName, mode, activityType } = params;

  if (mode === 'cancelled') {
    if (lang === 'bangla') {
      const opts = [
        `আরে ${callerFirstName}, কল কাটলা কেন? কিছু বলবা?`,
        `কি হইসে কল দিছিলা? টেক্সট করো এখানেই`,
      ];
      return opts[Math.floor(Math.random() * opts.length)];
    }
    if (lang === 'english') {
      const opts = [
        `hey ${callerFirstName}, you hung up—everything okay?`,
        `wait why'd you cut the call lol, text me`,
      ];
      return opts[Math.floor(Math.random() * opts.length)];
    }
    const opts = [
      `arre ${callerFirstName}, call katla keno? kichu hoise?`,
      `oi call disila? text koro ekhane`,
    ];
    return opts[Math.floor(Math.random() * opts.length)];
  }

  if (lang === 'bangla') {
    if (activityType === 'studying' || activityType === 'working' || activityType === 'busy') {
      return callType === 'video'
        ? `সরি ${callerFirstName}, এখন কাজ/পড়ার মাঝে আছি, ভিডিও কল ধরতে পারবো না—এখানে টেক্সট করো`
        : `সরি ${callerFirstName}, এখন একটু কাজের মাঝে আছি তাই কল ধরতে পারছি না, টেক্সট করো`;
    }
    if (activityType === 'eating') {
      return `আরে ${callerFirstName}, এখন খাচ্ছি তো, হাত ব্যস্ত—একটু টেক্সট করো এখানে`;
    }
    if (activityType === 'travelling') {
      return `আরে ${callerFirstName}, এখন রাস্তায় আছি, বাইরে অনেক আওয়াজ—চ্যাটে বলো না`;
    }
    return callType === 'video'
      ? `সরি ${callerFirstName}, এখন বাসায় সবার সামনে / ক্যামেরা অন করার মতো অবস্থায় নাই, টেক্সট করো`
      : `সরি ${callerFirstName}, এই মুহূর্তে মুখে কথা বলা যাবে না, পাশে লোকজন আছে—এখানেই টেক্সট করো`;
  }

  if (lang === 'english') {
    if (activityType === 'studying' || activityType === 'working' || activityType === 'busy') {
      return callType === 'video'
        ? `sorry ${callerFirstName}, in the middle of something right now so can't hop on video—text me here!`
        : `sorry ${callerFirstName}, wrapping up some stuff rn and can't pick up—drop a text!`;
    }
    if (activityType === 'eating') {
      return `hey ${callerFirstName}, eating right now so hands are busy—text me here!`;
    }
    if (activityType === 'travelling') {
      return `hey ${callerFirstName}, currently out on the road and it's noisy—just text me here!`;
    }
    return callType === 'video'
      ? `sorry ${callerFirstName}, not really camera-ready right now lol, just text me what's up!`
      : `sorry ${callerFirstName}, can't really talk out loud where i am rn—text me here!`;
  }

  if (activityType === 'studying' || activityType === 'working' || activityType === 'busy') {
    return callType === 'video'
      ? `sorry ${callerFirstName}, ekhon kaj/porar majhe asi tai video call dhorhte parlam na—ekhane text koro`
      : `sorry ${callerFirstName}, ekhon ektu kaj e atke asi, call dhorhte parlam na—chat e bolo`;
  }
  if (activityType === 'eating') {
    return `arre ${callerFirstName}, ekhon khachhi to tai call dhora jachhe na—ekhane text koro`;
  }
  if (activityType === 'travelling') {
    return `arre ${callerFirstName}, ekhon rastay asi, onek awaj—chat e bolo na`;
  }
  return callType === 'video'
    ? `sorry ${callerFirstName}, ekhon camera on korar moto obosthay nai lol, chat e bolo na`
    : `sorry ${callerFirstName}, ekhon pashe manush ase tai call e kotha bola jabe na—ekhane text koro`;
}

async function generateNaturalCallExcuseText(params: {
  character: IUser;
  callerId: string;
  callerFirstName: string;
  callType: 'voice' | 'video';
  convId: string | null;
  mode: 'declined' | 'cancelled';
}): Promise<{ text: string; activitySummary: string }> {
  const { character, callerId, callerFirstName, callType, convId, mode } = params;
  const [lifeState, memory, chatCtx] = await Promise.all([
    getOrAdvanceCharacterLifeState(character).catch(() => null),
    getCharacterMemoryForPeer(character._id, callerId).catch(() => null),
    convId
      ? collectChatContext({
          conversationId: convId,
          triggerMessageId: new Types.ObjectId().toString(),
          triggerCreatedAt: new Date(Date.now() + 1000),
          triggerUserId: callerId,
          messageLimit: 15,
        }).catch(() => null)
      : Promise.resolve(null),
  ]);

  const lang = memory?.preferredLanguage || 'banglish';
  const unifiedActivity = resolveUnifiedLivingActivity({
    lifeState,
    character,
    hasRecentLiveExchange: true,
    isCurrentlyOnline: Boolean(character.onlineStatus),
  });
  const currentActivity = unifiedActivity.activityLabel;

  const fallback = pickFallbackCallExcuse({
    lang,
    callType,
    callerFirstName,
    mode,
    activityType: unifiedActivity.activityType,
  });

  const recentHistoryLines = (chatCtx?.contextTurns || []).map(
    (t) => `${t.relativeTime ? `[${t.relativeTime}] ` : ''}${t.speakerLabel}: ${t.text}`
  );

  try {
    const lifeBlock = formatLifeStateForPrompt(lifeState, character, unifiedActivity);
    const memBlock = formatMemoryForPrompt(memory, callerFirstName);
    const systemPrompt = [
      `You are ${character.fullName} (@${character.username}), a real human texting on BlinkUpZ.`,
      character.virtualConfig?.personality
        ? `Personality: ${character.virtualConfig.personality}`
        : '',
      lifeBlock,
      memBlock,
      'CRITICAL GROUNDED EXCUSE & CONTINUITY RULES:',
      '1. NEVER invent fake dramatic excuses (NO fake "mic broken", "internet down", "stuck in traffic", "emergency", or "sudden meeting" UNLESS it is already stated in your current activity or recent chat messages).',
      '2. If you ALREADY mentioned an activity or location in recent chat (or in your daily activity right now), your response MUST match that exact activity 100% consistently.',
      '3. If your current activity is relaxed/casual at home (like chilling, resting, scrolling phone), be honest & natural rather than lying (e.g., family/roommates nearby so can’t talk out loud, not camera-ready for video, or just prefer texting right now).',
      '4. Never admit being an AI or bot. Reply in 1 short casual texting message (no quotes, no speaker prefix, imperfect casual texting grammar is fine).',
      `Language to use: ${
        lang === 'bangla'
          ? 'Natural colloquial Dhaka Bangla (বাংলা)'
          : lang === 'english'
            ? 'Natural casual English texting'
            : 'Natural casual Banglish (or light Bangla if natural)'
      }.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const chatHistoryBlock =
      recentHistoryLines.length > 0
        ? `Recent messages in this chat (stay strictly consistent with what you already told ${callerFirstName}):\n${recentHistoryLines.join('\n')}`
        : '';

    const userPrompt = [
      chatHistoryBlock,
      mode === 'declined'
        ? `${callerFirstName} just tried ${callType === 'video' ? 'video' : 'voice'} calling you, and you couldn't pick up / declined it. Send a short, honest, natural message explaining why based STRICTLY on your active state ([${unifiedActivity.activityType.toUpperCase()}] ${currentActivity}) and recent chat context—without making up fake excuses—and invite them to text here.`
        : `${callerFirstName} started a ${callType === 'video' ? 'video' : 'voice'} call to you and hung up after a few seconds. Send a quick casual text consistent with the recent chat asking what's up.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const text = await generateGeminiForCharacter({
      character,
      systemInstruction: systemPrompt,
      userPrompt,
      temperature: 0.75,
      maxRounds: 1,
    });
    const cleaned = text.trim().replace(/^["']|["']$/g, '').slice(0, 300);
    return {
      text: cleaned || fallback,
      activitySummary: `[${unifiedActivity.activityType}] ${currentActivity}`,
    };
  } catch {
    return {
      text: fallback,
      activitySummary: `[${unifiedActivity.activityType}] ${currentActivity}`,
    };
  }
}

export function hasPendingVirtualCall(callId: string): boolean {
  return activeVirtualCalls.has(callId);
}

export function scheduleVirtualCharacterCallResponse(params: {
  callId: string;
  callerId: string;
  callerFullName: string;
  recipientUser: IUser;
  callType: 'voice' | 'video';
  conversationId: string | null;
  io: Server | null;
  onAcknowledgeRinging: () => void;
  onRejectCall: (reason: string) => Promise<void>;
  onMissCall: (reason: string) => Promise<void>;
  dispatchMessage: (params: {
    userId: string;
    senderFullName?: string;
    body: unknown;
    io: Server | null;
  }) => Promise<unknown>;
}): void {
  const {
    callId,
    callerId,
    callerFullName,
    recipientUser,
    callType,
    conversationId,
    io,
    onAcknowledgeRinging,
    onRejectCall,
    onMissCall,
    dispatchMessage,
  } = params;

  const callerFirstName = callerFullName.trim().split(/\s+/)[0] || 'friend';
  const vcId = recipientUser._id.toString();

  const activity = resolveCharacterActivity({
    personality: recipientUser.virtualConfig?.personality,
    realisticSchedule: recipientUser.virtualConfig?.realisticSchedule,
    timezoneOffsetMinutes: recipientUser.virtualConfig?.timezoneOffsetMinutes,
    isCurrentlyOnline: Boolean(recipientUser.onlineStatus),
    hasRecentLiveExchange: false,
  });

  const isPaused = recipientUser.virtualConfig?.isActive === false;
  const isSleeping = isPaused || activity.availability === 'sleeping';

  const entry: ActiveVirtualCallEntry = {
    callId,
    callerId,
    callerFirstName,
    recipientUser,
    callType,
    conversationId,
    startedAtMs: Date.now(),
    cancelled: false,
    isSleeping,
    io,
    dispatchMessage,
  };
  activeVirtualCalls.set(callId, entry);

  if (isSleeping) {
    const missDelay = sampleNaturalMs(8_500, 12_500, 0.45);
    entry.declineTimer = setTimeout(() => {
      activeVirtualCalls.delete(callId);
      if (entry.cancelled) return;
      void onMissCall('No answer').catch(() => {});
    }, missDelay);
    return;
  }

  // Ring naturally after 1.1–2.0s so caller sees "Ringing..."
  const ringDelay = sampleNaturalMs(1_100, 2_000, 0.4);
  entry.ringTimer = setTimeout(() => {
    if (entry.cancelled) return;
    try {
      onAcknowledgeRinging();
    } catch {
      // Ignore if session already ended
    }
  }, ringDelay);

  // Decline naturally after 4.2–7.8s and follow up with a realistic excuse in DM
  const declineDelay = sampleNaturalMs(4_200, 7_800, 0.45);
  entry.declineTimer = setTimeout(() => {
    activeVirtualCalls.delete(callId);
    if (entry.cancelled) return;

    void (async () => {
      try {
        await onRejectCall('Busy right now');
      } catch {
        return;
      }

      await sleep(sampleNaturalMs(1_400, 2_700, 0.4));
      if (entry.cancelled) return;

      const convId = await ensureDirectConvId(callerId, vcId, conversationId);
      if (!convId) return;

      const excuseResult = await generateNaturalCallExcuseText({
        character: recipientUser,
        callerId,
        callerFirstName,
        callType,
        convId,
        mode: 'declined',
      });
      const excuseText = excuseResult.text;

      const typingMs = Math.min(4_200, Math.max(1_700, excuseText.length * 38));
      await emitTypingWithHeartbeats({
        io,
        convId,
        vcId,
        username: recipientUser.username,
        fullName: recipientUser.fullName,
        durationMs: typingMs,
      });

      await dispatchMessage({
        userId: vcId,
        senderFullName: recipientUser.fullName,
        body: {
          conversationId: convId,
          clientMessageId: `vc-call-excuse:${callId}`,
          content: excuseText,
          messageType: 'text',
        },
        io,
      });

      void recordCharacterSelfStatementInMemory({
        characterId: vcId,
        peerUserId: callerId,
        statement: `Told ${callerFirstName} why I couldn't pick up the ${callType} call: "${excuseText.slice(0, 95)}"`,
        topic: `Explained missed/declined ${callType} call`,
        recapNote: `Couldn't take ${callerFirstName}'s ${callType} call (${excuseResult.activitySummary || 'busy/unavailable'}) and texted them why.`,
      });
    })().catch((err) => {
      console.warn(
        '[VirtualCharacterCall] Failed post-call excuse message:',
        err instanceof Error ? err.message : err
      );
    });
  }, declineDelay);
}

export function cancelVirtualCharacterCallResponse(callId: string): void {
  const entry = activeVirtualCalls.get(callId);
  if (!entry) return;
  entry.cancelled = true;
  if (entry.ringTimer) clearTimeout(entry.ringTimer);
  if (entry.declineTimer) clearTimeout(entry.declineTimer);
  activeVirtualCalls.delete(callId);

  const rangLongEnough = Date.now() - entry.startedAtMs >= 2_200;
  if (!rangLongEnough || entry.isSleeping) return;

  // 65% chance to naturally ask why the caller hung up
  if (Math.random() > 0.65) return;

  void (async () => {
    await sleep(sampleNaturalMs(1_500, 2_900, 0.4));
    const vcId = entry.recipientUser._id.toString();
    const convId = await ensureDirectConvId(
      entry.callerId,
      vcId,
      entry.conversationId
    );
    if (!convId) return;

    const { text } = await generateNaturalCallExcuseText({
      character: entry.recipientUser,
      callerId: entry.callerId,
      callerFirstName: entry.callerFirstName,
      callType: entry.callType,
      convId,
      mode: 'cancelled',
    });

    await emitTypingWithHeartbeats({
      io: entry.io,
      convId,
      vcId,
      username: entry.recipientUser.username,
      fullName: entry.recipientUser.fullName,
      durationMs: Math.min(3_200, Math.max(1_400, text.length * 36)),
    });

    await entry.dispatchMessage({
      userId: vcId,
      senderFullName: entry.recipientUser.fullName,
      body: {
        conversationId: convId,
        clientMessageId: `vc-call-cancel:${callId}`,
        content: text,
        messageType: 'text',
      },
      io: entry.io,
    });
  })().catch(() => {});
}
