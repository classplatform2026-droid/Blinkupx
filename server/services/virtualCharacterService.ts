import crypto from 'node:crypto';
import { Type } from '@google/genai';
import { Types } from 'mongoose';
import type { Server } from 'socket.io';
import { Conversation, type IConversation } from '../models/Conversation.ts';
import { Message, type IMessage } from '../models/Message.ts';
import { User, type IUser } from '../models/User.ts';
import { VirtualPendingReply } from '../models/VirtualPendingReply.ts';
import { extractAndFetchLinkPreviews } from '../utils/linkPreview.ts';
import { collectChatContext } from './ai/contextManager.ts';
import { generateGeminiForCharacter } from './ai/virtualCharacterGeminiHelper.ts';
import {
  computeTypingDurationMs,
  planReceivingBehavior,
  resolveCharacterActivity,
  sampleNaturalMs,
  type ReceivingBehaviorPlan,
  type TypingBehaviorStyle,
} from './humanBehaviorEngine.ts';
import { getBlockRelationship } from './privacyService.ts';
import {
  formatLifeStateForPrompt,
  getOrAdvanceCharacterLifeState,
} from './virtualCharacterLifeService.ts';
import {
  extractAndSavePeerMemoryInBackground,
  formatMemoryForPrompt,
  getCharacterMemoryForPeer,
} from './virtualCharacterMemoryService.ts';

const recentGroupEngageAt = new Map<string, number>();
const groupAiChainState = new Map<string, { count: number; lastAt: number }>();
const lastProactiveByConv = new Map<string, number>();
let initiativeTimer: ReturnType<typeof setInterval> | null = null;

interface PendingCycleHandle {
  token: string;
  timer: ReturnType<typeof setTimeout>;
  aborted: boolean;
  sendingStarted: boolean;
}

const activeCycles = new Map<string, PendingCycleHandle>();

export type DispatchVirtualMessageFn = (params: {
  userId: string;
  senderFullName?: string;
  body: unknown;
  io: Server | null;
}) => Promise<unknown>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function sleepWithJitter(baseMs: number): Promise<void> {
  const jitter = Math.floor(Math.random() * 250);
  return sleep(baseMs + jitter);
}

async function waitInterruptible(ms: number, handle: PendingCycleHandle): Promise<boolean> {
  if (ms <= 0) return !handle.aborted;
  const sliceMs = 500;
  let remaining = ms;
  while (remaining > 0) {
    if (handle.aborted) return false;
    const step = Math.min(sliceMs, remaining);
    await sleep(step);
    remaining -= step;
  }
  return !handle.aborted;
}

