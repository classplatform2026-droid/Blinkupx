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

function shouldAttemptMemoryExtraction(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 14) return false;
  const personalSignal =
    /\b(i am|i'm|im|my |mine|i like|i love|i hate|prefer|studying|work|working|job|exam|test|birthday|college|university|school|live|from |brother|sister|mom|dad|friend|pet|favorite|fav|hobby|game|music|movie|food|travel|tomorrow|next week|tonight|sick|fever|ami |amar |amader |exam|porikkha|kaj|basha|bari|pochondo|bhalobashi|valobashi|khai|thaki)\b/i;
  if (personalSignal.test(clean)) return true;
  return clean.length >= 45;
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
  if (memory.facts && memory.facts.length > 0) {
    lines.push(
      `- Personal things you remember about ${peerFirstName} (bring these up naturally when relevant, never all at once):`
    );
    for (const item of memory.facts.slice(-12)) {
      lines.push(`  • [${item.category}] ${item.fact}`);
    }
  }
  return lines.join('\n');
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

    // Always track interaction count & language quickly even for short chats
    if (!shouldAttemptMemoryExtraction(userMessageText)) {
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

    const raw = await generateGeminiForCharacter({
      character,
      systemInstruction: [
        'Extract ONLY genuine, enduring or near-term personal mini-memories about the user from their message (e.g. name/nickname, studies/work, hobbies, favorites, upcoming exams/events, pets, family, city, emotional life updates).',
        'Do NOT store trivial greetings, generic small talk, or facts about the AI character.',
        'Keep each fact super concise (under 110 chars, third person about the user, e.g. "Has a math exam on Friday", "Loves iced coffee and late-night music").',
        'If nothing memorable was shared, return empty newFacts [].',
      ].join('\n'),
      userPrompt: [
        `User name: ${peerFullName}`,
        existingFactsList ? `Already remembered facts:\n${existingFactsList}` : '',
        `User said: "${userMessageText.slice(0, 600)}"`,
        characterReplyText
          ? `Your reply: "${characterReplyText.slice(0, 300)}"`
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

    const updateSet: Record<string, unknown> = {
      facts: trimmedFacts,
      lastExtractedMessageId: new Types.ObjectId(messageId),
    };
    if (detectedLang) {
      updateSet.preferredLanguage = detectedLang;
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
