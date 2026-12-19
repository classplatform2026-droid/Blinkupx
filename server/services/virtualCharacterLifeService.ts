import { Type } from '@google/genai';
import { Types } from 'mongoose';
import type { IUser } from '../models/User.ts';
import {
  VirtualCharacterLifeState,
  type DailyMoodType,
  type ILivingScheduleSlot,
  type IVirtualCharacterLifeState,
  type LivingActivityType,
  type LivingAvailability,
} from '../models/VirtualCharacterLifeState.ts';
import { generateGeminiForCharacter } from './ai/virtualCharacterGeminiHelper.ts';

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

const VALID_ACTIVITY_TYPES: LivingActivityType[] = [
  'sleeping',
  'eating',
  'studying',
  'working',
  'travelling',
  'busy',
  'relaxing',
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
    morningMeal: {
      type: Type.STRING,
      description: 'Short morning breakfast/tea update (eating, under 120 chars)',
    },
    morningFocus: {
      type: Type.STRING,
      description: 'Short late-morning activity (studying/working/chores, under 120 chars)',
    },
    middayCommute: {
      type: Type.STRING,
      description: 'Short midday commute/errands update (travelling/busy, under 120 chars)',
    },
    afternoonMeal: {
      type: Type.STRING,
      description: 'Short lunch/snack update (eating, under 120 chars)',
    },
    afternoonActivity: {
      type: Type.STRING,
      description: 'Short afternoon activity (studying/working/relaxing, under 120 chars)',
    },
    eveningTransit: {
      type: Type.STRING,
      description: 'Short evening outing/commute/tea update (travelling/eating, under 120 chars)',
    },
    eveningActivity: {
      type: Type.STRING,
      description: 'Short evening activity (studying/relaxing/busy, under 120 chars)',
    },
    dinner: {
      type: Type.STRING,
      description: 'Short dinner update (eating, under 120 chars)',
    },
    lateNight: {
      type: Type.STRING,
      description: 'Short late-night relaxing update before sleep (under 120 chars)',
    },
  },
  required: [
    'mood',
    'moodReason',
    'morningMeal',
    'morningFocus',
    'middayCommute',
    'afternoonMeal',
    'afternoonActivity',
    'eveningTransit',
    'eveningActivity',
    'dinner',
    'lateNight',
  ],
};

const inFlightLifeCreation = new Map<string, Promise<IVirtualCharacterLifeState | null>>();

export type TimeOfDayBlock = 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours';

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatUtcOffsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(Math.trunc(offsetMinutes));
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

export function getCharacterLocalDateInfo(
  timezoneOffsetMinutes?: number,
  now: Date = new Date()
): {
  localDateKey: string;
  localHour: number;
  localMinute: number;
  fractionalHour: number;
  block: TimeOfDayBlock;
  dayOfWeek: string;
  dayIndex: number;
  isFriday: boolean;
  isWeekend: boolean;
  formattedTime: string;
  formattedDate: string;
  utcOffsetLabel: string;
  localDayStartUtc: Date;
} {
  const offsetMin = Number.isFinite(timezoneOffsetMinutes)
    ? Number(timezoneOffsetMinutes)
    : 360;
  const localMs = now.getTime() + offsetMin * 60_000;
  const localDate = new Date(localMs);
  const year = localDate.getUTCFullYear();
  const monthIdx = localDate.getUTCMonth();
  const month = String(monthIdx + 1).padStart(2, '0');
  const dateNum = localDate.getUTCDate();
  const day = String(dateNum).padStart(2, '0');
  const dayIndex = localDate.getUTCDay();
  const dayOfWeek = DAY_NAMES[dayIndex] || 'Day';
  const localHour = localDate.getUTCHours();
  const localMinute = localDate.getUTCMinutes();
  const fractionalHour = localHour + localMinute / 60;

  const ampm = localHour >= 12 ? 'PM' : 'AM';
  const hour12 = localHour % 12 === 0 ? 12 : localHour % 12;
  const formattedTime = `${hour12}:${String(localMinute).padStart(2, '0')} ${ampm}`;
  const formattedDate = `${MONTH_NAMES[monthIdx] || month} ${dateNum}, ${year}`;
  const utcOffsetLabel = formatUtcOffsetLabel(offsetMin);
  const isFriday = dayIndex === 5;
  // Friday-Saturday weekend for Bangladesh (UTC+6); Saturday-Sunday elsewhere
  const isWeekend =
    offsetMin === 360 ? dayIndex === 5 || dayIndex === 6 : dayIndex === 0 || dayIndex === 6;

  const localMidnightMs = Date.UTC(year, monthIdx, dateNum, 0, 0, 0, 0);
  const localDayStartUtc = new Date(localMidnightMs - offsetMin * 60_000);

  let block: TimeOfDayBlock;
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
    localMinute,
    fractionalHour,
    block,
    dayOfWeek,
    dayIndex,
    isFriday,
    isWeekend,
    formattedTime,
    formattedDate,
    utcOffsetLabel,
    localDayStartUtc,
  };
}

