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

export interface IVirtualCharacterLifeState extends Document {
  characterId: Types.ObjectId;
  localDateKey: string;
  mood: DailyMoodType;
  moodReason: string;
  currentActivity: string;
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
