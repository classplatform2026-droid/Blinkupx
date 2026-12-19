import type {
  IVirtualCharacterLifeState,
  LivingActivityType,
  LivingAvailability,
} from '../models/VirtualCharacterLifeState.ts';
import { resolveUnifiedLivingActivity } from './virtualCharacterLifeService.ts';

export type ReceivingBehaviorMode =
  | 'immediately_available'
  | 'normal_conversation'
  | 'thinking'
  | 'writing_long'
  | 'busy'
  | 'very_busy'
  | 'sleeping';

export type TypingBehaviorStyle =
  | 'short'
  | 'simple_sentence'
  | 'normal_paragraph'
  | 'long'
  | 'emotional_thoughtful';

export type EmotionalState =
  | 'casual'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'sulky'
  | 'shy'
  | 'amused'
  | 'excited'
  | 'caring'
  | 'playful'
  | 'thoughtful';

export type UserDetectedEmotion =
  | 'upset'
  | 'angry'
  | 'sulky'
  | 'flirty_teasing'
  | 'joking_laughing'
  | 'excited'
  | 'caring'
  | 'opinionated'
  | 'dry_cold'
  | 'neutral';

export type MessageImportance = 'low' | 'normal' | 'high' | 'urgent';

export interface CharacterActivitySnapshot {
  activityType: LivingActivityType;
  activity: string;
  availability: LivingAvailability;
  localHour: number;
  timeOfDayLabel: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours';
  slotWindowText?: string;
}

export interface ReceivingBehaviorPlan {
  mode: ReceivingBehaviorMode;
  importance: MessageImportance;
  emotionalState: EmotionalState;
  userEmotion: UserDetectedEmotion;
  shouldPushBackOrHaveOwnTake: boolean;
  needsThinking: boolean;
  activity: CharacterActivitySnapshot;
  preReadDelayMs: number;
  postReadThinkDelayMs: number;
  totalPreTypingMs: number;
  shouldAppearOfflineUntilRead: boolean;
  preferredLengthHint: 'short' | 'medium' | 'long';
  allowBurstSplit: boolean;
  allowTypoImperfection: boolean;
}

const recentTimingHistory = new Map<string, number[]>();

/**
 * Triangular distribution sample biased naturally toward the center rather than flat uniform randomness.
 */
export function sampleNaturalMs(minMs: number, maxMs: number, skewBias = 0.5): number {
  const safeMin = Math.max(0, Math.round(minMs));
  const safeMax = Math.max(safeMin + 1, Math.round(maxMs));
  const u1 = Math.random();
  const u2 = Math.random();
  const tri = (u1 + u2) / 2;
  // Blend toward skewBias (0 = low end, 0.5 = center, 1 = high end)
  const blended = tri * 0.72 + skewBias * 0.28 + (Math.random() - 0.5) * 0.1;
  const clamped = Math.min(1, Math.max(0, blended));
  return Math.round(safeMin + clamped * (safeMax - safeMin));
}

/**
 * Avoid repeating nearly identical response timings consecutively in the same conversation.
 */
function sampleNonRepeatingMs(
  convKey: string,
  minMs: number,
  maxMs: number,
  skewBias = 0.5
): number {
  const prevList = recentTimingHistory.get(convKey) || [];
  const lastMs = prevList[prevList.length - 1];
  let chosen = sampleNaturalMs(minMs, maxMs, skewBias);

  if (lastMs && maxMs - minMs > 1500) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const ratioDiff = Math.abs(chosen - lastMs) / Math.max(lastMs, 1000);
      if (ratioDiff >= 0.18) break;
      chosen = sampleNaturalMs(minMs, maxMs, attempt % 2 === 0 ? 0.25 : 0.75);
    }
  }

  const next = [...prevList.slice(-2), chosen];
  recentTimingHistory.set(convKey, next);
  if (recentTimingHistory.size > 500) {
    const first = recentTimingHistory.keys().next().value;
    if (first) recentTimingHistory.delete(first);
  }
  return chosen;
}