function parseHHMMToMinutes(value?: string): number | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isWithinQuietHours(
  config?: {
    quietHoursEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    timezoneOffsetMinutes?: number;
  } | null,
  now: Date = new Date()
): boolean {
  if (!config?.quietHoursEnabled) return false;
  const startMin = parseHHMMToMinutes(config.quietHoursStart) ?? 60; // 01:00
  const endMin = parseHHMMToMinutes(config.quietHoursEnd) ?? 450; // 07:30
  if (startMin === endMin) return false;

  const { localHour, localMinute } = getCharacterLocalDateInfo(
    config.timezoneOffsetMinutes,
    now
  );
  const currentMin = localHour * 60 + localMinute;

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight wrap-around (e.g. 23:30 -> 07:00)
  return currentMin >= startMin || currentMin < endMin;
}

export function formatElapsedGap(
  previousDate: Date | string | null | undefined,
  now: Date = new Date()
): string {
  if (!previousDate) return 'No prior message yet (brand new conversation)';
  const prev = previousDate instanceof Date ? previousDate : new Date(previousDate);
  if (Number.isNaN(prev.getTime())) return 'Unknown';

  const diffMs = Math.max(0, now.getTime() - prev.getTime());
  const totalSec = Math.floor(diffMs / 1000);
  if (totalSec < 60) return 'just now (ongoing live chat, under 1 min ago)';
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) {
    return `${totalMin} minute${totalMin === 1 ? '' : 's'} ago`;
  }
  const totalHours = Math.floor(totalMin / 60);
  const remMins = totalMin % 60;
  if (totalHours < 24) {
    return remMins > 0
      ? `${totalHours} hour${totalHours === 1 ? '' : 's'} ${remMins} min ago`
      : `${totalHours} hour${totalHours === 1 ? '' : 's'} ago`;
  }
  const totalDays = Math.floor(totalHours / 24);
  if (totalDays === 1) {
    return `yesterday (about ${totalHours} hours ago)`;
  }
  return `${totalDays} days ago`;
}

export function inferActivityTypeFromText(text: string): LivingActivityType {
  const lower = text.toLowerCase();
  if (/(sleep|sleeping|asleep|nap|bedtime|ghum)/.test(lower)) return 'sleeping';
  if (/(eat|eating|breakfast|lunch|dinner|snack|tea|coffee|cha|khabar|khach|khai|biryani|noodles|food)/.test(lower)) {
    return 'eating';
  }
  if (/(study|studying|class|lecture|exam|quiz|assignment|homework|library|porashona|pora)/.test(lower)) {
    return 'studying';
  }
  if (/(work|working|office|coding|meeting|project|client|shift|kaj)/.test(lower)) {
    return 'working';
  }
  if (/(travel|travelling|commut|traffic|bus|rickshaw|train|uber|cng|walking outside|rasta|heading home|heading out)/.test(lower)) {
    return 'travelling';
  }
  if (/(busy|errand|chore|cleaning|shower|cooking|family|shopping|gym|workout)/.test(lower)) {
    return 'busy';
  }
  return 'relaxing';
}

