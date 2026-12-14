import { Type } from '@google/genai';
import { Types } from 'mongoose';
import type { IUser } from '../models/User.ts';
import {
  VirtualCharacterLifeState,
  type DailyMoodType,
  type IVirtualCharacterLifeState,
} from '../models/VirtualCharacterLifeState.ts';
import { generateGeminiForCharacter } from './ai/virtualCharacterGeminiHelper.ts';
import { resolveCharacterActivity } from './humanBehaviorEngine.ts';

const VALID_MOODS: DailyMoodType[] = [
  'chill',
  'happy',
  'tired',
  'busy',
  'stressed',
  'excited',
  'cozy',
  'melancholic',
  'playful',
];

const LIFE_STATE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mood: {
      type: Type.STRING,
      description:
        'One of: chill, happy, tired, busy, stressed, excited, cozy, melancholic, playful',
    },
    moodReason: {
      type: Type.STRING,
      description: 'Short natural reason for today mood (under 140 chars)',
    },
    morning: { type: Type.STRING, description: 'Mini morning update (under 140 chars)' },
    afternoon: { type: Type.STRING, description: 'Mini afternoon update (under 140 chars)' },
    evening: { type: Type.STRING, description: 'Mini evening update (under 140 chars)' },
    lateNight: { type: Type.STRING, description: 'Mini late-night update (under 140 chars)' },
  },
  required: ['mood', 'moodReason', 'morning', 'afternoon', 'evening', 'lateNight'],
};

const inFlightLifeCreation = new Map<string, Promise<IVirtualCharacterLifeState | null>>();