export function resolveCharacterActivity(params: {
  personality?: string;
  realisticSchedule?: boolean;
  timezoneOffsetMinutes?: number;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  isCurrentlyOnline: boolean;
  hasRecentLiveExchange: boolean;
  lifeState?: IVirtualCharacterLifeState | null;
  now?: Date;
}): CharacterActivitySnapshot {
  const unified = resolveUnifiedLivingActivity({
    lifeState: params.lifeState,
    character: {
      onlineStatus: params.isCurrentlyOnline,
      virtualConfig: {
        personality: params.personality || '',
        apiKey: '',
        isActive: true,
        autoEngage: true,
        realisticSchedule: params.realisticSchedule,
        timezoneOffsetMinutes: params.timezoneOffsetMinutes,
        quietHoursEnabled: params.quietHoursEnabled,
        quietHoursStart: params.quietHoursStart,
        quietHoursEnd: params.quietHoursEnd,
      },
    },
    hasRecentLiveExchange: params.hasRecentLiveExchange,
    isCurrentlyOnline: params.isCurrentlyOnline,
    now: params.now,
  });

  return {
    activityType: unified.activityType,
    activity: unified.activityLabel,
    availability: unified.availability,
    localHour: unified.localHour,
    timeOfDayLabel: unified.timeOfDayLabel,
    slotWindowText: unified.slotWindowText,
  };
}