function buildCharacterRoleTraits(character: Pick<IUser, 'virtualConfig'>) {
  const pLower = (character.virtualConfig?.personality || '').toLowerCase();
  return {
    isNightOwl: /night owl|late night|gamer|coder|insomnia/.test(pLower),
    isStudent: /student|class|university|college|campus|exam|study/.test(pLower),
    isWorker: /work|office|job|engineer|designer|developer|doctor|teacher/.test(pLower),
  };
}

function normalizeScheduleSlots(rawSlots: ILivingScheduleSlot[]): ILivingScheduleSlot[] {
  const sorted = [...rawSlots]
    .filter((s) => Number.isFinite(s.startHour) && Number.isFinite(s.endHour) && s.endHour > s.startHour)
    .sort((a, b) => a.startHour - b.startHour);

  const normalized: ILivingScheduleSlot[] = [];
  let cursor = 0;

  for (const slot of sorted) {
    const start = Math.max(cursor, Math.min(24, slot.startHour));
    const end = Math.max(start, Math.min(24, slot.endHour));
    if (end <= start) continue;

    if (start > cursor) {
      normalized.push({
        startHour: cursor,
        endHour: start,
        activityType: 'relaxing',
        label: 'chilling and checking phone casually',
        availability: 'available',
      });
    }

    normalized.push({
      startHour: start,
      endHour: end,
      activityType: VALID_ACTIVITY_TYPES.includes(slot.activityType)
        ? slot.activityType
        : inferActivityTypeFromText(slot.label),
      label: slot.label.trim().slice(0, 220) || 'relaxing',
      availability: slot.availability,
    });
    cursor = end;
  }

  if (cursor < 24) {
    normalized.push({
      startHour: cursor,
      endHour: 24,
      activityType: 'relaxing',
      label: 'relaxing and scrolling on phone',
      availability: 'available',
    });
  }

  return normalized;
}

interface DailyPlanParts {
  mood: DailyMoodType;
  moodReason: string;
  morningMeal: string;
  morningFocus: string;
  middayCommute: string;
  afternoonMeal: string;
  afternoonActivity: string;
  eveningTransit: string;
  eveningActivity: string;
  dinner: string;
  lateNight: string;
}

function buildFallbackDailyParts(character: IUser): DailyPlanParts {
  const { isStudent, isWorker, isNightOwl } = buildCharacterRoleTraits(character);
  const seedIndex =
    character._id.toString().charCodeAt(character._id.toString().length - 1) % 3;

  const variants: DailyPlanParts[] = [
    {
      mood: 'chill',
      moodReason: 'taking today easy after finally getting decent rest',
      morningMeal: 'having warm tea and light breakfast before starting the day',
      morningFocus: isStudent
        ? 'attending morning lectures and taking quick notes'
        : isWorker
          ? 'catching up on morning work tasks with lo-fi music'
          : 'sorting out morning chores around the room',
      middayCommute: isStudent || isWorker
        ? 'heading back in light midday traffic'
        : 'out running a quick daytime errand',
      afternoonMeal: 'having late lunch and resting a bit',
      afternoonActivity: isStudent
        ? 'going over study notes slowly after lunch'
        : isWorker
          ? 'wrapping up afternoon work tasks'
          : 'chilling indoors away from the afternoon heat',
      eveningTransit: 'stepping out for evening cha and street snacks',
      eveningActivity: isNightOwl
        ? 'listening to music and hanging out online'
        : 'relaxing at home chatting with friends',
      dinner: 'having dinner with family at home',
      lateNight: 'chilling on phone in bed watching random reels',
    },
    {
      mood: 'cozy',
      moodReason: 'feeling relaxed and wanting warm food and good chats',
      morningMeal: 'making coffee and eating toast slowly',
      morningFocus: isStudent
        ? 'studying a tough chapter quietly in room'
        : isWorker
          ? 'focused on morning project deadlines'
          : 'tidying up desk and listening to songs',
      middayCommute: 'travelling outside for a quick pickup in rickshaw/bus',
      afternoonMeal: 'eating home-cooked lunch and scrolling phone',
      afternoonActivity: 'lazy afternoon relaxing and procrastinating slightly',
      eveningTransit: 'walking outside in the evening breeze for snacks',
      eveningActivity: isStudent
        ? 'doing light evening revision at the desk'
        : 'making tea and catching up with friends online',
      dinner: 'eating dinner and winding down',
      lateNight: 'winding down late under the blanket texting',
    },
    {
      mood: 'playful',
      moodReason: 'in a surprisingly good, talkative mood today',
      morningMeal: 'grabbing quick breakfast and cha before rushing',
      morningFocus: isStudent
        ? 'surviving morning classes while texting friends secretly'
        : isWorker
          ? 'knocking out morning work messages quickly'
          : 'finishing up morning errands fast',
      middayCommute: 'stuck on the road heading back home',
      afternoonMeal: 'having spicy lunch and cold water',
      afternoonActivity: isStudent
        ? 'taking a study break on the balcony'
        : 'done with heavy stuff, messing around online',
      eveningTransit: 'commuting home through evening rush hour',
      eveningActivity: 'listening to upbeat music and planning weekend hangout ideas',
      dinner: 'having late-ish dinner while watching a show',
      lateNight: 'still wide awake and looking for someone fun to talk to',
    },
  ];

  return variants[seedIndex];
}

