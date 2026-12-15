import { Type } from '@google/genai';
import { Types } from 'mongoose';
import type { IUser } from '../models/User.ts';
import {
  VirtualCharacterMemory,
  type IVirtualCharacterMemory,
  type MemoryFactCategory,
  type PreferredChatLanguage,
} from '../models/VirtualCharacterMemory.ts';
import { generateGeminiForCharacter } from './ai/virtualCharacterGeminiHelper.ts';

const MAX_FACTS_PER_PEER = 15;
const MAX_COVERED_TOPICS = 12;
const MAX_SELF_STATEMENTS = 10;

const MEMORY_EXTRACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    newFacts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          fact: {
            type: Type.STRING,
            description: 'Short, specific personal fact about the user (max 120 chars)',
          },
          category: {
            type: Type.STRING,
            description: 'One of: personal, preference, event, mood, relationship',
          },
        },
        required: ['fact', 'category'],
      },
    },
    coveredTopicsOrQuestions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Short labels (max 90 chars) for questions already asked/answered or topics already covered in this exchange (e.g. "Asked how user is doing", "Discussed user math exam")',
    },
    selfStatements: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Short statements (max 110 chars) of what the character themselves just claimed, promised, or said they are doing (e.g. "Said they are studying right now", "Promised to call later")',
    },
    conversationRecap: {
      type: Type.STRING,
      nullable: true,
      description:
        'Updated concise 1-2 sentence rolling summary (max 450 chars) of what happened and what was discussed in this conversation so far, merging prior recap with this exchange.',
    },
    nickname: {
      type: Type.STRING,
      nullable: true,
      description: 'Preferred name or nickname if the user shared one, else null',
    },
    vibeNote: {
      type: Type.STRING,
      nullable: true,
      description: 'Updated 1-sentence bond/relationship vibe summary, else null',
    },
  },
  required: ['newFacts'],
};