export function assessIncomingMessage(params: {
  text: string;
  isDirectChat: boolean;
  isMentioned: boolean;
  isRepliedTo: boolean;
  isUserActivelyViewing: boolean;
}): {
  importance: MessageImportance;
  emotionalState: EmotionalState;
  userEmotion: UserDetectedEmotion;
  shouldPushBackOrHaveOwnTake: boolean;
  needsThinking: boolean;
  isShortGreeting: boolean;
} {
  const clean = params.text.trim();
  const lower = clean.toLowerCase();
  const wordCount = clean ? clean.split(/\s+/).length : 0;

  // Detect urgent / critical / distressed messages that require prompt attention
  const isUrgent =
    /\b(urgent|emergency|asap|right now|immediately|help me|please reply|pick up|call me|serious|bad news|hospital|accident|panic|scared)\b/i.test(
      lower
    ) || /জরুরি|তাড়াতাড়ি|প্লিজ রিপ্লাই|সাহায্য/.test(clean);

  const isEmotionalSad =
    /\b(sad|upset|lonely|hurt|cry|crying|tired|exhausted|depressed|broken|miss you|miss u|low today|bad day|stressed|overwhelmed)\b/i.test(
      lower
    ) || /মন খারাপ|কষ্ট|ভালো লাগছে না|কান্না|mon kharap|kosto|ekla|bhalo lagche na/.test(lower);

  const isUserSulky =
    /\b(forget it|whatever|fine ok|leave it|don'?t care|you always ignore|forgot me|talk later|no need|nevermind|nvm)\b/i.test(
      lower
    ) ||
    /^(ok|k|hmm+|hm+|thik ase|accha ok|jao|thak|dorkar nai|cholo)\.?$/i.test(lower) ||
    /থাক লাগবে না|কথা বলবো না|ভুলেই গেছো|ভুলে গেছো|ব্যস্ত থাকো|thak dorkar nai|kotha bolbo na|bhule geso|ignore korcho|rag korso/.test(
      lower
    );

  const isAngryOrProvoking =
    /\b(angry|mad|annoyed|irritated|hate|ugh|wtf|stupid|shut up|leave me|fed up|annoying|useless|boring|liar|fake|bot|ai)\b/i.test(
      lower
    ) || /রাগ|বিরক্ত|ফালতু|বাজে|dhur|birokto|fultu|baje|pagol|mittha/.test(lower);

  const isShyOrFlirty =
    /\b(cute|pretty|handsome|crush|blush|shy|love you|love u|like you|date|adorable|sweetheart|jaan|babu|baby|sundor|misti|gorgeous|handsome|miss u)\b/i.test(
      lower
    ) || /সুন্দর|কিউট|মিষ্টি|ভালোবাসি|লজ্জা|lojja|valobashi|bhalobashi|sundori/.test(lower);

  const isLaughingOrFunny =
    /\b(haha+|hehe+|hihi+|lol|lmao|rofl|lmfao|funny|comedy|hilarious|dead|mori|hashi)\b/i.test(
      lower
    ) || /[😂🤣💀😭🤭]/.test(clean);

  const isHappyOrExcited =
    /\b(happy|yay|awesome|amazing|congrats|party|finally|good news|yayy|best day|woohoo|sotti|fr|omg)\b/i.test(
      lower
    ) || /দারুণ|খুশি|মজা|khushi|moza|darun/.test(lower);

  const isCaringCheck =
    /\b(did you eat|khecho|khaiso|take care|get home|safe|feeling better|sick|fever|headache|sleep well|rest nao)\b/i.test(
      lower
    ) || /খেয়েছ|শরীর|জ্বর|সাবধানে|valo theko|rest nao|ghumao/.test(lower);

  const isOpinionOrDebate =
    /\b(i think|in my opinion|obviously|definitely|everyone knows|best|worst|overrated|underrated|better than|trash|always|never|right\?|agree|thik na|tai na|amar mone hoy)\b/i.test(
      lower
    ) || /আমার মনে হয়|ঠিক না\??|তাই না\??|সেরা|বাজে/.test(clean);

  const asksDeepQuestion =
    (clean.includes('?') &&
      (wordCount >= 10 ||
        /\b(why|how do you|what do you think|advice|opinion|explain|tell me about|should i|meaning|future|honestly|keno|ki mone hoy)\b/i.test(
          lower
        ))) ||
    wordCount >= 32;

  const isPlayfulOrExcited =
    /\b(no way|bro|sis|yaar|pagol|fultu|chalak)\b/i.test(lower) ||
    /[🔥❤️😍🥹✨😜🙃😏]/.test(clean);

  const isShortGreeting =
    wordCount <= 4 &&
    /^(hi|hey|hello|helo|hlw|yo|sup|ki obosta|ki khobor|kemon acho|kemon aso|assalamu|good morning|good night|gm|gn|oi|suncho|koi|hii+|heyy+)\b/i.test(
      lower
    );

  // Determine detected user emotion for prompt empathy/alignment
  let userEmotion: UserDetectedEmotion = 'neutral';
  if (isAngryOrProvoking) {
    userEmotion = 'angry';
  } else if (isUserSulky) {
    userEmotion = wordCount <= 2 ? 'dry_cold' : 'sulky';
  } else if (isEmotionalSad) {
    userEmotion = 'upset';
  } else if (isShyOrFlirty) {
    userEmotion = 'flirty_teasing';
  } else if (isLaughingOrFunny) {
    userEmotion = 'joking_laughing';
  } else if (isCaringCheck) {
    userEmotion = 'caring';
  } else if (isHappyOrExcited) {
    userEmotion = 'excited';
  } else if (isOpinionOrDebate) {
    userEmotion = 'opinionated';
  }

  let importance: MessageImportance = 'normal';
  if (isUrgent) {
    importance = 'urgent';
  } else if (
    isEmotionalSad ||
    isAngryOrProvoking ||
    isUserSulky ||
    isShyOrFlirty ||
    isCaringCheck ||
    params.isMentioned ||
    params.isRepliedTo ||
    (params.isDirectChat && clean.includes('?'))
  ) {
    importance = 'high';
  } else if (!params.isDirectChat && wordCount <= 3 && !clean.includes('?')) {
    importance = 'low';
  }

  // Situational emotional reaction (angry, sulky/অভিমান, shy/লজ্জা, amused/হাসি, sad, caring, etc.)
  let emotionalState: EmotionalState = 'casual';
  if (isUrgent || isCaringCheck) {
    emotionalState = 'caring';
  } else if (isAngryOrProvoking) {
    emotionalState = Math.random() < 0.65 ? 'angry' : 'sulky';
  } else if (isUserSulky) {
    // Can respond affectionately or mirror a playful pout/অভিমান
    emotionalState = wordCount <= 2 && Math.random() < 0.45 ? 'sulky' : 'caring';
  } else if (isEmotionalSad) {
    emotionalState = Math.random() < 0.5 ? 'sad' : 'caring';
  } else if (isShyOrFlirty) {
    emotionalState = Math.random() < 0.72 ? 'shy' : 'playful';
  } else if (isLaughingOrFunny) {
    emotionalState = Math.random() < 0.7 ? 'amused' : 'playful';
  } else if (isHappyOrExcited) {
    emotionalState = clean.includes('!') || clean.includes('🔥') ? 'excited' : 'happy';
  } else if (asksDeepQuestion || isOpinionOrDebate) {
    emotionalState = 'thoughtful';
  } else if (isPlayfulOrExcited) {
    emotionalState = 'playful';
  } else {
    // 60% Natural Casual + 25% Emotional + 15% Playful/Amused blend
    const moodRoll = Math.random();
    if (moodRoll < 0.58) {
      emotionalState = 'casual';
    } else if (moodRoll < 0.84) {
      const emRoll = Math.random();
      emotionalState = emRoll < 0.45 ? 'caring' : emRoll < 0.8 ? 'happy' : 'sulky';
    } else {
      emotionalState = Math.random() < 0.55 ? 'playful' : 'amused';
    }
  }

  // Independent opinion / healthy disagreement trigger (never a yes-person)
  const shouldPushBackOrHaveOwnTake =
    isOpinionOrDebate ||
    isAngryOrProvoking ||
    (!isEmotionalSad && !isUrgent && wordCount >= 5 && Math.random() < 0.28);

  return {
    importance,
    emotionalState,
    userEmotion,
    shouldPushBackOrHaveOwnTake,
    needsThinking:
      asksDeepQuestion || ((isEmotionalSad || isAngryOrProvoking) && wordCount >= 8),
    isShortGreeting,
  };
}