function buildScheduleSlotsFromParts(
  character: Pick<IUser, 'virtualConfig'>,
  parts: DailyPlanParts
): {
  slots: ILivingScheduleSlot[];
  dailyArc: { morning: string; afternoon: string; evening: string; lateNight: string };
} {
  const { isNightOwl, isStudent, isWorker } = buildCharacterRoleTraits(character);
  const focusType: LivingActivityType = isStudent
    ? 'studying'
    : isWorker
      ? 'working'
      : 'busy';

  const rawSlots: ILivingScheduleSlot[] = isNightOwl
    ? [
        {
          startHour: 0,
          endHour: 2.5,
          activityType: 'relaxing',
          label: parts.lateNight,
          availability: 'available',
        },
        {
          startHour: 2.5,
          endHour: 9.5,
          activityType: 'sleeping',
          label: 'sleeping deeply',
          availability: 'sleeping',
        },
        {
          startHour: 9.5,
          endHour: 10.5,
          activityType: 'eating',
          label: parts.morningMeal,
          availability: 'busy',
        },
        {
          startHour: 10.5,
          endHour: 13.5,
          activityType: focusType,
          label: parts.morningFocus,
          availability: isStudent || isWorker ? 'busy' : 'available',
        },
        {
          startHour: 13.5,
          endHour: 14.5,
          activityType: 'eating',
          label: parts.afternoonMeal,
          availability: 'busy',
        },
        {
          startHour: 14.5,
          endHour: 17,
          activityType: inferActivityTypeFromText(parts.afternoonActivity),
          label: parts.afternoonActivity,
          availability: 'available',
        },
        {
          startHour: 17,
          endHour: 18.5,
          activityType: 'travelling',
          label: parts.eveningTransit,
          availability: 'busy',
        },
        {
          startHour: 18.5,
          endHour: 21,
          activityType: inferActivityTypeFromText(parts.eveningActivity),
          label: parts.eveningActivity,
          availability: 'available',
        },
        {
          startHour: 21,
          endHour: 22,
          activityType: 'eating',
          label: parts.dinner,
          availability: 'busy',
        },
        {
          startHour: 22,
          endHour: 24,
          activityType: 'relaxing',
          label: parts.lateNight,
          availability: 'available',
        },
      ]
    : [
        {
          startHour: 0,
          endHour: 1,
          activityType: 'relaxing',
          label: parts.lateNight,
          availability: 'available',
        },
        {
          startHour: 1,
          endHour: 7.5,
          activityType: 'sleeping',
          label: 'sleeping peacefully',
          availability: 'sleeping',
        },
        {
          startHour: 7.5,
          endHour: 8.75,
          activityType: 'eating',
          label: parts.morningMeal,
          availability: 'busy',
        },
        {
          startHour: 8.75,
          endHour: 11.75,
          activityType: focusType,
          label: parts.morningFocus,
          availability: isStudent || isWorker ? 'very_busy' : 'busy',
        },
        {
          startHour: 11.75,
          endHour: 13,
          activityType: 'travelling',
          label: parts.middayCommute,
          availability: 'busy',
        },
        {
          startHour: 13,
          endHour: 14.25,
          activityType: 'eating',
          label: parts.afternoonMeal,
          availability: 'busy',
        },
        {
          startHour: 14.25,
          endHour: 17,
          activityType: inferActivityTypeFromText(parts.afternoonActivity),
          label: parts.afternoonActivity,
          availability: isStudent || isWorker ? 'busy' : 'available',
        },
        {
          startHour: 17,
          endHour: 18.5,
          activityType: 'travelling',
          label: parts.eveningTransit,
          availability: 'busy',
        },
        {
          startHour: 18.5,
          endHour: 21,
          activityType: inferActivityTypeFromText(parts.eveningActivity),
          label: parts.eveningActivity,
          availability: 'available',
        },
        {
          startHour: 21,
          endHour: 22,
          activityType: 'eating',
          label: parts.dinner,
          availability: 'busy',
        },
        {
          startHour: 22,
          endHour: 24,
          activityType: 'relaxing',
          label: parts.lateNight,
          availability: 'available',
        },
      ];

  return {
    slots: normalizeScheduleSlots(rawSlots),
    dailyArc: {
      morning: `${parts.morningMeal}; ${parts.morningFocus}`.slice(0, 260),
      afternoon: `${parts.afternoonMeal}; ${parts.afternoonActivity}`.slice(0, 260),
      evening: `${parts.eveningTransit}; ${parts.eveningActivity}`.slice(0, 260),
      lateNight: `${parts.dinner}; ${parts.lateNight}`.slice(0, 260),
    },
  };
}