export function getCharacterLocalDateInfo(timezoneOffsetMinutes?: number): {
  localDateKey: string;
  localHour: number;
  block: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours';
} {
  const offsetMin = Number.isFinite(timezoneOffsetMinutes)
    ? Number(timezoneOffsetMinutes)
    : 360;
  const localMs = Date.now() + offsetMin * 60_000;
  const localDate = new Date(localMs);
  const year = localDate.getUTCFullYear();
  const month = String(localDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(localDate.getUTCDate()).padStart(2, '0');
  const localHour = localDate.getUTCHours();

  let block: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours';
  if (localHour >= 6 && localHour < 12) {
    block = 'morning';
  } else if (localHour >= 12 && localHour < 17) {
    block = 'afternoon';
  } else if (localHour >= 17 && localHour < 23) {
    block = 'evening';
  } else if (localHour === 23 || localHour === 0) {
    block = 'late_night';
  } else {
    block = 'sleep_hours';
  }

  return {
    localDateKey: `${year}-${month}-${day}`,
    localHour,
    block,
  };
}

function buildFallbackLifePlan(character: IUser): {
  mood: DailyMoodType;
  moodReason: string;
  dailyArc: { morning: string; afternoon: string; evening: string; lateNight: string };
} {
  const pLower = (character.virtualConfig?.personality || '').toLowerCase();
  const isStudent = /student|class|university|campus|exam/.test(pLower);
  const isWorker = /work|office|job|engineer|designer|developer/.test(pLower);

  const fallbackPool: Array<{
    mood: DailyMoodType;
    moodReason: string;
    dailyArc: { morning: string; afternoon: string; evening: string; lateNight: string };
  }> = [
    {
      mood: 'chill',
      moodReason: 'taking today easy after finally getting decent rest',
      dailyArc: {
        morning: isStudent
          ? 'woke up slightly late and grabbed quick tea before morning classes'
          : 'slow morning with coffee and scrolling through messages',
        afternoon: isWorker
          ? 'wrapping up afternoon tasks with music playing in the background'
          : 'had lunch late and hanging out indoors away from the heat',
        evening: 'went for a short evening walk and grabbed street snacks',
        lateNight: 'chilling on phone in bed watching random reels',
      },
    },
    {
      mood: 'cozy',
      moodReason: 'feeling relaxed and wanting warm snacks and good chats',
      dailyArc: {
        morning: 'had a quiet breakfast and listened to favorite songs',
        afternoon: 'lazy afternoon scrolling and procrastinating a bit',
        evening: 'making tea and catching up with friends online',
        lateNight: 'winding down late under the blanket texting',
      },
    },
    {
      mood: 'playful',
      moodReason: 'in a surprisingly good, talkative mood today',
      dailyArc: {
        morning: 'woke up energized and texted friends right away',
        afternoon: isStudent
          ? 'surviving boring afternoon lectures by joking around'
          : 'done with the heavy stuff, just messing around online',
        evening: 'listening to upbeat music and planning weekend hangout ideas',
        lateNight: 'still wide awake and looking for someone fun to talk to',
      },
    },
  ];

  const seedIndex =
    character._id.toString().charCodeAt(character._id.toString().length - 1) %
    fallbackPool.length;
  return fallbackPool[seedIndex];
}

function selectActivityFromArc(
  arc: { morning: string; afternoon: string; evening: string; lateNight: string },
  block: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours'
): string {
  switch (block) {
    case 'morning':
      return arc.morning;
    case 'afternoon':
      return arc.afternoon;
    case 'evening':
      return arc.evening;
    case 'late_night':
    case 'sleep_hours':
      return arc.lateNight;
  }
}

async function createDailyLifeState(
  character: IUser,
  localDateKey: string,
  block: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours'
): Promise<IVirtualCharacterLifeState | null> {
  const fallback = buildFallbackLifePlan(character);
  let chosen = fallback;

  try {
    const raw = await generateGeminiForCharacter({
      character,
      systemInstruction: [
        `Generate a realistic, relatable, ordinary daily mood & mini-life story for ${character.fullName} (@${character.username}).`,
        character.bio ? `Bio: ${character.bio}` : '',
        character.virtualConfig?.personality
          ? `Personality: ${character.virtualConfig.personality}`
          : '',
        'Keep it grounded, everyday, believable (like a real Bangladeshi/global young adult—tea/coffee, classes/work, traffic, weather, snacks, music, tired/hyped moments). Never cheesy or dramatic.',
      ]
        .filter(Boolean)
        .join('\n'),
      userPrompt: `Date: ${localDateKey}. Generate today's consistent mood and 4 short time-of-day life updates (morning, afternoon, evening, lateNight).`,
      responseSchema: LIFE_STATE_SCHEMA,
      structured: true,
      temperature: 0.9,
      maxRounds: 1,
    });

    const parsed = JSON.parse(raw) as Partial<{
      mood: string;
      moodReason: string;
      morning: string;
      afternoon: string;
      evening: string;
      lateNight: string;
    }>;

    const moodCandidate = (parsed.mood || '').trim().toLowerCase() as DailyMoodType;
    const validMood = VALID_MOODS.includes(moodCandidate) ? moodCandidate : fallback.mood;

    chosen = {
      mood: validMood,
      moodReason:
        (parsed.moodReason || '').trim().slice(0, 260) || fallback.moodReason,
      dailyArc: {
        morning: (parsed.morning || '').trim().slice(0, 260) || fallback.dailyArc.morning,
        afternoon:
          (parsed.afternoon || '').trim().slice(0, 260) || fallback.dailyArc.afternoon,
        evening: (parsed.evening || '').trim().slice(0, 260) || fallback.dailyArc.evening,
        lateNight:
          (parsed.lateNight || '').trim().slice(0, 260) || fallback.dailyArc.lateNight,
      },
    };
  } catch {
    // Use deterministic fallback when Gemini is busy/unavailable
  }

  const currentActivity = selectActivityFromArc(chosen.dailyArc, block);

  try {
    const doc = await VirtualCharacterLifeState.findOneAndUpdate(
      { characterId: character._id, localDateKey },
      {
        $setOnInsert: {
          characterId: character._id,
          localDateKey,
          mood: chosen.mood,
          moodReason: chosen.moodReason,
          currentActivity,
          dailyArc: chosen.dailyArc,
          lastUpdatedBlock: block,
          ttlCleanupAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return doc;
  } catch {
    return VirtualCharacterLifeState.findOne({
      characterId: character._id,
      localDateKey,
    });
  }
}

export async function getOrAdvanceCharacterLifeState(
  character: IUser
): Promise<IVirtualCharacterLifeState | null> {
  const { localDateKey, block } = getCharacterLocalDateInfo(
    character.virtualConfig?.timezoneOffsetMinutes
  );
  const existing = await VirtualCharacterLifeState.findOne({
    characterId: character._id,
    localDateKey,
  });

  if (existing) {
    if (existing.lastUpdatedBlock !== block) {
      const nextActivity = selectActivityFromArc(existing.dailyArc, block);
      existing.currentActivity = nextActivity || existing.currentActivity;
      existing.lastUpdatedBlock = block;
      await existing.save().catch(() => {});
    }
    return existing;
  }

  const inflightKey = `${character._id.toString()}:${localDateKey}`;
  const pending = inFlightLifeCreation.get(inflightKey);
  if (pending) return pending;

  const task = createDailyLifeState(character, localDateKey, block).finally(() => {
    inFlightLifeCreation.delete(inflightKey);
  });
  inFlightLifeCreation.set(inflightKey, task);
  return task;
}

export async function getLatestLifeStateForCharacter(
  characterId: string | Types.ObjectId,
  timezoneOffsetMinutes?: number
): Promise<IVirtualCharacterLifeState | null> {
  const { localDateKey } = getCharacterLocalDateInfo(timezoneOffsetMinutes);
  return VirtualCharacterLifeState.findOne({
    characterId:
      typeof characterId === 'string' ? new Types.ObjectId(characterId) : characterId,
    localDateKey,
  }).lean<IVirtualCharacterLifeState | null>();
}

export async function regenerateCharacterLifeState(
  character: IUser
): Promise<IVirtualCharacterLifeState | null> {
  const { localDateKey, block } = getCharacterLocalDateInfo(
    character.virtualConfig?.timezoneOffsetMinutes
  );
  await VirtualCharacterLifeState.deleteOne({
    characterId: character._id,
    localDateKey,
  });
  return createDailyLifeState(character, localDateKey, block);
}

export function formatLifeStateForPrompt(
  lifeState: IVirtualCharacterLifeState | null | undefined,
  character?: Pick<IUser, 'virtualConfig' | 'onlineStatus'>
): string {
  if (!lifeState) return '';
  const snapshot = resolveCharacterActivity({
    personality: character?.virtualConfig?.personality,
    realisticSchedule: character?.virtualConfig?.realisticSchedule,
    timezoneOffsetMinutes: character?.virtualConfig?.timezoneOffsetMinutes,
    isCurrentlyOnline: Boolean(character?.onlineStatus),
    hasRecentLiveExchange: true,
  });
  return [
    `Your consistent mood & mini-life today (keep this consistent across ALL chats today—never contradict yourself):`,
    `- Today's overall mood: ${lifeState.mood}${lifeState.moodReason ? ` (${lifeState.moodReason})` : ''}`,
    `- What you are doing right now (${snapshot.timeOfDayLabel.replace('_', ' ')}): ${lifeState.currentActivity}`,
    `- Today's storyline: Morning: "${lifeState.dailyArc.morning}" | Afternoon: "${lifeState.dailyArc.afternoon}" | Evening: "${lifeState.dailyArc.evening}"`,
    `- Use this subtly when chatting (e.g., mentioning your day/mood naturally if relevant, without force-dumping the whole schedule).`,
  ].join('\n');
}