export function planReceivingBehavior(params: {
  conversationId: string;
  characterId: string;
  personality?: string;
  realisticSchedule?: boolean;
  timezoneOffsetMinutes?: number;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  isCurrentlyOnline: boolean;
  isDirectChat: boolean;
  isMentioned: boolean;
  isRepliedTo: boolean;
  isUserActivelyViewing: boolean;
  incomingText: string;
  lastCharacterMessageAt?: Date | null;
  lifeState?: IVirtualCharacterLifeState | null;
  replyPace?: 'instant' | 'natural' | 'slow';
  now?: Date;
}): ReceivingBehaviorPlan {
  const now = params.now ?? new Date();
  const convKey = `${params.conversationId}:${params.characterId}`;
  const lastReplyAgoMs = params.lastCharacterMessageAt
    ? now.getTime() - params.lastCharacterMessageAt.getTime()
    : Number.POSITIVE_INFINITY;

  // Active conversation momentum: replied within last 5 minutes
  const hasRecentLiveExchange = lastReplyAgoMs < 5 * 60_000;
  const rapidFireExchange = lastReplyAgoMs < 90_000;

  const assessment = assessIncomingMessage({
    text: params.incomingText,
    isDirectChat: params.isDirectChat,
    isMentioned: params.isMentioned,
    isRepliedTo: params.isRepliedTo,
    isUserActivelyViewing: params.isUserActivelyViewing,
  });

  const activity = resolveCharacterActivity({
    personality: params.personality,
    realisticSchedule: params.realisticSchedule,
    timezoneOffsetMinutes: params.timezoneOffsetMinutes,
    quietHoursEnabled: params.quietHoursEnabled,
    quietHoursStart: params.quietHoursStart,
    quietHoursEnd: params.quietHoursEnd,
    isCurrentlyOnline: params.isCurrentlyOnline,
    hasRecentLiveExchange,
    lifeState: params.lifeState,
    now,
  });

  const incomingLen = params.incomingText.trim().length;
  // Natural human reading time for long incoming messages (capped reasonably)
  const readingBonusMs = Math.min(3_500, Math.round((incomingLen / 180) * 1_400));

  let mode: ReceivingBehaviorMode;
  let preReadDelayMs: number;
  let postReadThinkDelayMs: number;
  let shouldAppearOfflineUntilRead = false;

  // Urgent / emergency messages always get immediate attention
  if (assessment.importance === 'urgent') {
    mode = 'immediately_available';
    preReadDelayMs = sampleNonRepeatingMs(convKey, 700, 1_800, 0.3);
    postReadThinkDelayMs = sampleNaturalMs(600, 1_800, 0.35);
  } else if (activity.availability === 'sleeping') {
    mode = 'sleeping';
    const localHour = activity.localHour;
    let msUntilMorning = sampleNonRepeatingMs(convKey, 3 * 3600_000, 7 * 3600_000, 0.45);
    if (localHour >= 1 && localHour < 7) {
      const hoursToWake = Math.max(1, 7.5 - localHour + (Math.random() - 0.3));
      msUntilMorning = Math.min(
        7 * 3600_000,
        Math.max(2 * 3600_000, Math.round(hoursToWake * 3600_000))
      );
    }
    preReadDelayMs = msUntilMorning;
    postReadThinkDelayMs = sampleNaturalMs(2_000, 5_500, 0.4);
    shouldAppearOfflineUntilRead = true;
  } else if (activity.availability === 'very_busy') {
    mode = 'very_busy';
    preReadDelayMs = sampleNonRepeatingMs(convKey, 20 * 60_000, 75 * 60_000, 0.35);
    postReadThinkDelayMs = sampleNaturalMs(2_500, 6_000, 0.4);
    shouldAppearOfflineUntilRead = true;
  } else if (activity.availability === 'busy') {
    mode = 'busy';
    // Eating/travelling is shorter wait than studying/working
    const isLightBusy =
      activity.activityType === 'eating' || activity.activityType === 'travelling';
    preReadDelayMs = isLightBusy
      ? sampleNonRepeatingMs(convKey, 2 * 60_000, 9 * 60_000, 0.35)
      : sampleNonRepeatingMs(convKey, 5 * 60_000, 22 * 60_000, 0.35);
    postReadThinkDelayMs = sampleNaturalMs(2_000, 5_500, 0.4);
    shouldAppearOfflineUntilRead = true;
  } else if (assessment.needsThinking) {
    mode = 'thinking';
    const totalTarget = sampleNonRepeatingMs(convKey, 9_000, 22_000, 0.35);
    preReadDelayMs = Math.min(5_000, Math.round(totalTarget * 0.25)) + readingBonusMs;
    postReadThinkDelayMs = Math.max(3_500, totalTarget - preReadDelayMs);
  } else if (incomingLen > 320 && !rapidFireExchange && Math.random() < 0.35) {
    mode = 'writing_long';
    const totalTarget = sampleNonRepeatingMs(convKey, 16_000, 38_000, 0.3);
    preReadDelayMs = sampleNaturalMs(2_200, 6_000, 0.4) + readingBonusMs;
    postReadThinkDelayMs = Math.max(6_500, totalTarget - preReadDelayMs);
  } else if (rapidFireExchange || (hasRecentLiveExchange && params.isUserActivelyViewing)) {
    mode = 'immediately_available';
    const totalTarget = sampleNonRepeatingMs(convKey, 1_400, 5_200, 0.35);
    preReadDelayMs = Math.max(550, Math.round(totalTarget * 0.42));
    postReadThinkDelayMs = Math.max(550, totalTarget - preReadDelayMs);
  } else if (
    params.isUserActivelyViewing &&
    (assessment.isShortGreeting || assessment.importance === 'high')
  ) {
    mode = 'immediately_available';
    const totalTarget = sampleNonRepeatingMs(convKey, 1_600, 5_800, 0.4);
    preReadDelayMs = Math.round(totalTarget * 0.48) + Math.min(1_200, readingBonusMs);
    postReadThinkDelayMs = Math.max(600, totalTarget - preReadDelayMs);
  } else {
    mode = 'normal_conversation';
    const totalTarget = sampleNonRepeatingMs(convKey, 3_200, 11_000, 0.35);
    preReadDelayMs = Math.round(totalTarget * 0.48) + Math.min(1_800, readingBonusMs);
    postReadThinkDelayMs = Math.max(1_100, totalTarget - preReadDelayMs);
  }

  // Decide preferred reply length & burst split based on activity, emotion, and natural randomness
  const isOccupiedActivity =
    activity.activityType === 'eating' ||
    activity.activityType === 'travelling' ||
    activity.activityType === 'studying' ||
    activity.activityType === 'working' ||
    activity.activityType === 'busy';

  const lengthRoll = Math.random();
  let preferredLengthHint: 'short' | 'medium' | 'long' = 'medium';
  if (mode === 'writing_long' || assessment.needsThinking) {
    preferredLengthHint = lengthRoll < 0.6 ? 'long' : 'medium';
  } else if (
    assessment.emotionalState === 'sulky' ||
    assessment.emotionalState === 'angry' ||
    isOccupiedActivity
  ) {
    preferredLengthHint = lengthRoll < 0.68 ? 'short' : 'medium';
  } else if (assessment.isShortGreeting || rapidFireExchange) {
    preferredLengthHint = lengthRoll < 0.74 ? 'short' : 'medium';
  } else if (lengthRoll < 0.48) {
    preferredLengthHint = 'short';
  } else if (lengthRoll > 0.88) {
    preferredLengthHint = 'long';
  }

  // Real humans frequently send 2-3 consecutive short messages instead of 1 block
  const burstBias =
    assessment.emotionalState === 'excited' ||
    assessment.emotionalState === 'amused' ||
    assessment.emotionalState === 'playful' ||
    assessment.emotionalState === 'shy'
      ? 0.62
      : preferredLengthHint !== 'short'
        ? 0.54
        : 0.28;
  const allowBurstSplit = Math.random() < burstBias;

  const allowTypoImperfection =
    assessment.importance !== 'urgent' &&
    assessment.emotionalState !== 'sad' &&
    assessment.emotionalState !== 'caring' &&
    Math.random() < 0.14;

  // Apply admin-configured reply pace multiplier (never shrink sleep hours into spam)
  let scaledPreRead = preReadDelayMs;
  let scaledPostRead = postReadThinkDelayMs;
  if (mode !== 'sleeping') {
    if (params.replyPace === 'instant') {
      scaledPreRead = Math.max(300, Math.round(preReadDelayMs * 0.2));
      scaledPostRead = Math.max(300, Math.round(postReadThinkDelayMs * 0.25));
    } else if (params.replyPace === 'slow') {
      scaledPreRead = Math.min(90 * 60_000, Math.round(preReadDelayMs * 1.75));
      scaledPostRead = Math.min(45_000, Math.round(postReadThinkDelayMs * 1.6));
    }
  }

  return {
    mode,
    importance: assessment.importance,
    emotionalState: assessment.emotionalState,
    userEmotion: assessment.userEmotion,
    shouldPushBackOrHaveOwnTake: assessment.shouldPushBackOrHaveOwnTake,
    needsThinking: assessment.needsThinking,
    activity,
    preReadDelayMs: scaledPreRead,
    postReadThinkDelayMs: scaledPostRead,
    totalPreTypingMs: scaledPreRead + scaledPostRead,
    shouldAppearOfflineUntilRead,
    preferredLengthHint,
    allowBurstSplit,
    allowTypoImperfection,
  };
}