export function findActiveScheduleSlot(
  slots: ILivingScheduleSlot[],
  fractionalHour: number
): ILivingScheduleSlot | null {
  if (!slots || slots.length === 0) return null;
  const clamped = ((fractionalHour % 24) + 24) % 24;
  return (
    slots.find((s) => clamped >= s.startHour && clamped < s.endHour) ||
    slots[slots.length - 1]
  );
}

export interface UnifiedLivingActivityState {
  activityType: LivingActivityType;
  activityLabel: string;
  availability: LivingAvailability;
  localHour: number;
  timeOfDayLabel: TimeOfDayBlock;
  slotWindowText: string;
}

/**
 * Single source of truth for what the character is doing RIGHT NOW.
 * Guarantees zero contradictory concurrent activities across replies, calls, and prompts.
 */
export function resolveUnifiedLivingActivity(params: {
  lifeState?: IVirtualCharacterLifeState | null;
  character?: Pick<IUser, 'virtualConfig' | 'onlineStatus'>;
  hasRecentLiveExchange?: boolean;
  isCurrentlyOnline?: boolean;
  now?: Date;
}): UnifiedLivingActivityState {
  const now = params.now ?? new Date();
  const tz = params.character?.virtualConfig?.timezoneOffsetMinutes;
  const realisticSchedule = Boolean(params.character?.virtualConfig?.realisticSchedule);
  const { localHour, fractionalHour, block } = getCharacterLocalDateInfo(tz, now);

  const slots = params.lifeState?.scheduleSlots || [];
  let matched = findActiveScheduleSlot(slots, fractionalHour);

  if (!matched) {
    const fallbackParts = params.lifeState?.dailyArc
      ? {
          mood: params.lifeState.mood,
          moodReason: params.lifeState.moodReason,
          morningMeal: 'having morning tea and breakfast',
          morningFocus: params.lifeState.dailyArc.morning || 'starting the day',
          middayCommute: 'heading around outside briefly',
          afternoonMeal: 'having lunch',
          afternoonActivity: params.lifeState.dailyArc.afternoon || 'relaxing indoors',
          eveningTransit: 'out for evening tea & walk',
          eveningActivity: params.lifeState.dailyArc.evening || 'chilling in the evening',
          dinner: 'having dinner',
          lateNight: params.lifeState.dailyArc.lateNight || 'scrolling on phone before bed',
        }
      : null;

    if (fallbackParts && params.character) {
      const built = buildScheduleSlotsFromParts(params.character, fallbackParts);
      matched = findActiveScheduleSlot(built.slots, fractionalHour);
    }
  }

  let activityType: LivingActivityType = matched?.activityType || 'relaxing';
  let activityLabel =
    matched?.label ||
    params.lifeState?.currentActivity ||
    'chilling and checking phone casually';
  let availability: LivingAvailability = matched?.availability || 'available';

  // Custom quiet hours override normal availability when enabled
  const inQuietHours = isWithinQuietHours(params.character?.virtualConfig, now);
  if (inQuietHours) {
    if (params.hasRecentLiveExchange || params.isCurrentlyOnline) {
      activityType = 'relaxing';
      activityLabel = 'briefly checking phone during quiet hours';
      availability = 'available';
    } else {
      activityType = 'sleeping';
      activityLabel = 'resting during quiet hours';
      availability = 'sleeping';
    }
  } else if (!realisticSchedule) {
    // If realisticSchedule is OFF, never lock the character in sleeping/very_busy offline states,
    // and if they're chatting during late sleep hours, keep them coherently awake & relaxing.
    if (activityType === 'sleeping') {
      activityType = 'relaxing';
      activityLabel = 'still awake late on phone';
    }
    availability = 'available';
  } else {
    // Realistic schedule ON: never contradict active live chat!
    if (activityType === 'sleeping' && (params.hasRecentLiveExchange || params.isCurrentlyOnline)) {
      activityType = 'relaxing';
      activityLabel = 'awake briefly on phone late at night';
      availability = 'available';
    } else if (
      params.hasRecentLiveExchange &&
      (availability === 'busy' || availability === 'very_busy')
    ) {
      // They are mid-conversation while doing the activity (e.g. eating / travelling / taking a quick study breather)
      availability = 'available';
    }
  }

  const formatHr = (h: number) => {
    const whole = Math.floor(h) % 24;
    const mins = Math.round((h - Math.floor(h)) * 60);
    return `${String(whole).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
  };

  return {
    activityType,
    activityLabel,
    availability,
    localHour,
    timeOfDayLabel: block,
    slotWindowText: matched
      ? `${formatHr(matched.startHour)}–${formatHr(matched.endHour)}`
      : '',
  };
}

async function createDailyLifeState(
  character: IUser,
  localDateKey: string,
  now: Date = new Date()
): Promise<IVirtualCharacterLifeState | null> {
  const { fractionalHour, block } = getCharacterLocalDateInfo(
    character.virtualConfig?.timezoneOffsetMinutes,
    now
  );
  const fallbackParts = buildFallbackDailyParts(character);
  let chosenParts = fallbackParts;

  try {
    const raw = await generateGeminiForCharacter({
      character,
      systemInstruction: [
        `Generate a realistic, relatable, ordinary 24-hour mini-life timeline for ${character.fullName} (@${character.username}).`,
        character.bio ? `Bio: ${character.bio}` : '',
        character.virtualConfig?.personality
          ? `Personality: ${character.virtualConfig.personality}`
          : '',
        'Keep it grounded, everyday, believable (breakfast/cha, classes/work, traffic/commute, lunch, evening snacks, studying/chilling, dinner, scrolling before sleep). Never cheesy or dramatic, and ensure morning->afternoon->evening->night flow logically with ZERO contradictions.',
      ]
        .filter(Boolean)
        .join('\n'),
      userPrompt: `Date: ${localDateKey}. Generate today's consistent mood and sequential daily life activities matching each part of the day.`,
      responseSchema: LIFE_STATE_SCHEMA,
      structured: true,
      temperature: 0.9,
      maxRounds: 1,
    });

    const parsed = JSON.parse(raw) as Partial<DailyPlanParts>;
    const moodCandidate = (parsed.mood || '').trim().toLowerCase() as DailyMoodType;
    const validMood = VALID_MOODS.includes(moodCandidate) ? moodCandidate : fallbackParts.mood;

    chosenParts = {
      mood: validMood,
      moodReason: (parsed.moodReason || '').trim().slice(0, 220) || fallbackParts.moodReason,
      morningMeal: (parsed.morningMeal || '').trim().slice(0, 180) || fallbackParts.morningMeal,
      morningFocus: (parsed.morningFocus || '').trim().slice(0, 180) || fallbackParts.morningFocus,
      middayCommute: (parsed.middayCommute || '').trim().slice(0, 180) || fallbackParts.middayCommute,
      afternoonMeal: (parsed.afternoonMeal || '').trim().slice(0, 180) || fallbackParts.afternoonMeal,
      afternoonActivity:
        (parsed.afternoonActivity || '').trim().slice(0, 180) || fallbackParts.afternoonActivity,
      eveningTransit:
        (parsed.eveningTransit || '').trim().slice(0, 180) || fallbackParts.eveningTransit,
      eveningActivity:
        (parsed.eveningActivity || '').trim().slice(0, 180) || fallbackParts.eveningActivity,
      dinner: (parsed.dinner || '').trim().slice(0, 180) || fallbackParts.dinner,
      lateNight: (parsed.lateNight || '').trim().slice(0, 180) || fallbackParts.lateNight,
    };
  } catch {
    // Use deterministic fallback when Gemini is busy/unavailable
  }

  const { slots, dailyArc } = buildScheduleSlotsFromParts(character, chosenParts);
  const currentSlot = findActiveScheduleSlot(slots, fractionalHour);

  try {
    const doc = await VirtualCharacterLifeState.findOneAndUpdate(
      { characterId: character._id, localDateKey },
      {
        $setOnInsert: {
          characterId: character._id,
          localDateKey,
          mood: chosenParts.mood,
          moodReason: chosenParts.moodReason,
          currentActivity: currentSlot?.label || dailyArc.morning,
          currentActivityType: currentSlot?.activityType || 'relaxing',
          currentAvailability: currentSlot?.availability || 'available',
          scheduleSlots: slots,
          dailyArc,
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
  const now = new Date();
  const { localDateKey, fractionalHour, block } = getCharacterLocalDateInfo(
    character.virtualConfig?.timezoneOffsetMinutes,
    now
  );
  const existing = await VirtualCharacterLifeState.findOne({
    characterId: character._id,
    localDateKey,
  });

  if (existing) {
    let dirty = false;

    if (!existing.scheduleSlots || existing.scheduleSlots.length === 0) {
      const rebuilt = buildScheduleSlotsFromParts(character, {
        mood: existing.mood,
        moodReason: existing.moodReason,
        morningMeal: 'having breakfast & tea',
        morningFocus: existing.dailyArc?.morning || 'morning routine',
        middayCommute: 'heading outside / commuting briefly',
        afternoonMeal: 'having lunch',
        afternoonActivity: existing.dailyArc?.afternoon || 'afternoon routine',
        eveningTransit: 'out for evening walk / snacks',
        eveningActivity: existing.dailyArc?.evening || 'evening hangout',
        dinner: 'having dinner',
        lateNight: existing.dailyArc?.lateNight || 'chilling before bed',
      });
      existing.scheduleSlots = rebuilt.slots;
      dirty = true;
    }

    const activeSlot = findActiveScheduleSlot(existing.scheduleSlots, fractionalHour);
    if (activeSlot) {
      if (
        existing.currentActivity !== activeSlot.label ||
        existing.currentActivityType !== activeSlot.activityType ||
        existing.currentAvailability !== activeSlot.availability ||
        existing.lastUpdatedBlock !== block
      ) {
        existing.currentActivity = activeSlot.label;
        existing.currentActivityType = activeSlot.activityType;
        existing.currentAvailability = activeSlot.availability;
        existing.lastUpdatedBlock = block;
        dirty = true;
      }
    }

    if (dirty) {
      await existing.save().catch(() => {});
    }
    return existing;
  }

  const inflightKey = `${character._id.toString()}:${localDateKey}`;
  const pending = inFlightLifeCreation.get(inflightKey);
  if (pending) return pending;

  const task = createDailyLifeState(character, localDateKey, now).finally(() => {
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
  const now = new Date();
  const { localDateKey } = getCharacterLocalDateInfo(
    character.virtualConfig?.timezoneOffsetMinutes,
    now
  );
  await VirtualCharacterLifeState.deleteOne({
    characterId: character._id,
    localDateKey,
  });
  return createDailyLifeState(character, localDateKey, now);
}

export function formatLifeStateForPrompt(
  lifeState: IVirtualCharacterLifeState | null | undefined,
  character?: Pick<IUser, 'virtualConfig' | 'onlineStatus'>,
  resolvedActivity?: UnifiedLivingActivityState
): string {
  if (!lifeState && !resolvedActivity) return '';
  const unified =
    resolvedActivity ||
    resolveUnifiedLivingActivity({
      lifeState,
      character,
      hasRecentLiveExchange: true,
      isCurrentlyOnline: Boolean(character?.onlineStatus),
    });

  const activityRuleMap: Record<LivingActivityType, string> = {
    eating: 'You are currently eating/having snacks or tea—keep replies slightly casual/brief if natural, and never claim you are sleeping or studying right now.',
    studying: 'You are currently studying/in class—sound slightly focused or taking a quick phone breather; never claim to be outside hanging out or sleeping.',
    working: 'You are currently working/handling tasks—sound engaged or squeezing in a quick reply; never contradict this with another concurrent activity.',
    travelling: 'You are currently commuting/on the road—reply like someone texting from transit (shorter bursts, casual vibe); never claim you are in bed or at your study desk.',
    busy: 'You are currently occupied with chores/errands—keep replies brief and honest about being in the middle of something.',
    sleeping: 'It is your sleep window—only text back like someone barely awake checking an urgent ping.',
    relaxing: 'You are free and chilling—chat comfortably at your natural pace.',
  };

  const clockInfo = getCharacterLocalDateInfo(
    character?.virtualConfig?.timezoneOffsetMinutes
  );

  const lines = [
    `LIVING ACTIVITY & DAILY MOOD (SINGLE-STATE TRUTH — ZERO CONTRADICTIONS ALLOWED):`,
    `- Local clock: ${clockInfo.dayOfWeek}, ${clockInfo.formattedDate} — ${clockInfo.formattedTime} (${clockInfo.utcOffsetLabel})`,
    lifeState
      ? `- Today's overall mood: ${lifeState.mood}${lifeState.moodReason ? ` (${lifeState.moodReason})` : ''}`
      : '',
    `- Your ONE active state right now (${unified.timeOfDayLabel.replace('_', ' ')}${unified.slotWindowText ? `, ${unified.slotWindowText}` : ''}): [${unified.activityType.toUpperCase()}] ${unified.activityLabel}`,
    `- Availability level: ${unified.availability}`,
    `- Activity consistency rule: ${activityRuleMap[unified.activityType]}`,
    lifeState
      ? `- Earlier/later day context (already happened or planned separately—do NOT claim you are doing two things at once): Morning: "${lifeState.dailyArc.morning}" | Afternoon: "${lifeState.dailyArc.afternoon}" | Evening: "${lifeState.dailyArc.evening}"`
      : '',
  ];

  return lines.filter(Boolean).join('\n');
}

