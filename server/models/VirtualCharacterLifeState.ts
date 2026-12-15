import mongoose, { Document, Schema, Types } from 'mongoose';

export type DailyMoodType =
  | 'chill'
  | 'happy'
  | 'tired'
  | 'busy'
  | 'stressed'
  | 'excited'
  | 'cozy'
  | 'melancholic'
  | 'playful';

export type LivingActivityType =
  | 'sleeping'
  | 'eating'
  | 'studying'
  | 'working'
  | 'travelling'
  | 'busy'
  | 'relaxing';

export type LivingAvailability = 'available' | 'busy' | 'very_busy' | 'sleeping';

export interface ILivingScheduleSlot {
  startHour: number;
  endHour: number;
  activityType: LivingActivityType;
  label: string;
  availability: LivingAvailability;
}

export interface IVirtualCharacterLifeState extends Document {
  characterId: Types.ObjectId;
  localDateKey: string;
  mood: DailyMoodType;
  moodReason: string;
  currentActivity: string;
  currentActivityType: LivingActivityType;
  currentAvailability: LivingAvailability;
  scheduleSlots: ILivingScheduleSlot[];
  dailyArc: {
    morning: string;
    afternoon: string;
    evening: string;
    lateNight: string;
  };
  lastUpdatedBlock: 'morning' | 'afternoon' | 'evening' | 'late_night' | 'sleep_hours';
  ttlCleanupAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const LIVING_ACTIVITY_ENUM: LivingActivityType[] = [
  'sleeping',
  'eating',
  'studying',
  'working',
  'travelling',
  'busy',
  'relaxing',
];

const LIVING_AVAILABILITY_ENUM: LivingAvailability[] = [
  'available',
  'busy',
  'very_busy',
  'sleeping',
];

const livingSlotSchema = new Schema<ILivingScheduleSlot>(
  {
    startHour: { type: Number, required: true, min: 0, max: 24 },
    endHour: { type: Number, required: true, min: 0, max: 24 },
    activityType: {
      type: String,
      enum: LIVING_ACTIVITY_ENUM,
      default: 'relaxing',
    },
    label: { type: String, default: '', maxlength: 260 },
    availability: {
      type: String,
      enum: LIVING_AVAILABILITY_ENUM,
      default: 'available',
    },
  },
  { _id: false }
);

const virtualCharacterLifeStateSchema = new Schema<IVirtualCharacterLifeState>(
  {
    characterId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    localDateKey: {
      type: String,
      required: true,
      trim: true,
    },
    mood: {
      type: String,
      enum: [
        'chill',
        'happy',
        'tired',
        'busy',
        'stressed',
        'excited',
        'cozy',
        'melancholic',
        'playful',
      ],
      default: 'chill',
    },
    moodReason: {
      type: String,
      default: '',
      maxlength: 300,
    },
    currentActivity: {
      type: String,
      default: '',
      maxlength: 300,
    },
    currentActivityType: {
      type: String,
      enum: LIVING_ACTIVITY_ENUM,
      default: 'relaxing',
    },
    currentAvailability: {
      type: String,
      enum: LIVING_AVAILABILITY_ENUM,
      default: 'available',
    },
    scheduleSlots: {
      type: [livingSlotSchema],
      default: [],
    },
    dailyArc: {
      morning: { type: String, default: '', maxlength: 300 },
      afternoon: { type: String, default: '', maxlength: 300 },
      evening: { type: String, default: '', maxlength: 300 },
      lateNight: { type: String, default: '', maxlength: 300 },
    },
    lastUpdatedBlock: {
      type: String,
      enum: ['morning', 'afternoon', 'evening', 'late_night', 'sleep_hours'],
      default: 'morning',
    },
    ttlCleanupAt: {
      type: Date,
      default: () => new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      index: { expires: 0 },
    },
  },
  { timestamps: true }
);

virtualCharacterLifeStateSchema.index(
  { characterId: 1, localDateKey: 1 },
  { unique: true }
);

export const VirtualCharacterLifeState = mongoose.model<IVirtualCharacterLifeState>(
  'VirtualCharacterLifeState',
  virtualCharacterLifeStateSchema
);