export function classifyTypingStyle(
  text: string,
  emotionalState: EmotionalState,
  suggestedStyle?: TypingBehaviorStyle
): TypingBehaviorStyle {
  const isDeepEmotion =
    emotionalState === 'sad' ||
    emotionalState === 'caring' ||
    emotionalState === 'shy' ||
    emotionalState === 'thoughtful';

  if (suggestedStyle) {
    if (suggestedStyle === 'emotional_thoughtful' && isDeepEmotion) {
      return 'emotional_thoughtful';
    }
  }

  const len = text.trim().length;
  if (len > 140 && isDeepEmotion) {
    return 'emotional_thoughtful';
  }
  if (len <= 35) return 'short';
  if (len <= 115) return 'simple_sentence';
  if (len <= 280) return 'normal_paragraph';
  return 'long';
}

export function computeTypingDurationMs(params: {
  text: string;
  emotionalState: EmotionalState;
  importance: MessageImportance;
  suggestedStyle?: TypingBehaviorStyle;
  isFollowUpBurst?: boolean;
  replyPace?: 'instant' | 'natural' | 'slow';
}): { style: TypingBehaviorStyle; durationMs: number } {
  const style = classifyTypingStyle(
    params.text,
    params.emotionalState,
    params.suggestedStyle
  );
  const len = params.text.trim().length;
  const paceScale =
    params.replyPace === 'instant' ? 0.45 : params.replyPace === 'slow' ? 1.35 : 1;
  const scaleMs = (ms: number) => Math.max(450, Math.round(ms * paceScale));

  // Urgent replies shouldn't crawl
  if (params.importance === 'urgent') {
    const quickMs = Math.min(4_000, Math.max(1_000, 950 + len * 16));
    return {
      style: len <= 35 ? 'short' : 'simple_sentence',
      durationMs: scaleMs(quickMs),
    };
  }

  switch (style) {
    case 'short': {
      const ratio = Math.min(1, len / 35);
      const base = params.isFollowUpBurst ? 900 : 1_200;
      const max = params.isFollowUpBurst ? 2_200 : 2_800;
      return {
        style,
        durationMs: scaleMs(sampleNaturalMs(base, max, ratio * 0.7)),
      };
    }
    case 'simple_sentence': {
      const ratio = Math.min(1, Math.max(0, (len - 35) / 80));
      const base = params.isFollowUpBurst ? 1_700 : 2_300;
      const max = params.isFollowUpBurst ? 4_000 : 5_200;
      return {
        style,
        durationMs: scaleMs(sampleNaturalMs(base, max, 0.25 + ratio * 0.5)),
      };
    }
    case 'normal_paragraph': {
      const ratio = Math.min(1, Math.max(0, (len - 115) / 165));
      return {
        style,
        durationMs: scaleMs(sampleNaturalMs(4_800, 12_000, 0.2 + ratio * 0.6)),
      };
    }
    case 'long': {
      const ratio = Math.min(1, Math.max(0, (len - 280) / 300));
      return {
        style,
        durationMs: scaleMs(sampleNaturalMs(10_000, 22_000, 0.2 + ratio * 0.6)),
      };
    }
    case 'emotional_thoughtful': {
      const ratio = Math.min(1, Math.max(0, (len - 120) / 350));
      return {
        style,
        durationMs: scaleMs(sampleNaturalMs(9_000, 24_000, 0.2 + ratio * 0.5)),
      };
    }
  }
}
