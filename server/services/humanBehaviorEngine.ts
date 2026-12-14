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
  | 'shy'
  | 'excited'
  | 'caring'
  | 'playful'
  | 'thoughtful';

export type MessageImportance = 'low' | 'normal' | 'high' | 'urgent';

export interface CharacterActivitySnapshot {
  activity: string;
  availability: 'available' | 'busy' | 'very_busy' | 'sleeping';
  localHour: number;
  timeOfDayLabel: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours';
}

export interface ReceivingBehaviorPlan {
  mode: ReceivingBehaviorMode;
  importance: MessageImportance;
  emotionalState: EmotionalState;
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
  isCurrentlyOnline: boolean;
  hasRecentLiveExchange: boolean;
  now?: Date;
}): CharacterActivitySnapshot {
  const now = params.now ?? new Date();
  const offsetMin = Number.isFinite(params.timezoneOffsetMinutes)
    ? Number(params.timezoneOffsetMinutes)
    : 360; // Default UTC+6
  const localMs = now.getTime() + offsetMin * 60_000;
  const localDate = new Date(localMs);
  const localHour = localDate.getUTCHours();

  let timeOfDayLabel: CharacterActivitySnapshot['timeOfDayLabel'];
  if (localHour >= 6 && localHour < 12) {
    timeOfDayLabel = 'morning';
  } else if (localHour >= 12 && localHour < 17) {
    timeOfDayLabel = 'afternoon';
  } else if (localHour >= 17 && localHour < 23) {
    timeOfDayLabel = 'evening';
  } else if (localHour === 23 || localHour === 0) {
    timeOfDayLabel = 'late_night';
  } else {
    timeOfDayLabel = 'sleep_hours';
  }

  // Important Rule: Never pretend to be offline or asleep when the system is actually available
  // or already in an active live conversation.
  if (!params.realisticSchedule || params.hasRecentLiveExchange || params.isCurrentlyOnline) {
    const activityMap: Record<CharacterActivitySnapshot['timeOfDayLabel'], string> = {
      morning: 'starting the day and checking messages',
      afternoon: 'taking a break and online on phone',
      evening: 'relaxing and chatting online',
      late_night: 'scrolling on phone before bed',
      sleep_hours: 'still awake on phone late at night',
    };
    return {
      activity: activityMap[timeOfDayLabel],
      availability: 'available',
      localHour,
      timeOfDayLabel,
    };
  }

  const pLower = (params.personality || '').toLowerCase();
  const isNightOwl = /night owl|late night|gamer|coder|insomnia/.test(pLower);
  const isStudentOrWorker = /student|class|university|work|office|job|engineer|doctor/.test(pLower);

  // Realistic schedule when not currently online / live chatting
  if (
    (!isNightOwl && localHour >= 1 && localHour < 7) ||
    (isNightOwl && localHour >= 3 && localHour < 10)
  ) {
    return {
      activity: 'sleeping',
      availability: 'sleeping',
      localHour,
      timeOfDayLabel,
    };
  }

  if (isStudentOrWorker && (localHour === 10 || localHour === 11 || localHour === 15)) {
    return {
      activity: 'in class or focused on work',
      availability: Math.random() < 0.35 ? 'very_busy' : 'busy',
      localHour,
      timeOfDayLabel,
    };
  }

  if (localHour >= 12 && localHour < 17 && Math.random() < 0.25) {
    return {
      activity: 'handling daytime errands / tasks',
      availability: 'busy',
      localHour,
      timeOfDayLabel,
    };
  }

  return {
    activity: 'checking phone casually',
    availability: 'available',
    localHour,
    timeOfDayLabel,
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
  needsThinking: boolean;
  isShortGreeting: boolean;
} {
  const clean = params.text.trim();
  const lower = clean.toLowerCase();
  const wordCount = clean ? clean.split(/\s+/).length : 0;

  // Detect urgent / critical / distressed messages that require prompt attention
  const isUrgent =
    /\b(urgent|emergency|asap|right now|immediately|help me|please reply|pick up|call me|serious|bad news|hospital|accident|panic|crying|heartbroken|scared)\b/i.test(
      lower
    ) ||
    /জরুরি|তাড়াতাড়ি|প্লিজ রিপ্লাই|সাহায্য/.test(clean);

  const isEmotionalSad =
    /\b(sad|upset|lonely|hurt|cry|crying|tired|exhausted|depressed|broken|miss you|miss u|low today|bad day)\b/i.test(
      lower
    ) || /মন খারাপ|কষ্ট|ভালো লাগছে না|কান্না|mon kharap|kosto|ekla/.test(lower);

  const isAngryOrFrustrated =
    /\b(angry|mad|annoyed|irritated|hate|ugh|wtf|stupid|shut up|leave me|fed up)\b/i.test(
      lower
    ) || /রাগ|বিরক্ত|rag|birokto|dhur/.test(lower);

  const isShyOrFlirty =
    /\b(cute|pretty|handsome|crush|blush|shy|love you|love u|like you|date|adorable|sweetheart|jaan|babu|baby|sundor|misti)\b/i.test(
      lower
    ) || /সুন্দর|কিউট|মিষ্টি|ভালোবাসি|লজ্জা|lojja|valobashi|bhalobashi/.test(lower);

  const isHappyOrExcited =
    /\b(happy|yay|awesome|amazing|congrats|party|finally|good news|yayy|best day|woohoo)\b/i.test(
      lower
    ) || /দারুণ|খুশি|মজা|khushi|moza|darun/.test(lower);

  const isCaringCheck =
    /\b(did you eat|khecho|khaiso|take care|get home|safe|feeling better|sick|fever|headache|sleep well)\b/i.test(
      lower
    ) || /খেয়েছ|শরীর|জ্বর|সাবধানে|valo theko/.test(lower);

  const asksDeepQuestion =
    (clean.includes('?') &&
      (wordCount >= 10 ||
        /\b(why|how do you|what do you think|advice|opinion|explain|tell me about|should i|meaning|future|honestly|keno|ki mone hoy)\b/i.test(
          lower
        ))) ||
    wordCount >= 32;

  const isPlayfulOrExcited =
    /\b(haha|hehe|hihi|lol|lmao|omg|no way|bro|sis|yaar|pagol|fultu)\b/i.test(lower) ||
    /[😂🤣😭🔥❤️😍🥹✨🤭😜🙃]/.test(clean);

  const isShortGreeting =
    wordCount <= 4 &&
    /^(hi|hey|hello|helo|hlw|yo|sup|ki obosta|ki khobor|kemon acho|kemon aso|assalamu|good morning|good night|gm|gn|oi|suncho|koi|hii+|heyy+)\b/i.test(
      lower
    );

  let importance: MessageImportance = 'normal';
  if (isUrgent) {
    importance = 'urgent';
  } else if (
    isEmotionalSad ||
    isAngryOrFrustrated ||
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

  // 60% Natural Casual + 25% Emotional + 15% Playful blend bias when neutral
  let emotionalState: EmotionalState = 'casual';
  if (isUrgent || isCaringCheck) {
    emotionalState = 'caring';
  } else if (isAngryOrFrustrated) {
    emotionalState = 'angry';
  } else if (isEmotionalSad) {
    emotionalState = 'sad';
  } else if (isShyOrFlirty) {
    emotionalState = Math.random() < 0.65 ? 'shy' : 'caring';
  } else if (isHappyOrExcited) {
    emotionalState = clean.includes('!') || clean.includes('🔥') ? 'excited' : 'happy';
  } else if (asksDeepQuestion) {
    emotionalState = 'thoughtful';
  } else if (isPlayfulOrExcited) {
    emotionalState = 'playful';
  } else {
    const moodRoll = Math.random();
    if (moodRoll < 0.6) {
      emotionalState = 'casual';
    } else if (moodRoll < 0.85) {
      emotionalState = Math.random() < 0.5 ? 'caring' : 'happy';
    } else {
      emotionalState = 'playful';
    }
  }

  return {
    importance,
    emotionalState,
    needsThinking:
      asksDeepQuestion || ((isEmotionalSad || isAngryOrFrustrated) && wordCount >= 8),
    isShortGreeting,
  };
}

export function planReceivingBehavior(params: {
  conversationId: string;
  characterId: string;
  personality?: string;
  realisticSchedule?: boolean;
  timezoneOffsetMinutes?: number;
  isCurrentlyOnline: boolean;
  isDirectChat: boolean;
  isMentioned: boolean;
  isRepliedTo: boolean;
  isUserActivelyViewing: boolean;
  incomingText: string;
  lastCharacterMessageAt?: Date | null;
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
    isCurrentlyOnline: params.isCurrentlyOnline,
    hasRecentLiveExchange,
    now,
  });

  const incomingLen = params.incomingText.trim().length;
  // Natural human reading time for long incoming messages (capped reasonably)
  const readingBonusMs = Math.min(4_000, Math.round((incomingLen / 180) * 1_500));

  let mode: ReceivingBehaviorMode;
  let preReadDelayMs: number;
  let postReadThinkDelayMs: number;
  let shouldAppearOfflineUntilRead = false;

  // Urgent / emergency messages always get immediate attention
  if (assessment.importance === 'urgent') {
    mode = 'immediately_available';
    preReadDelayMs = sampleNonRepeatingMs(convKey, 800, 2_000, 0.3);
    postReadThinkDelayMs = sampleNaturalMs(700, 2_200, 0.35);
  } else if (activity.availability === 'sleeping') {
    mode = 'sleeping';
    // Sleep 3–8 hours or until local morning wake window (~7:30am)
    const offsetMin = params.timezoneOffsetMinutes ?? 360;
    const localHour = activity.localHour;
    let msUntilMorning = sampleNonRepeatingMs(convKey, 3 * 3600_000, 8 * 3600_000, 0.45);
    if (localHour >= 1 && localHour < 7) {
      const hoursToWake = Math.max(1, 7.5 - localHour + (Math.random() - 0.3));
      msUntilMorning = Math.min(
        8 * 3600_000,
        Math.max(3 * 3600_000, Math.round(hoursToWake * 3600_000))
      );
    }
    preReadDelayMs = msUntilMorning;
    postReadThinkDelayMs = sampleNaturalMs(2_500, 7_500, 0.4);
    shouldAppearOfflineUntilRead = true;
    void offsetMin;
  } else if (activity.availability === 'very_busy') {
    mode = 'very_busy';
    preReadDelayMs = sampleNonRepeatingMs(convKey, 30 * 60_000, 120 * 60_000, 0.35);
    postReadThinkDelayMs = sampleNaturalMs(3_000, 8_000, 0.4);
    shouldAppearOfflineUntilRead = true;
  } else if (activity.availability === 'busy') {
    mode = 'busy';
    preReadDelayMs = sampleNonRepeatingMs(convKey, 5 * 60_000, 30 * 60_000, 0.35);
    postReadThinkDelayMs = sampleNaturalMs(2_500, 7_000, 0.4);
    shouldAppearOfflineUntilRead = true;
  } else if (assessment.needsThinking) {
    mode = 'thinking';
    const totalTarget = sampleNonRepeatingMs(convKey, 12_000, 32_000, 0.35);
    preReadDelayMs = Math.min(6_000, Math.round(totalTarget * 0.25)) + readingBonusMs;
    postReadThinkDelayMs = Math.max(5_000, totalTarget - preReadDelayMs);
  } else if (incomingLen > 320 && !rapidFireExchange && Math.random() < 0.35) {
    mode = 'writing_long';
    const totalTarget = sampleNonRepeatingMs(convKey, 22_000, 55_000, 0.3);
    preReadDelayMs = sampleNaturalMs(3_000, 8_000, 0.4) + readingBonusMs;
    postReadThinkDelayMs = Math.max(9_000, totalTarget - preReadDelayMs);
  } else if (rapidFireExchange || (hasRecentLiveExchange && params.isUserActivelyViewing)) {
    mode = 'immediately_available';
    const totalTarget = sampleNonRepeatingMs(convKey, 1_800, 7_000, 0.35);
    preReadDelayMs = Math.max(700, Math.round(totalTarget * 0.45));
    postReadThinkDelayMs = Math.max(700, totalTarget - preReadDelayMs);
  } else if (
    params.isUserActivelyViewing &&
    (assessment.isShortGreeting || assessment.importance === 'high')
  ) {
    mode = 'immediately_available';
    const totalTarget = sampleNonRepeatingMs(convKey, 2_000, 7_500, 0.4);
    preReadDelayMs = Math.round(totalTarget * 0.5) + Math.min(1_500, readingBonusMs);
    postReadThinkDelayMs = Math.max(800, totalTarget - preReadDelayMs);
  } else {
    mode = 'normal_conversation';
    const totalTarget = sampleNonRepeatingMs(convKey, 4_500, 16_000, 0.35);
    preReadDelayMs = Math.round(totalTarget * 0.5) + Math.min(2_500, readingBonusMs);
    postReadThinkDelayMs = Math.max(1_500, totalTarget - preReadDelayMs);
  }

  // Decide preferred reply length & natural imperfections
  const lengthRoll = Math.random();
  let preferredLengthHint: 'short' | 'medium' | 'long' = 'medium';
  if (mode === 'writing_long' || assessment.needsThinking) {
    preferredLengthHint = lengthRoll < 0.65 ? 'long' : 'medium';
  } else if (assessment.isShortGreeting || rapidFireExchange) {
    preferredLengthHint = lengthRoll < 0.72 ? 'short' : 'medium';
  } else if (lengthRoll < 0.38) {
    preferredLengthHint = 'short';
  } else if (lengthRoll > 0.85) {
    preferredLengthHint = 'long';
  }

  const allowBurstSplit =
    preferredLengthHint !== 'short' ? Math.random() < 0.42 : Math.random() < 0.18;

  const allowTypoImperfection =
    assessment.importance !== 'urgent' &&
    assessment.emotionalState !== 'sad' &&
    assessment.emotionalState !== 'caring' &&
    assessment.emotionalState !== 'angry' &&
    Math.random() < 0.1;

  return {
    mode,
    importance: assessment.importance,
    emotionalState: assessment.emotionalState,
    needsThinking: assessment.needsThinking,
    activity,
    preReadDelayMs,
    postReadThinkDelayMs,
    totalPreTypingMs: preReadDelayMs + postReadThinkDelayMs,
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

/**
 * Compute realistic typing indicator duration matching Message Sending Behavior specs:
 * - Short message: 2–5s
 * - Simple sentence: 5–10s
 * - Normal paragraph: 10–30s
 * - Long message: 30–60s
 * - Emotional or thoughtful message: 30–120s
 */
export function computeTypingDurationMs(params: {
  text: string;
  emotionalState: EmotionalState;
  importance: MessageImportance;
  suggestedStyle?: TypingBehaviorStyle;
  isFollowUpBurst?: boolean;
}): { style: TypingBehaviorStyle; durationMs: number } {
  const style = classifyTypingStyle(
    params.text,
    params.emotionalState,
    params.suggestedStyle
  );
  const len = params.text.trim().length;

  // Urgent replies shouldn't crawl
  if (params.importance === 'urgent') {
    const quickMs = Math.min(4_500, Math.max(1_200, 1_100 + len * 18));
    return { style: len <= 35 ? 'short' : 'simple_sentence', durationMs: quickMs };
  }

  switch (style) {
    case 'short': {
      const ratio = Math.min(1, len / 35);
      return {
        style,
        durationMs: sampleNaturalMs(1_400, 3_200, ratio * 0.7),
      };
    }
    case 'simple_sentence': {
      const ratio = Math.min(1, Math.max(0, (len - 35) / 80));
      const base = params.isFollowUpBurst ? 2_000 : 2_600;
      const max = params.isFollowUpBurst ? 4_800 : 6_000;
      return {
        style,
        durationMs: sampleNaturalMs(base, max, 0.25 + ratio * 0.5),
      };
    }
    case 'normal_paragraph': {
      const ratio = Math.min(1, Math.max(0, (len - 115) / 165));
      return {
        style,
        durationMs: sampleNaturalMs(5_500, 14_000, 0.2 + ratio * 0.6),
      };
    }
    case 'long': {
      const ratio = Math.min(1, Math.max(0, (len - 280) / 300));
      return {
        style,
        durationMs: sampleNaturalMs(12_000, 26_000, 0.2 + ratio * 0.6),
      };
    }
    case 'emotional_thoughtful': {
      const ratio = Math.min(1, Math.max(0, (len - 120) / 350));
      return {
        style,
        durationMs: sampleNaturalMs(12_000, 32_000, 0.2 + ratio * 0.5),
      };
    }
  }
}