export function detectLanguageHint(text: string): PreferredChatLanguage | null {
  const clean = text.trim();
  if (!clean) return null;
  const hasBanglaScript = /[\u0980-\u09FF]/.test(clean);
  const banglishMatches = clean
    .toLowerCase()
    .match(
      /\b(ami|tumi|tui|apni|kemon|acho|aso|korcho|korso|koro|korbo|hobe|hoise|hoyeche|naa?|keno|kothay|ki|obosta|khobor|bhalo|valo|onek|khub|accha|arre|yaar|bhai|apu|bondhu|mon|kharap|kosto|khushi|sotti|tomar|amar|amader|tomader|ekhon|pore|kal|ajke|aj|rato|ghuma|khecho|khaiso)\b/g
    );
  if (hasBanglaScript) return 'bangla';
  if (banglishMatches && banglishMatches.length >= 2) return 'banglish';
  if (banglishMatches && banglishMatches.length === 1 && clean.split(/\s+/).length <= 8) {
    return 'banglish';
  }
  if (/^[a-z0-9\s.,!?'"():;\-/@#$%^&*+=~`]+$/i.test(clean) && clean.length >= 6) {
    return 'english';
  }
  return null;
}

function shouldAttemptMemoryExtraction(
  userText: string,
  replyText: string,
  interactionCount: number
): boolean {
  const cleanUser = userText.trim();
  const cleanReply = replyText.trim();
  if (!cleanUser && !cleanReply) return false;

  const personalSignal =
    /\b(i am|i'm|im|my |mine|i like|i love|i hate|prefer|studying|work|working|job|exam|test|birthday|college|university|school|live|from |brother|sister|mom|dad|friend|pet|favorite|fav|hobby|game|music|movie|food|travel|tomorrow|next week|tonight|sick|fever|busy|class|call|sorry|promise|later|ami |amar |amader |exam|porikkha|kaj|basha|bari|pochondo|bhalobashi|valobashi|khai|thaki|korchi|kortesi|jachhi|jabo|pore|ekhon)\b/i;

  if (personalSignal.test(cleanUser) || personalSignal.test(cleanReply)) {
    return true;
  }
  // Track questions asked or substantial messages
  if (cleanUser.length >= 30 || cleanReply.includes('?')) {
    return true;
  }
  // Periodic rolling recap every 3 turns even for casual short chats
  return interactionCount > 0 && interactionCount % 3 === 2;
}

function mergeUniqueRollingStrings(
  existing: string[],
  incoming: string[],
  maxItems: number,
  maxItemLen: number
): string[] {
  const result = [...existing];
  for (const rawItem of incoming) {
    const clean = rawItem.trim().slice(0, maxItemLen);
    if (clean.length < 4) continue;
    const norm = clean.toLowerCase().replace(/[^a-z0-9\u0980-\u09ff\s]/g, '');
    const dupIdx = result.findIndex((item) => {
      const iNorm = item.toLowerCase().replace(/[^a-z0-9\u0980-\u09ff\s]/g, '');
      return iNorm === norm || (iNorm.length > 10 && (iNorm.includes(norm) || norm.includes(iNorm)));
    });
    if (dupIdx !== -1) {
      result.splice(dupIdx, 1);
    }
    result.push(clean);
  }
  return result.slice(-maxItems);
}

export async function getCharacterMemoryForPeer(
  characterId: string | Types.ObjectId,
  peerUserId: string | Types.ObjectId
): Promise<IVirtualCharacterMemory | null> {
  try {
    return await VirtualCharacterMemory.findOne({
      characterId:
        typeof characterId === 'string' ? new Types.ObjectId(characterId) : characterId,
      peerUserId:
        typeof peerUserId === 'string' ? new Types.ObjectId(peerUserId) : peerUserId,
    }).lean<IVirtualCharacterMemory | null>();
  } catch {
    return null;
  }
}

export function formatMemoryForPrompt(
  memory: IVirtualCharacterMemory | null | undefined,
  peerFirstName: string
): string {
  if (!memory) return '';
  const lines: string[] = [];
  if (memory.preferredLanguage && memory.preferredLanguage !== 'mixed') {
    lines.push(`- ${peerFirstName}'s usual chat language: ${memory.preferredLanguage}`);
  }
  if (memory.nickname) {
    lines.push(`- Nickname / how they like to be called: ${memory.nickname}`);
  }
  if (memory.vibeNote) {
    lines.push(`- Your bond vibe with ${peerFirstName}: ${memory.vibeNote}`);
  }
  if (memory.conversationRecap) {
    lines.push(
      `- Ongoing conversation continuity recap (MUST stay consistent with what happened): ${memory.conversationRecap}`
    );
  }
  if (memory.characterSelfStatements && memory.characterSelfStatements.length > 0) {
    lines.push(
      `- Things YOU already told/promised ${peerFirstName} recently (NEVER contradict these):`
    );
    for (const stmt of memory.characterSelfStatements.slice(-8)) {
      lines.push(`  • ${stmt}`);
    }
  }
  if (memory.recentTopicsOrQuestions && memory.recentTopicsOrQuestions.length > 0) {
    lines.push(
      `- Questions/topics ALREADY asked or covered with ${peerFirstName} (DO NOT ask these again):`
    );
    for (const topic of memory.recentTopicsOrQuestions.slice(-10)) {
      lines.push(`  • ${topic}`);
    }
  }
  if (memory.facts && memory.facts.length > 0) {
    lines.push(
      `- Personal things you already know about ${peerFirstName} (use naturally when relevant—never re-ask things you already know):`
    );
    for (const item of memory.facts.slice(-12)) {
      lines.push(`  • [${item.category}] ${item.fact}`);
    }
  }
  return lines.join('\n');
}

export async function recordCharacterSelfStatementInMemory(params: {
  characterId: string | Types.ObjectId;
  peerUserId: string | Types.ObjectId;
  statement?: string;
  topic?: string;
  recapNote?: string;
}): Promise<void> {
  try {
    const charObj =
      typeof params.characterId === 'string'
        ? new Types.ObjectId(params.characterId)
        : params.characterId;
    const peerObj =
      typeof params.peerUserId === 'string'
        ? new Types.ObjectId(params.peerUserId)
        : params.peerUserId;

    const existing = await VirtualCharacterMemory.findOne({
      characterId: charObj,
      peerUserId: peerObj,
    });

    const nextSelf = params.statement
      ? mergeUniqueRollingStrings(
          existing?.characterSelfStatements || [],
          [params.statement],
          MAX_SELF_STATEMENTS,
          140
        )
      : existing?.characterSelfStatements || [];

    const nextTopics = params.topic
      ? mergeUniqueRollingStrings(
          existing?.recentTopicsOrQuestions || [],
          [params.topic],
          MAX_COVERED_TOPICS,
          110
        )
      : existing?.recentTopicsOrQuestions || [];

    const updateSet: Record<string, unknown> = {
      characterSelfStatements: nextSelf,
      recentTopicsOrQuestions: nextTopics,
    };
    if (params.recapNote) {
      const base = existing?.conversationRecap ? `${existing.conversationRecap} ` : '';
      updateSet.conversationRecap = `${base}${params.recapNote}`.trim().slice(-560);
    }

    await VirtualCharacterMemory.findOneAndUpdate(
      { characterId: charObj, peerUserId: peerObj },
      { $set: updateSet },
      { upsert: true }
    );
  } catch {
    // Best-effort continuity update
  }
}

export async function extractAndSavePeerMemoryInBackground(params: {
  character: IUser;
  peerUserId: string;
  peerFullName: string;
  messageId: string;
  userMessageText: string;
  characterReplyText: string;
}): Promise<void> {
  const { character, peerUserId, peerFullName, messageId, userMessageText, characterReplyText } =
    params;

  try {
    if (!Types.ObjectId.isValid(peerUserId) || !Types.ObjectId.isValid(messageId)) return;

    const detectedLang = detectLanguageHint(userMessageText);
    const existing = await VirtualCharacterMemory.findOne({
      characterId: character._id,
      peerUserId: new Types.ObjectId(peerUserId),
    });

    if (existing?.lastExtractedMessageId?.toString() === messageId) {
      return;
    }

    const interactionCount = existing?.interactionCount || 0;
    if (!shouldAttemptMemoryExtraction(userMessageText, characterReplyText, interactionCount)) {
      await VirtualCharacterMemory.findOneAndUpdate(
        {
          characterId: character._id,
          peerUserId: new Types.ObjectId(peerUserId),
        },
        {
          $set: {
            ...(detectedLang ? { preferredLanguage: detectedLang } : {}),
            lastExtractedMessageId: new Types.ObjectId(messageId),
          },
          $inc: { interactionCount: 1 },
        },
        { upsert: true }
      );
      return;
    }

    const existingFactsList = (existing?.facts || [])
      .map((f) => `- [${f.category}] ${f.fact}`)
      .join('\n');
    const existingSelfList = (existing?.characterSelfStatements || [])
      .map((s) => `- ${s}`)
      .join('\n');
    const existingTopicsList = (existing?.recentTopicsOrQuestions || [])
      .map((t) => `- ${t}`)
      .join('\n');

    const raw = await generateGeminiForCharacter({
      character,
      systemInstruction: [
        'Update conversation memory & continuity between the AI character and the user:',
        '1) newFacts: ONLY genuine personal facts about the user (studies/work, hobbies, favorites, upcoming exams/events, pets, family, city, mood/health updates). Keep concise (<110 chars, third person about the user). Do NOT store greetings as facts.',
        '2) coveredTopicsOrQuestions: Short notes of questions already asked/answered or topics covered in this turn (so the character never asks the same question twice).',
        '3) selfStatements: Anything the character themselves just claimed, is currently doing, or promised (e.g. "Told user they are studying", "Said they cannot video call right now").',
        '4) conversationRecap: Merge the prior recap with this exchange into a crisp 1-2 sentence rolling summary (what happened, ongoing plans/context).',
      ].join('\n'),
      userPrompt: [
        `User name: ${peerFullName}`,
        existing?.conversationRecap
          ? `Prior conversation recap:\n${existing.conversationRecap}`
          : '',
        existingFactsList ? `Already remembered user facts:\n${existingFactsList}` : '',
        existingSelfList ? `Previous character claims/promises:\n${existingSelfList}` : '',
        existingTopicsList ? `Recently covered questions/topics:\n${existingTopicsList}` : '',
        `User said: "${userMessageText.slice(0, 600)}"`,
        characterReplyText
          ? `Character replied: "${characterReplyText.slice(0, 450)}"`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      responseSchema: MEMORY_EXTRACTION_SCHEMA,
      structured: true,
      temperature: 0.2,
      maxRounds: 1,
    });

    const parsed = JSON.parse(raw) as {
      newFacts?: Array<{ fact?: string; category?: string }>;
      coveredTopicsOrQuestions?: unknown;
      selfStatements?: unknown;
      conversationRecap?: string | null;
      nickname?: string | null;
      vibeNote?: string | null;
    };

    const validCategories: MemoryFactCategory[] = [
      'personal',
      'preference',
      'event',
      'mood',
      'relationship',
    ];

    const currentFacts = [...(existing?.facts || [])];
    const incomingFacts = Array.isArray(parsed.newFacts) ? parsed.newFacts : [];

    for (const item of incomingFacts.slice(0, 3)) {
      const cleanFact = (item.fact || '').trim().slice(0, 170);
      if (cleanFact.length < 6) continue;
      const cat = validCategories.includes(item.category as MemoryFactCategory)
        ? (item.category as MemoryFactCategory)
        : 'personal';

      const norm = cleanFact.toLowerCase().replace(/[^a-z0-9\u0980-\u09ff\s]/g, '');
      const dupIndex = currentFacts.findIndex((f) => {
        const fNorm = f.fact.toLowerCase().replace(/[^a-z0-9\u0980-\u09ff\s]/g, '');
        return (
          fNorm === norm ||
          (fNorm.length > 14 && (fNorm.includes(norm) || norm.includes(fNorm)))
        );
      });

      if (dupIndex !== -1) {
        currentFacts[dupIndex] = { fact: cleanFact, category: cat, updatedAt: new Date() };
      } else {
        currentFacts.push({ fact: cleanFact, category: cat, updatedAt: new Date() });
      }
    }

    const trimmedFacts = currentFacts
      .sort((a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime())
      .slice(-MAX_FACTS_PER_PEER);

    const incomingTopics = Array.isArray(parsed.coveredTopicsOrQuestions)
      ? parsed.coveredTopicsOrQuestions.filter((t): t is string => typeof t === 'string')
      : [];
    const mergedTopics = mergeUniqueRollingStrings(
      existing?.recentTopicsOrQuestions || [],
      incomingTopics,
      MAX_COVERED_TOPICS,
      110
    );

    const incomingSelf = Array.isArray(parsed.selfStatements)
      ? parsed.selfStatements.filter((s): s is string => typeof s === 'string')
      : [];
    const mergedSelf = mergeUniqueRollingStrings(
      existing?.characterSelfStatements || [],
      incomingSelf,
      MAX_SELF_STATEMENTS,
      140
    );

    const updateSet: Record<string, unknown> = {
      facts: trimmedFacts,
      recentTopicsOrQuestions: mergedTopics,
      characterSelfStatements: mergedSelf,
      lastExtractedMessageId: new Types.ObjectId(messageId),
    };
    if (detectedLang) {
      updateSet.preferredLanguage = detectedLang;
    }
    if (typeof parsed.conversationRecap === 'string' && parsed.conversationRecap.trim()) {
      updateSet.conversationRecap = parsed.conversationRecap.trim().slice(0, 560);
    }
    if (typeof parsed.nickname === 'string' && parsed.nickname.trim()) {
      updateSet.nickname = parsed.nickname.trim().slice(0, 40);
    }
    if (typeof parsed.vibeNote === 'string' && parsed.vibeNote.trim()) {
      updateSet.vibeNote = parsed.vibeNote.trim().slice(0, 210);
    }

    await VirtualCharacterMemory.findOneAndUpdate(
      {
        characterId: character._id,
        peerUserId: new Types.ObjectId(peerUserId),
      },
      {
        $set: updateSet,
        $inc: { interactionCount: 1 },
      },
      { upsert: true }
    );
  } catch {
    // Non-blocking background memory extraction; ignore transient errors
  }
}

export async function listCharacterMemoriesForAdmin(characterId: string) {
  if (!Types.ObjectId.isValid(characterId)) return [];
  const docs = await VirtualCharacterMemory.find({
    characterId: new Types.ObjectId(characterId),
  })
    .populate('peerUserId', 'fullName username avatar')
    .sort({ updatedAt: -1 })
    .limit(50)
    .lean();

  return docs.map((d) => {
    const peer = d.peerUserId as unknown as {
      _id?: Types.ObjectId;
      fullName?: string;
      username?: string;
      avatar?: string;
    } | null;
    return {
      id: d._id.toString(),
      peerUserId: peer?._id ? peer._id.toString() : String(d.peerUserId),
      peerFullName: peer?.fullName || 'User',
      peerUsername: peer?.username || '',
      peerAvatar: peer?.avatar || '',
      preferredLanguage: d.preferredLanguage,
      nickname: d.nickname || '',
      vibeNote: d.vibeNote || '',
      conversationRecap: d.conversationRecap || '',
      interactionCount: d.interactionCount || 0,
      facts: (d.facts || []).map((f) => ({
        fact: f.fact,
        category: f.category,
        updatedAt: f.updatedAt,
      })),
      updatedAt: d.updatedAt,
    };
  });
}

export async function clearCharacterPeerMemory(
  characterId: string,
  peerUserId: string
): Promise<boolean> {
  if (!Types.ObjectId.isValid(characterId) || !Types.ObjectId.isValid(peerUserId)) {
    return false;
  }
  const res = await VirtualCharacterMemory.deleteOne({
    characterId: new Types.ObjectId(characterId),
    peerUserId: new Types.ObjectId(peerUserId),
  });
  return res.deletedCount > 0;
}