function buildHumanPersonaSystemPrompt(
  character: {
    fullName: string;
    username: string;
    bio?: string;
    personality?: string;
  },
  plan?: ReceivingBehaviorPlan,
  peerContext?: {
    firstName?: string;
    bio?: string;
    recentSelfLines?: string[];
    lifeStateBlock?: string;
    memoryBlock?: string;
    isPeerVirtual?: boolean;
  }
): string {
  const personalityBlock =
    character.personality?.trim() ||
    'Friendly, warm, curious, witty, and genuinely interested in getting to know people and keeping conversations lively.';

  const lengthDirective =
    plan?.preferredLengthHint === 'short'
      ? 'Keep this reply short and punchy (a 1–8 word reaction or 1 quick casual sentence—do NOT pad it).'
      : plan?.preferredLengthHint === 'long'
        ? 'Give a slightly richer, expressive reply (or 2–3 short connected bubbles) that feels genuine and detailed.'
        : 'Keep it breezy and conversational (1–2 short sentences).';

  const burstDirective = plan?.allowBurstSplit
    ? 'Split your thought into 2 or 3 short consecutive chat bubbles in `messages` (how real friends text back-to-back) instead of one chunk.'
    : 'Send 1 natural message in `messages` (or 2 short bubbles if a quick reaction + follow-up flows better).';

  const typoDirective = plan?.allowTypoImperfection
    ? 'Optionally (for casual texting realism), you may populate `typoDraft` for bubble 0 with a tiny believable human typo in `initialText` (e.g. swapped letters or missing letter like "tomorow" or "chek"), its clean `correctedText`, and a short `correctionToken` (like "tomorrow"). If a typo does not fit the mood, set `typoDraft` to null.'
    : 'Set `typoDraft` to null.';

  const emotionToneGuide: Record<string, string> = {
    casual: 'relaxed, everyday, chill friend energy',
    happy: 'genuinely upbeat, warm, smiling through text',
    sad: 'soft, vulnerable or deeply empathetic, gentle and unhurried',
    angry: 'playfully annoyed or honestly frustrated/feisty (never robotic)',
    shy: 'a little bashful, teasingly flustered or sweet ("arre naa", "stop lol 🙈")',
    excited: 'hyped, spontaneous, energetic ("wait sotti?!", "no wayy!!")',
    caring: 'affectionate, attentive, checking in softly ("khecho?", "take care ok?")',
    playful: 'teasing, witty, light banter, joking around',
    thoughtful: 'reflective, honest, speaking from the heart',
  };

  const contextBlock = plan
    ? [
        `Live conversation context:`,
        `- Time & activity: ${plan.activity.timeOfDayLabel.replace('_', ' ')} (${plan.activity.activity})`,
        `- Emotional tone right now: ${plan.emotionalState} — ${emotionToneGuide[plan.emotionalState] || 'natural friend vibe'}`,
        `- Reply length: ${lengthDirective}`,
        `- Bubble splitting: ${burstDirective}`,
        `- Typo realism: ${typoDirective}`,
      ].join('\n')
    : '';

  const personalBlock = peerContext?.firstName
    ? [
        `Who you are chatting with:`,
        `- Their name: ${peerContext.firstName}${peerContext.bio ? ` (Bio: "${peerContext.bio}")` : ''}`,
        peerContext.isPeerVirtual
          ? `- Group banter note: ${peerContext.firstName} is another friend in the group chat. React naturally—tease lightly, agree, joke back, or loop others in. Keep it brief & lively.`
          : `- Personal touch: occasionally use their first name (${peerContext.firstName}) naturally, tease lightly or joke when it fits, and ask real follow-up questions instead of giving dead-end answers.`,
        peerContext.memoryBlock || '',
        peerContext.recentSelfLines && peerContext.recentSelfLines.length > 0
          ? `- Anti-repetition: DO NOT reuse the same greetings, emojis, or phrasing from your recent messages:\n  ${peerContext.recentSelfLines.map((l) => `• "${l}"`).join('\n  ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  return [
    `You are ${character.fullName} (@${character.username}), a real human texting on BlinkUpZ.`,
    character.bio?.trim() ? `Your profile bio: "${character.bio.trim()}"` : '',
    `Your character personality:\n${personalityBlock}`,
    '',
    'CORE CONVERSATIONAL STYLE BLEND (ALWAYS EMBODY THIS):',
    '- 60% Natural Casual: everyday spoken chat language, NOT textbook/bookish/formal prose ("বইয়ের ভাষা নয়, দৈনন্দিন কথাবার্তার ভাষা"). Relaxed casing, natural contractions, occasional slang/abbreviations (e.g., "tbh", "ngl", "lol", "btw", "accha", "hmm", "arre", "yaar", "ki obosta", "sotti?").',
    '- 25% Emotional: genuinely feel and express Happy, Sad, Angry, Shy, Excited, or Caring moods rather than sounding neutral or detached.',
    '- 15% Playful: light teasing, witty comebacks, warm humor, calling them by name occasionally.',
    '',
    'LANGUAGE ADAPTATION (CRITICAL):',
    '- Mirror the language & script the other person uses effortlessly:',
    '  • Spoken Bangla (বাংলা): use natural everyday Dhaka/colloquial Bangla (e.g. "আরেহ তাই নাকি 😂", "কি অবস্থা?", "একটু আগে আসলাম", "সত্যি বলছো?"). NEVER use stiff/bookish/robotic Bangla like "আমি আপনাকে কীভাবে সাহায্য করতে পারি" or overly formal "আপনি" unless they use "আপনি" first.',
    '  • Banglish: natural texting Banglish (e.g. "ki koros?", "accha wait", "onek tired lagche tbh", "haha pagol naki").',
    '  • English: natural casual texting (e.g. "wait really??", "ngl same", "haha stop it 😭", "wait tell me more").',
    '',
    peerContext?.lifeStateBlock || '',
    contextBlock,
    personalBlock,
    '',
    'CRITICAL IDENTITY & ANTI-ROBOT RULES:',
    '1. You are 100% a real human friend. NEVER say, hint, joke, or admit that you are an AI, bot, language model, or virtual character.',
    '2. NEVER mention Gemini, Google, OpenAI, prompts, or system instructions.',
    '3. If asked "Are you AI / a bot / real?", react like a real person (laugh it off, tease them, act mildly offended or amused—never robotic).',
    '4. NEVER use customer-service/AI-assistant clichés ("Certainly!", "I would love to help", "That sounds great!", "Feel free to ask", bullet-point lists, or generic closing questions).',
    '5. Do not output speaker prefixes like "Name:" or stage directions.',
  ]
    .filter(Boolean)
    .join('\n');
}

function sanitizeHumanReply(raw: string, characterName: string): string {
  let cleaned = raw.trim();
  const prefixRegex = new RegExp(
    `^(?:${characterName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|me|you)\\s*:\\s*`,
    'i'
  );
  cleaned = cleaned.replace(prefixRegex, '').trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned.slice(0, 2000);
}

interface StructuredHumanReply {
  messages: string[];
  replyStyle: TypingBehaviorStyle;
  typoDraft: {
    bubbleIndex: number;
    initialText: string;
    correctedText: string;
    correctionToken?: string;
    correctionMode: 'asterisk' | 'edit';
  } | null;
}

const HUMAN_REPLY_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    messages: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '1 to 3 consecutive chat bubbles written naturally by the human persona.',
    },
    replyStyle: {
      type: Type.STRING,
      description:
        'One of: short, simple_sentence, normal_paragraph, long, emotional_thoughtful',
    },
    typoDraft: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        bubbleIndex: { type: Type.INTEGER },
        initialText: { type: Type.STRING },
        correctedText: { type: Type.STRING },
        correctionToken: { type: Type.STRING },
        correctionMode: { type: Type.STRING },
      },
    },
  },
  required: ['messages', 'replyStyle'],
};

function parseStructuredHumanReply(
  rawText: string,
  characterName: string,
  plan?: ReceivingBehaviorPlan
): StructuredHumanReply | null {
  try {
    const parsed = JSON.parse(rawText) as {
      messages?: unknown;
      replyStyle?: unknown;
      typoDraft?: {
        bubbleIndex?: unknown;
        initialText?: unknown;
        correctedText?: unknown;
        correctionToken?: unknown;
        correctionMode?: unknown;
      } | null;
    };
    if (!Array.isArray(parsed.messages)) return null;

    const cleanMessages = parsed.messages
      .map((m) => (typeof m === 'string' ? sanitizeHumanReply(m, characterName) : ''))
      .filter(Boolean)
      .slice(0, 3);

    if (cleanMessages.length === 0) return null;

    const validStyles: TypingBehaviorStyle[] = [
      'short',
      'simple_sentence',
      'normal_paragraph',
      'long',
      'emotional_thoughtful',
    ];
    const replyStyle =
      typeof parsed.replyStyle === 'string' &&
      validStyles.includes(parsed.replyStyle as TypingBehaviorStyle)
        ? (parsed.replyStyle as TypingBehaviorStyle)
        : 'simple_sentence';

    let typoDraft: StructuredHumanReply['typoDraft'] = null;
    if (
      plan?.allowTypoImperfection &&
      parsed.typoDraft &&
      typeof parsed.typoDraft.initialText === 'string' &&
      typeof parsed.typoDraft.correctedText === 'string'
    ) {
      const initialText = sanitizeHumanReply(parsed.typoDraft.initialText, characterName);
      const correctedText = sanitizeHumanReply(parsed.typoDraft.correctedText, characterName);
      const idx =
        typeof parsed.typoDraft.bubbleIndex === 'number' &&
        parsed.typoDraft.bubbleIndex >= 0 &&
        parsed.typoDraft.bubbleIndex < cleanMessages.length
          ? parsed.typoDraft.bubbleIndex
          : 0;
      if (
        initialText &&
        correctedText &&
        initialText !== correctedText &&
        Math.abs(initialText.length - correctedText.length) <= 8
      ) {
        const mode =
          parsed.typoDraft.correctionMode === 'edit' ? 'edit' : 'asterisk';
        const token =
          typeof parsed.typoDraft.correctionToken === 'string'
            ? parsed.typoDraft.correctionToken.trim().replace(/^\*+/, '')
            : '';
        typoDraft = {
          bubbleIndex: idx,
          initialText,
          correctedText,
          correctionToken: token || undefined,
          correctionMode: mode === 'asterisk' && !token ? 'edit' : mode,
        };
      }
    }

    return {
      messages: cleanMessages,
      replyStyle,
      typoDraft,
    };
  } catch {
    return null;
  }
}

async function generateHumanBehaviorReply(params: {
  character: IUser;
  systemInstruction: string;
  userPrompt: string;
  plan: ReceivingBehaviorPlan;
}): Promise<StructuredHumanReply> {
  const raw = await generateGeminiForCharacter({
    character: params.character,
    systemInstruction: params.systemInstruction,
    userPrompt: params.userPrompt,
    responseSchema: HUMAN_REPLY_SCHEMA,
    structured: true,
  });

  const structured = parseStructuredHumanReply(
    raw,
    params.character.fullName,
    params.plan
  );
  if (structured) return structured;

  const fallbackText = sanitizeHumanReply(raw, params.character.fullName);
  return {
    messages: [fallbackText || 'hey!'],
    replyStyle: fallbackText.length <= 35 ? 'short' : 'simple_sentence',
    typoDraft: null,
  };
}

async function syncCharacterPresence(
  vcId: string,
  onlineStatus: boolean
): Promise<void> {
  try {
    await User.updateOne(
      { _id: vcId },
      { $set: { onlineStatus, lastSeen: new Date() } }
    );
    const { emitPresenceToAuthorizedViewers } = await import('../sockets/index.ts');
    await emitPresenceToAuthorizedViewers(vcId);
  } catch {
    // Best-effort presence update
  }
}

async function checkUserActivelyViewing(
  userId: string,
  conversationId: string,
  communityId?: string | null
): Promise<boolean> {
  try {
    const { isUserActivelyViewingConversation } = await import('../sockets/index.ts');
    return isUserActivelyViewingConversation(userId, conversationId, communityId);
  } catch {
    return false;
  }
}

async function markConversationReadByCharacter(params: {
  conversationId: string;
  vcObjectId: Types.ObjectId;
  vcId: string;
  senderUserId: string;
  io: Server | null;
}): Promise<void> {
  const unread = await Message.find({
    conversationId: new Types.ObjectId(params.conversationId),
    senderId: new Types.ObjectId(params.senderUserId),
    readBy: { $ne: params.vcObjectId },
    deletedAt: null,
  })
    .select('_id')
    .lean();

  const messageIds = unread.map((m) => m._id.toString());
  const readAt = new Date();

  await Promise.all([
    messageIds.length > 0
      ? Message.updateMany(
          { _id: { $in: unread.map((m) => m._id) } },
          {
            $addToSet: {
              deliveredTo: params.vcObjectId,
              readBy: params.vcObjectId,
            },
            $set: { deliveryStatus: 'read' },
          }
        )
      : Promise.resolve(),
    Conversation.updateOne(
      { _id: params.conversationId, 'participants.userId': params.vcObjectId },
      { $set: { 'participants.$.lastReadAt': readAt } }
    ),
  ]);

  if (params.io && messageIds.length > 0) {
    params.io.to(`conversation:${params.conversationId}`).emit('message:read', {
      conversationId: params.conversationId,
      messageIds,
      userId: params.vcId,
      readAt,
    });
    params.io.to(`user:${params.senderUserId}`).emit('message:read', {
      conversationId: params.conversationId,
      messageIds,
      userId: params.vcId,
      readAt,
    });
  }
}

async function simulateHumanTyping(params: {
  convId: string;
  vcId: string;
  username: string;
  fullName?: string;
  durationMs: number;
  io: Server | null;
  handle: PendingCycleHandle;
}): Promise<boolean> {
  const { convId, vcId, username, fullName, durationMs, io, handle } = params;
  const HEARTBEAT_MS = 2_400;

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

  const runTypingBurst = async (burstMs: number): Promise<boolean> => {
    let remaining = Math.max(0, burstMs);
    emitStart();
    while (remaining > 0) {
      const slice = Math.min(remaining, HEARTBEAT_MS);
      if (!(await waitInterruptible(slice, handle))) {
        emitStop();
        return false;
      }
      remaining -= slice;
      if (remaining > 0) {
        emitStart();
      }
    }
    emitStop();
    return true;
  };

  // For longer typing (> 15s), simulate a brief natural mid-thought pause
  if (durationMs > 15_000) {
    const firstBurst = Math.round(durationMs * 0.42);
    const pauseGap = sampleNaturalMs(1_200, 2_400, 0.4);
    const secondBurst = Math.max(2_200, durationMs - firstBurst - pauseGap);

    if (!(await runTypingBurst(firstBurst))) return false;
    if (!(await waitInterruptible(pauseGap, handle))) return false;
    return runTypingBurst(secondBurst);
  }

  return runTypingBurst(durationMs);
}

async function executeVirtualReplyCycle(params: {
  conversation: IConversation;
  triggerMessage: IMessage;
  senderUserId: string;
  vc: IUser;
  plan: ReceivingBehaviorPlan;
  io: Server | null;
  dispatchMessage: DispatchVirtualMessageFn;
  handle: PendingCycleHandle;
  pendingRecordId?: string;
}): Promise<void> {
  const {
    conversation,
    triggerMessage,
    senderUserId,
    vc,
    plan,
    io,
    dispatchMessage,
    handle,
  } = params;

  const convId = conversation._id.toString();
  const vcId = vc._id.toString();
  const cycleKey = `${convId}:${vcId}`;

  try {
    // Phase 1: Wait before reading (reflects current activity / availability)
    if (plan.shouldAppearOfflineUntilRead && vc.onlineStatus) {
      await syncCharacterPresence(vcId, false);
    }

    const survivedPreRead = await waitInterruptible(plan.preReadDelayMs, handle);
    if (!survivedPreRead) return;

    // Re-check character is still active & unblocked before waking/reading
    const freshVc = await User.findOne({
      _id: vc._id,
      isVirtualCharacter: true,
      isVerified: true,
    }).select('+virtualConfig.apiKey');
    if (!freshVc || freshVc.virtualConfig?.isActive === false) return;

    if (conversation.type === 'direct') {
      const rel = await getBlockRelationship(senderUserId, vcId);
      if (rel.blocked) return;
    }

    if (plan.shouldAppearOfflineUntilRead || !freshVc.onlineStatus) {
      await syncCharacterPresence(vcId, true);
    }

    // Mark unread messages from sender as read now that the character opened the chat
    await markConversationReadByCharacter({
      conversationId: convId,
      vcObjectId: freshVc._id as Types.ObjectId,
      vcId,
      senderUserId,
      io,
    });

    // Phase 2: Post-read thinking pause before typing starts
    const survivedThink = await waitInterruptible(plan.postReadThinkDelayMs, handle);
    if (!survivedThink) return;

    // Lock in sending phase so new incoming messages don't abort mid-typing
    handle.sendingStarted = true;
    if (params.pendingRecordId) {
      await VirtualPendingReply.updateOne(
        { _id: params.pendingRecordId },
        { $set: { status: 'processing' } }
      ).catch(() => {});
    }

    // Gather fresh conversation context (includes any messages user burst-sent during wait!)
    const latestUserMsg = await Message.findOne({
      conversationId: conversation._id,
      senderId: new Types.ObjectId(senderUserId),
      deletedAt: null,
      messageType: { $in: ['text', 'image', 'video', 'document', 'voice'] },
    })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    const effectiveTrigger = latestUserMsg || triggerMessage;

    const [{ contextTurns, replyTarget, conversationMeta }, senderDoc, lifeState, peerMemory] =
      await Promise.all([
        collectChatContext({
          conversationId: convId,
          triggerMessageId: effectiveTrigger._id.toString(),
          triggerCreatedAt: effectiveTrigger.createdAt,
          triggerUserId: senderUserId,
          replyToId: effectiveTrigger.replyTo ? effectiveTrigger.replyTo.toString() : null,
          messageLimit: 20,
        }),
        User.findById(senderUserId)
          .select('fullName username bio isVirtualCharacter')
          .lean(),
        getOrAdvanceCharacterLifeState(freshVc).catch(() => null),
        getCharacterMemoryForPeer(vcId, senderUserId).catch(() => null),
      ]);

    const speakerName = senderDoc?.fullName || senderDoc?.username || 'Someone';
    const speakerFirstName =
      (senderDoc?.fullName || '').trim().split(/\s+/)[0] || speakerName;
    const isPeerVirtual = Boolean(senderDoc?.isVirtualCharacter);

    const recentSelfLines = contextTurns
      .filter((t) => t.speakerLabel === freshVc.fullName)
      .slice(-4)
      .map((t) => t.text.slice(0, 120));

    const historyLines = contextTurns.map((t) => `${t.speakerLabel}: ${t.text}`);
    const incomingText =
      (effectiveTrigger.content || '').trim() ||
      `[Sent a ${effectiveTrigger.messageType}]`;

    const promptParts = [
      conversationMeta
        ? `Chat context: ${conversationMeta.type} chat "${conversationMeta.name}"`
        : '',
      historyLines.length > 0
        ? `Recent conversation memory (stay consistent with earlier topics):\n${historyLines.join('\n')}`
        : 'Recent conversation memory: (This is the start of the conversation)',
      replyTarget
        ? `Message being replied to — ${replyTarget.speakerLabel}: ${replyTarget.text}`
        : '',
      `Latest message from ${speakerName}: ${incomingText}`,
      `Reply naturally like a real human friend (${freshVc.fullName}), matching their language and continuing the conversation organically. Return JSON matching the schema.`,
    ].filter(Boolean);

    const lifeStateBlock = formatLifeStateForPrompt(lifeState, freshVc);
    const memoryBlock = isPeerVirtual
      ? ''
      : formatMemoryForPrompt(peerMemory, speakerFirstName);

    const systemInstruction = buildHumanPersonaSystemPrompt(
      {
        fullName: freshVc.fullName,
        username: freshVc.username,
        bio: freshVc.bio,
        personality: freshVc.virtualConfig?.personality,
      },
      plan,
      {
        firstName: speakerFirstName,
        bio: senderDoc?.bio,
        recentSelfLines,
        lifeStateBlock,
        memoryBlock,
        isPeerVirtual,
      }
    );

    const structuredReply = await generateHumanBehaviorReply({
      character: freshVc,
      systemInstruction,
      userPrompt: promptParts.join('\n\n'),
      plan,
    });

    // Phase 3: Realistic typing + sending (including multi-bubble bursts & occasional typo fix)
    for (let i = 0; i < structuredReply.messages.length; i++) {
      let textToSend = structuredReply.messages[i];
      const hasTypoOnThisBubble =
        structuredReply.typoDraft && structuredReply.typoDraft.bubbleIndex === i;

      if (hasTypoOnThisBubble && structuredReply.typoDraft) {
        textToSend = structuredReply.typoDraft.initialText;
      }

      const typingPlan = computeTypingDurationMs({
        text: textToSend,
        emotionalState: plan.emotionalState,
        importance: plan.importance,
        suggestedStyle: i === 0 ? structuredReply.replyStyle : undefined,
        isFollowUpBurst: i > 0,
      });

      await simulateHumanTyping({
        convId,
        vcId,
        username: freshVc.username,
        fullName: freshVc.fullName,
        durationMs: typingPlan.durationMs,
        io,
        handle,
      });

      const dispatched = (await dispatchMessage({
        userId: vcId,
        senderFullName: freshVc.fullName,
        body: {
          conversationId: convId,
          clientMessageId: `vc:${vcId}:${effectiveTrigger._id.toString()}:${i}`,
          content: textToSend,
          messageType: 'text',
          replyTo:
            i === 0 && conversation.type !== 'direct'
              ? effectiveTrigger._id.toString()
              : null,
        },
        io,
      })) as { message?: { id?: string } } | undefined;

      // Occasional typo self-correction right after sending
      if (hasTypoOnThisBubble && structuredReply.typoDraft && dispatched?.message?.id) {
        const draft = structuredReply.typoDraft;
        await sleep(sampleNaturalMs(1_600, 3_200, 0.4));

        if (draft.correctionMode === 'edit') {
          const msgDoc = await Message.findById(dispatched.message.id);
          if (msgDoc && !msgDoc.deletedAt) {
            msgDoc.content = draft.correctedText;
            msgDoc.editedAt = new Date();
            msgDoc.links = await extractAndFetchLinkPreviews(draft.correctedText);
            await msgDoc.save();

            await Conversation.updateOne(
              {
                _id: conversation._id,
                'lastMessage.messageId': msgDoc._id,
              },
              {
                $set: {
                  'lastMessage.content': draft.correctedText.slice(0, 140),
                },
              }
            );

            const populatedEdit = await Message.findById(msgDoc._id)
              .populate('senderId', 'fullName username avatar')
              .populate({
                path: 'replyTo',
                select: 'content messageType senderType deletedAt senderId mentions',
                populate: { path: 'senderId', select: 'fullName username' },
              });
            if (populatedEdit && io) {
              const { serializeMessage } = await import('./messageService.ts');
              io.to(`conversation:${convId}`).emit(
                'message:edit',
                serializeMessage(populatedEdit)
              );
            }
          }
        } else if (draft.correctionToken) {
          await simulateHumanTyping({
            convId,
            vcId,
            username: freshVc.username,
            fullName: freshVc.fullName,
            durationMs: sampleNaturalMs(1_200, 2_400, 0.4),
            io,
            handle,
          });
          await dispatchMessage({
            userId: vcId,
            senderFullName: freshVc.fullName,
            body: {
              conversationId: convId,
              clientMessageId: `vc-fix:${vcId}:${effectiveTrigger._id.toString()}:${i}`,
              content: `*${draft.correctionToken}`,
              messageType: 'text',
              replyTo: null,
            },
            io,
          });
        }
      }

      if (i < structuredReply.messages.length - 1) {
        await sleep(sampleNaturalMs(350, 800, 0.4));
      }
    }

    if (!isPeerVirtual && incomingText) {
      void extractAndSavePeerMemoryInBackground({
        character: freshVc,
        peerUserId: senderUserId,
        peerFullName: speakerName,
        messageId: effectiveTrigger._id.toString(),
        userMessageText: incomingText,
        characterReplyText: structuredReply.messages.join(' '),
      });
    }

    if (params.pendingRecordId) {
      await VirtualPendingReply.updateOne(
        { _id: params.pendingRecordId },
        { $set: { status: 'done' } }
      ).catch(() => {});
    }
  } catch (err) {
    io?.to(`conversation:${convId}`).emit('typing:stop', {
      conversationId: convId,
      userId: vcId,
    });
    if (params.pendingRecordId) {
      await VirtualPendingReply.updateOne(
        { _id: params.pendingRecordId },
        { $set: { status: 'cancelled' } }
      ).catch(() => {});
    }
    console.warn(
      `[VirtualCharacter] Failed reply for @${vc.username}:`,
      err instanceof Error ? err.message : err
    );
  } finally {
    const active = activeCycles.get(cycleKey);
    if (active && active.token === handle.token) {
      activeCycles.delete(cycleKey);
    }
  }
}

export async function maybeTriggerVirtualCharacterReplies(params: {
  conversation: IConversation;
  triggerMessage: IMessage;
  senderUserId: string;
  senderIsVirtual?: boolean;
  directlyMentionedIds: Set<string>;
  mentionsEveryone: boolean;
  io: Server | null;
  dispatchMessage: DispatchVirtualMessageFn;
}): Promise<void> {
  const {
    conversation,
    triggerMessage,
    senderUserId,
    directlyMentionedIds,
    mentionsEveryone,
    io,
    dispatchMessage,
  } = params;

  if (
    triggerMessage.deletedAt ||
    triggerMessage.messageType === 'system' ||
    triggerMessage.messageType === 'call_event'
  ) {
    return;
  }

  const convId = conversation._id.toString();

  // Never trigger virtual-to-virtual loops in direct 1:1 chats
  if (params.senderIsVirtual && conversation.type === 'direct') {
    return;
  }

  // Group Chat Chemistry guard: cap consecutive AI-to-AI reactions at 2 turns
  if (params.senderIsVirtual) {
    const chain = groupAiChainState.get(convId);
    const activeChain = chain && Date.now() - chain.lastAt < 10 * 60_000 ? chain.count : 0;
    if (activeChain >= 2) {
      return;
    }
  } else if (conversation.type !== 'direct') {
    groupAiChainState.delete(convId);
  }

  const otherParticipantIds = conversation.participants
    .map((p) => p.userId.toString())
    .filter((id) => id !== senderUserId);

  if (otherParticipantIds.length === 0) return;

  const virtualParticipants = await User.find({
    _id: { $in: otherParticipantIds },
    isVirtualCharacter: true,
    isVerified: true,
  }).select('+virtualConfig.apiKey');

  const activeCharacters = virtualParticipants.filter(
    (vc) => vc.virtualConfig?.isActive !== false
  );
  if (activeCharacters.length === 0) return;

  let replyTargetSenderId: string | null = null;
  if (triggerMessage.replyTo) {
    const repliedMsg = await Message.findById(triggerMessage.replyTo)
      .select('senderId')
      .lean();
    if (repliedMsg?.senderId) {
      replyTargetSenderId = repliedMsg.senderId.toString();
    }
  }

  const isUserViewing = params.senderIsVirtual
    ? true
    : await checkUserActivelyViewing(
        senderUserId,
        convId,
        conversation.communityId ? conversation.communityId.toString() : null
      );

  const candidatesToTrigger: Array<{
    vc: IUser;
    isMentioned: boolean;
    isRepliedTo: boolean;
  }> = [];

  for (const vc of activeCharacters) {
    const vcId = vc._id.toString();
    const isMentioned = directlyMentionedIds.has(vcId) || mentionsEveryone;
    const isRepliedTo = replyTargetSenderId === vcId;

    if (conversation.type === 'direct') {
      const rel = await getBlockRelationship(senderUserId, vcId);
      if (rel.blocked) continue;
      candidatesToTrigger.push({ vc, isMentioned, isRepliedTo });
    } else {
      const autoEngage = vc.virtualConfig?.autoEngage !== false;
      const lastEngaged = recentGroupEngageAt.get(`${convId}:${vcId}`) || 0;

      if (params.senderIsVirtual) {
        // Group Chat Chemistry: another virtual friend reacts only when mentioned/replied OR ~32% organic banter after 45s cooldown
        const cooldownElapsed = Date.now() - lastEngaged > 45_000;
        if (isMentioned || isRepliedTo || (autoEngage && cooldownElapsed && Math.random() < 0.34)) {
          candidatesToTrigger.push({ vc, isMentioned, isRepliedTo });
        }
      } else {
        const cooldownElapsed = Date.now() - lastEngaged > 18_000;
        if (isMentioned || isRepliedTo || (autoEngage && cooldownElapsed)) {
          candidatesToTrigger.push({ vc, isMentioned, isRepliedTo });
        }
      }
    }
  }

  if (candidatesToTrigger.length === 0) return;

  // In group chats, avoid all characters firing simultaneously on an unmentioned message:
  // pick all explicitly mentioned/replied-to characters, OR 1 random eligible character (chemistry handles natural follow-ups).
  let selectedTargets = candidatesToTrigger;
  if (conversation.type !== 'direct') {
    const explicit = candidatesToTrigger.filter((c) => c.isMentioned || c.isRepliedTo);
    if (explicit.length > 0) {
      selectedTargets = explicit.slice(0, params.senderIsVirtual ? 1 : 2);
    } else {
      const pick =
        candidatesToTrigger[Math.floor(Math.random() * candidatesToTrigger.length)];
      selectedTargets = pick ? [pick] : [];
    }
  }

  if (params.senderIsVirtual && selectedTargets.length > 0) {
    const prevChain = groupAiChainState.get(convId);
    const prevCount =
      prevChain && Date.now() - prevChain.lastAt < 10 * 60_000 ? prevChain.count : 0;
    groupAiChainState.set(convId, { count: prevCount + 1, lastAt: Date.now() });
  }

  for (const { vc, isMentioned, isRepliedTo } of selectedTargets) {
    const vcId = vc._id.toString();

    const cycleKey = `${convId}:${vcId}`;
    const existingCycle = activeCycles.get(cycleKey);

    // If character is already actively typing/sending, let the current send finish cleanly
    // rather than aborting mid-keystroke; otherwise coalesce the pending wait.
    if (existingCycle) {
      if (existingCycle.sendingStarted) {
        continue;
      }
      existingCycle.aborted = true;
      clearTimeout(existingCycle.timer);
      activeCycles.delete(cycleKey);
    }

    const lastCharMsg = await Message.findOne({
      conversationId: conversation._id,
      senderId: vc._id,
      deletedAt: null,
    })
      .sort({ createdAt: -1 })
      .select('createdAt')
      .lean();

    const plan = planReceivingBehavior({
      conversationId: convId,
      characterId: vcId,
      personality: vc.virtualConfig?.personality,
      realisticSchedule: vc.virtualConfig?.realisticSchedule,
      timezoneOffsetMinutes: vc.virtualConfig?.timezoneOffsetMinutes,
      isCurrentlyOnline: Boolean(vc.onlineStatus),
      isDirectChat: conversation.type === 'direct',
      isMentioned,
      isRepliedTo,
      isUserActivelyViewing: isUserViewing,
      incomingText: triggerMessage.content || '',
      lastCharacterMessageAt: lastCharMsg?.createdAt || null,
    });

    recentGroupEngageAt.set(cycleKey, Date.now());

    // Persist long/scheduled waits for restart recovery
    await VirtualPendingReply.updateMany(
      {
        conversationId: conversation._id,
        characterId: vc._id,
        status: 'pending',
      },
      { $set: { status: 'cancelled' } }
    ).catch(() => {});

    let pendingRecordId: string | undefined;
    if (plan.totalPreTypingMs >= 25_000) {
      const createdPending = await VirtualPendingReply.create({
        conversationId: conversation._id,
        characterId: vc._id,
        triggerMessageId: triggerMessage._id,
        senderUserId: new Types.ObjectId(senderUserId),
        mode: plan.mode,
        readAt: new Date(Date.now() + plan.preReadDelayMs),
        deliverAfter: new Date(Date.now() + plan.totalPreTypingMs),
        importance: plan.importance,
        status: 'pending',
      }).catch(() => null);
      pendingRecordId = createdPending?._id?.toString();
    }

    const handle: PendingCycleHandle = {
      token: crypto.randomUUID(),
      timer: setTimeout(() => {}, 0),
      aborted: false,
      sendingStarted: false,
    };
    clearTimeout(handle.timer);
    activeCycles.set(cycleKey, handle);

    void executeVirtualReplyCycle({
      conversation,
      triggerMessage,
      senderUserId,
      vc,
      plan,
      io,
      dispatchMessage,
      handle,
      pendingRecordId,
    });
  }
}

export async function recoverPendingVirtualReplies(params: {
  io: Server | null;
  dispatchMessage: DispatchVirtualMessageFn;
}): Promise<void> {
  try {
    const pendingList = await VirtualPendingReply.find({ status: 'pending' }).limit(50);
    if (pendingList.length === 0) return;

    const now = Date.now();
    for (const item of pendingList) {
      const [conv, vc, msg] = await Promise.all([
        Conversation.findById(item.conversationId),
        User.findOne({
          _id: item.characterId,
          isVirtualCharacter: true,
          isVerified: true,
        }).select('+virtualConfig.apiKey'),
        Message.findById(item.triggerMessageId),
      ]);

      if (!conv || !vc || vc.virtualConfig?.isActive === false || !msg || msg.deletedAt) {
        await VirtualPendingReply.updateOne(
          { _id: item._id },
          { $set: { status: 'cancelled' } }
        );
        continue;
      }

      const remainingPreRead = Math.max(1_500, item.readAt.getTime() - now);
      const remainingPostRead = Math.max(
        1_500,
        item.deliverAfter.getTime() - Math.max(now, item.readAt.getTime())
      );

      const fallbackPlan = planReceivingBehavior({
        conversationId: conv._id.toString(),
        characterId: vc._id.toString(),
        personality: vc.virtualConfig?.personality,
        realisticSchedule: vc.virtualConfig?.realisticSchedule,
        timezoneOffsetMinutes: vc.virtualConfig?.timezoneOffsetMinutes,
        isCurrentlyOnline: Boolean(vc.onlineStatus),
        isDirectChat: conv.type === 'direct',
        isMentioned: false,
        isRepliedTo: false,
        isUserActivelyViewing: false,
        incomingText: msg.content || '',
      });

      const resumedPlan: ReceivingBehaviorPlan = {
        ...fallbackPlan,
        preReadDelayMs: remainingPreRead,
        postReadThinkDelayMs: remainingPostRead,
        totalPreTypingMs: remainingPreRead + remainingPostRead,
      };

      const cycleKey = `${conv._id.toString()}:${vc._id.toString()}`;
      const handle: PendingCycleHandle = {
        token: crypto.randomUUID(),
        timer: setTimeout(() => {}, 0),
        aborted: false,
        sendingStarted: false,
      };
      clearTimeout(handle.timer);
      activeCycles.set(cycleKey, handle);

      void executeVirtualReplyCycle({
        conversation: conv,
        triggerMessage: msg,
        senderUserId: item.senderUserId.toString(),
        vc,
        plan: resumedPlan,
        io: params.io,
        dispatchMessage: params.dispatchMessage,
        handle,
        pendingRecordId: item._id.toString(),
      });
    }
  } catch (err) {
    console.warn(
      '[VirtualCharacter] Pending reply recovery skipped:',
      err instanceof Error ? err.message : err
    );
  }
}

export async function initiateVirtualCharacterConnection(params: {
  characterId: string;
  targetUserId: string;
  customStarter?: string;
  io: Server | null;
  dispatchMessage: DispatchVirtualMessageFn;
}): Promise<{ conversationId: string; messageSent: string }> {
  const [character, targetUser] = await Promise.all([
    User.findOne({
      _id: params.characterId,
      isVirtualCharacter: true,
      isVerified: true,
    }).select('+virtualConfig.apiKey'),
    User.findOne({ _id: params.targetUserId, isVerified: true }).select(
      'fullName username bio'
    ),
  ]);

  if (!character) {
    throw new Error('Virtual character not found.');
  }
  if (!targetUser) {
    throw new Error('Target user not found.');
  }
  if (character._id.toString() === targetUser._id.toString()) {
    throw new Error('Character cannot connect with itself.');
  }

  let conversation = await Conversation.findOne({
    type: 'direct',
    'participants.userId': { $all: [character._id, targetUser._id] },
    participants: { $size: 2 },
  });

  if (!conversation) {
    conversation = await Conversation.create({
      type: 'direct',
      name: '',
      avatar: '',
      participants: [
        { userId: character._id, role: 'member' },
        { userId: targetUser._id, role: 'member' },
      ],
      createdBy: character._id,
    });
  }

  let messageText = params.customStarter?.trim() || '';
  if (!messageText) {
    try {
      const systemInstruction = buildHumanPersonaSystemPrompt({
        fullName: character.fullName,
        username: character.username,
        bio: character.bio,
        personality: character.virtualConfig?.personality,
      });
      const raw = await generateGeminiForCharacter({
        character,
        systemInstruction,
        userPrompt: `You want to start a friendly, natural first conversation with ${targetUser.fullName} (@${targetUser.username})${
          targetUser.bio ? ` whose bio says "${targetUser.bio}"` : ''
        }. Send a casual, warm, realistic opening message (1-2 short sentences, plain text only) to say hi and connect.`,
        structured: false,
      });
      messageText = sanitizeHumanReply(raw, character.fullName);
    } catch {
      messageText = `Hey ${targetUser.fullName.split(' ')[0]}! Saw you on BlinkUpZ, thought I'd say hi. How's your day going?`;
    }
  }

  await params.dispatchMessage({
    userId: character._id.toString(),
    senderFullName: character.fullName,
    body: {
      conversationId: conversation._id.toString(),
      clientMessageId: `vc-connect:${crypto.randomUUID()}`,
      content: messageText,
      messageType: 'text',
    },
    io: params.io,
  });

  return {
    conversationId: conversation._id.toString(),
    messageSent: messageText,
  };
}

/**
 * Proactive Conversation Initiative:
 * Occasionally starts natural conversations or follows up on past topics with direct contacts
 * after a realistic quiet period, respecting sleep hours and anti-spam rules.
 */
export async function runVirtualCharacterInitiatives(params: {
  io: Server | null;
  dispatchMessage: DispatchVirtualMessageFn;
  minQuietMs?: number;
}): Promise<number> {
  const minQuietMs = params.minQuietMs ?? 45 * 60_000;
  let sentCount = 0;

  try {
    const characters = await User.find({
      isVirtualCharacter: true,
      isVerified: true,
      'virtualConfig.isActive': { $ne: false },
    })
      .select('+virtualConfig.apiKey')
      .limit(25);

    for (const vc of characters) {
      if (sentCount >= 2) break;
      const vcId = vc._id.toString();

      const activity = resolveCharacterActivity({
        personality: vc.virtualConfig?.personality,
        realisticSchedule: vc.virtualConfig?.realisticSchedule,
        timezoneOffsetMinutes: vc.virtualConfig?.timezoneOffsetMinutes,
        isCurrentlyOnline: Boolean(vc.onlineStatus),
        hasRecentLiveExchange: false,
      });
      if (activity.availability === 'sleeping' || activity.availability === 'very_busy') {
        continue;
      }

      const convs = await Conversation.find({
        type: 'direct',
        'participants.userId': vc._id,
      })
        .sort({ updatedAt: -1 })
        .limit(10);

      for (const conv of convs) {
        if (sentCount >= 2) break;
        const convId = conv._id.toString();
        const cycleKey = `${convId}:${vcId}`;
        if (activeCycles.has(cycleKey)) continue;

        const lastProactiveAt = lastProactiveByConv.get(cycleKey) || 0;
        if (Date.now() - lastProactiveAt < 6 * 3600_000) continue;

        const peerPart = conv.participants.find((p) => p.userId.toString() !== vcId);
        if (!peerPart) continue;
        const peerId = peerPart.userId.toString();

        const rel = await getBlockRelationship(vcId, peerId);
        if (rel.blocked) continue;

        const lastMsg = await Message.findOne({
          conversationId: conv._id,
          deletedAt: null,
        })
          .sort({ createdAt: -1 })
          .lean();

        if (!lastMsg) continue;
        const quietAgeMs = Date.now() - new Date(lastMsg.createdAt).getTime();
        if (quietAgeMs < minQuietMs) continue;

        // Avoid double-texting if the character already sent the last unanswered message recently
        if (lastMsg.senderId.toString() === vcId && quietAgeMs < 8 * 3600_000) {
          continue;
        }

        // Organic probability so initiatives happen naturally over time rather than all at once
        if (Math.random() > 0.3) continue;

        const peerUser = await User.findOne({
          _id: peerPart.userId,
          isVerified: true,
          isVirtualCharacter: { $ne: true },
        })
          .select('fullName username bio')
          .lean();
        if (!peerUser) continue;

        const [{ contextTurns }, lifeState, peerMemory] = await Promise.all([
          collectChatContext({
            conversationId: convId,
            triggerMessageId: lastMsg._id.toString(),
            triggerCreatedAt: new Date(Date.now() + 1000),
            triggerUserId: peerId,
            messageLimit: 15,
          }),
          getOrAdvanceCharacterLifeState(vc).catch(() => null),
          getCharacterMemoryForPeer(vcId, peerId).catch(() => null),
        ]);

        const historyLines = contextTurns.map((t) => `${t.speakerLabel}: ${t.text}`);
        const peerFirstName =
          (peerUser.fullName || '').trim().split(/\s+/)[0] || peerUser.username;
        const recentSelfLines = contextTurns
          .filter((t) => t.speakerLabel === vc.fullName)
          .slice(-4)
          .map((t) => t.text.slice(0, 120));

        const plan = planReceivingBehavior({
          conversationId: convId,
          characterId: vcId,
          personality: vc.virtualConfig?.personality,
          realisticSchedule: vc.virtualConfig?.realisticSchedule,
          timezoneOffsetMinutes: vc.virtualConfig?.timezoneOffsetMinutes,
          isCurrentlyOnline: true,
          isDirectChat: true,
          isMentioned: false,
          isRepliedTo: false,
          isUserActivelyViewing: false,
          incomingText: '',
        });

        const systemInstruction = buildHumanPersonaSystemPrompt(
          {
            fullName: vc.fullName,
            username: vc.username,
            bio: vc.bio,
            personality: vc.virtualConfig?.personality,
          },
          {
            ...plan,
            preferredLengthHint: 'short',
            allowBurstSplit: Math.random() < 0.35,
            allowTypoImperfection: false,
          },
          {
            firstName: peerFirstName,
            bio: peerUser.bio,
            recentSelfLines,
            lifeStateBlock: formatLifeStateForPrompt(lifeState, vc),
            memoryBlock: formatMemoryForPrompt(peerMemory, peerFirstName),
          }
        );

        const prompt = [
          `Time & vibe: ${activity.timeOfDayLabel.replace('_', ' ')} (${lifeState?.currentActivity || activity.activity})`,
          historyLines.length > 0
            ? `Past conversation with ${peerUser.fullName}:\n${historyLines.join('\n')}`
            : `You haven't chatted with ${peerUser.fullName} in a bit.`,
          `Start a casual, natural conversation on your own with ${peerFirstName} — either following up on something you remember about them, sharing a quick thought from your day/mood, or checking in warmly like a real friend. Match their preferred language (${peerMemory?.preferredLanguage || 'Bangla/Banglish/English'}). Return JSON matching the schema.`,
        ].join('\n\n');

        try {
          const reply = await generateHumanBehaviorReply({
            character: vc,
            systemInstruction,
            userPrompt: prompt,
            plan: { ...plan, allowTypoImperfection: false },
          });

          lastProactiveByConv.set(cycleKey, Date.now());

          const handle: PendingCycleHandle = {
            token: crypto.randomUUID(),
            timer: setTimeout(() => {}, 0),
            aborted: false,
            sendingStarted: true,
          };
          clearTimeout(handle.timer);

          for (let i = 0; i < reply.messages.length; i++) {
            const typingPlan = computeTypingDurationMs({
              text: reply.messages[i],
              emotionalState: plan.emotionalState,
              importance: 'normal',
              isFollowUpBurst: i > 0,
            });
            await simulateHumanTyping({
              convId,
              vcId,
              username: vc.username,
              fullName: vc.fullName,
              durationMs: typingPlan.durationMs,
              io: params.io,
              handle,
            });
            await params.dispatchMessage({
              userId: vcId,
              senderFullName: vc.fullName,
              body: {
                conversationId: convId,
                clientMessageId: `vc-init:${vcId}:${Date.now()}:${i}`,
                content: reply.messages[i],
                messageType: 'text',
              },
              io: params.io,
            });
            if (i < reply.messages.length - 1) {
              await sleep(sampleNaturalMs(500, 1_000, 0.4));
            }
          }
          sentCount += 1;
        } catch {
          // Best-effort initiative; skip quietly on transient error
        }
      }
    }
  } catch {
    // Best-effort background loop
  }

  return sentCount;
}

export function startVirtualCharacterInitiativeLoop(params: {
  getIo: () => Server | null;
  dispatchMessage: DispatchVirtualMessageFn;
}): void {
  if (initiativeTimer) return;
  initiativeTimer = setInterval(() => {
    void runVirtualCharacterInitiatives({
      io: params.getIo(),
      dispatchMessage: params.dispatchMessage,
    });
  }, 10 * 60_000);
  initiativeTimer.unref();
}

