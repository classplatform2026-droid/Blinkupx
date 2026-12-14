import { Types } from 'mongoose';
import type { Server } from 'socket.io';
import { Conversation } from '../models/Conversation.ts';
import type { IUser } from '../models/User.ts';
import { generateGeminiForCharacter } from './ai/virtualCharacterGeminiHelper.ts';
import { resolveCharacterActivity, sampleNaturalMs } from './humanBehaviorEngine.ts';
import {
  formatLifeStateForPrompt,
  getOrAdvanceCharacterLifeState,
} from './virtualCharacterLifeService.ts';
import {
  formatMemoryForPrompt,
  getCharacterMemoryForPeer,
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
}): string {
  const { lang, callType, callerFirstName, mode } = params;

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
    const opts =
      callType === 'video'
        ? [
            `সরি ${callerFirstName}, এখন বাসায় সবার সামনে আছি ভিডিও কল ধরতে পারবো না 😭 টেক্সট করো`,
            `আরে এখন একদম ক্যামেরা অন করার অবস্থায় নাই, চ্যাটে বলো না প্লিজ`,
          ]
        : [
            `সরি ${callerFirstName}, এখন একটু ঝামেলায় আছি কল ধরতে পারছি না—এখানে টেক্সট করো`,
            `এখন মাইকে কথা বলা যাবে না, একটু পরে কল দিচ্ছি—জরুরি হলে মেসেজ দাও!`,
          ];
    return opts[Math.floor(Math.random() * opts.length)];
  }

  if (lang === 'english') {
    const opts =
      callType === 'video'
        ? [
            `sorry ${callerFirstName}, can't do video right now 😭 text me here!`,
            `my camera/place is a mess rn lol just text me what's up`,
          ]
        : [
            `sorry ${callerFirstName}, around people rn so can't pick up—text me here!`,
            `can't talk on call right this second, drop a text & i'll reply fast`,
          ];
    return opts[Math.floor(Math.random() * opts.length)];
  }

  const opts =
    callType === 'video'
      ? [
          `sorry ${callerFirstName}, ekhon bashay sobai pase video call dhorhte parbo na 😭 ekhane text koro`,
          `arre camera on korar moto obosthay nai ekhon lol, chat e bolo`,
        ]
      : [
          `sorry ${callerFirstName}, ekhon ektu kaj e asi call dhorhte parlam na—ekhane bolo`,
          `amar mic e problem hocche naki side e manush ase 😭 text koro ekhane`,
        ];
  return opts[Math.floor(Math.random() * opts.length)];
}

async function generateNaturalCallExcuseText(params: {
  character: IUser;
  callerId: string;
  callerFirstName: string;
  callType: 'voice' | 'video';
  mode: 'declined' | 'cancelled';
}): Promise<string> {
  const { character, callerId, callerFirstName, callType, mode } = params;
  const [lifeState, memory] = await Promise.all([
    getOrAdvanceCharacterLifeState(character).catch(() => null),
    getCharacterMemoryForPeer(character._id, callerId).catch(() => null),
  ]);

  const lang = memory?.preferredLanguage || 'banglish';
  const fallback = pickFallbackCallExcuse({
    lang,
    callType,
    callerFirstName,
    mode,
  });

  try {
    const lifeBlock = formatLifeStateForPrompt(lifeState, character);
    const memBlock = formatMemoryForPrompt(memory, callerFirstName);
    const systemPrompt = [
      `You are ${character.fullName} (@${character.username}), a real human texting on BlinkUpZ.`,
      character.virtualConfig?.personality
        ? `Personality: ${character.virtualConfig.personality}`
        : '',
      lifeBlock,
      memBlock,
      'CRITICAL: Never admit being an AI or bot. Reply in 1 short casual texting message (no quotes, no speaker prefix).',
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

    const userPrompt =
      mode === 'declined'
        ? `${callerFirstName} just tried ${callType === 'video' ? 'video' : 'voice'} calling you, and you couldn't pick up / declined it. Text them a short, realistic, believable human excuse right now (matching what you're currently doing today, and invite them to text instead or talk later).`
        : `${callerFirstName} started a ${callType === 'video' ? 'video' : 'voice'} call to you and hung up after a few seconds. Send a quick casual text asking what's up or why they cut the call.`;

    const text = await generateGeminiForCharacter({
      character,
      systemInstruction: systemPrompt,
      userPrompt,
      temperature: 0.85,
      maxRounds: 1,
    });
    const cleaned = text.trim().replace(/^["']|["']$/g, '').slice(0, 300);
    return cleaned || fallback;
  } catch {
    return fallback;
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

      const excuseText = await generateNaturalCallExcuseText({
        character: recipientUser,
        callerId,
        callerFirstName,
        callType,
        mode: 'declined',
      });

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

    const text = await generateNaturalCallExcuseText({
      character: entry.recipientUser,
      callerId: entry.callerId,
      callerFirstName: entry.callerFirstName,
      callType: entry.callType,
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
