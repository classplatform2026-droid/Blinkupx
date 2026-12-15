import mongoose, { Document, Schema, Types } from 'mongoose';

export type MemoryFactCategory =
  | 'personal'
  | 'preference'
  | 'event'
  | 'mood'
  | 'relationship';

export type PreferredChatLanguage = 'bangla' | 'banglish' | 'english' | 'mixed';

export interface IMemoryFactItem {
  fact: string;
  category: MemoryFactCategory;
  updatedAt: Date;
}

export interface IVirtualCharacterMemory extends Document {
  characterId: Types.ObjectId;
  peerUserId: Types.ObjectId;
  preferredLanguage: PreferredChatLanguage;
  nickname: string;
  vibeNote: string;
  conversationRecap: string;
  recentTopicsOrQuestions: string[];
  characterSelfStatements: string[];
  facts: IMemoryFactItem[];
  lastExtractedMessageId: Types.ObjectId | null;
  interactionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const memoryFactSubSchema = new Schema<IMemoryFactItem>(
  {
    fact: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    category: {
      type: String,
      enum: ['personal', 'preference', 'event', 'mood', 'relationship'],
      default: 'personal',
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const virtualCharacterMemorySchema = new Schema<IVirtualCharacterMemory>(
  {
    characterId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    peerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    preferredLanguage: {
      type: String,
      enum: ['bangla', 'banglish', 'english', 'mixed'],
      default: 'mixed',
    },
    nickname: {
      type: String,
      default: '',
      trim: true,
      maxlength: 40,
    },
    vibeNote: {
      type: String,
      default: '',
      trim: true,
      maxlength: 220,
    },
    conversationRecap: {
      type: String,
      default: '',
      trim: true,
      maxlength: 600,
    },
    recentTopicsOrQuestions: {
      type: [String],
      default: [],
    },
    characterSelfStatements: {
      type: [String],
      default: [],
    },
    facts: {
      type: [memoryFactSubSchema],
      default: [],
    },
    lastExtractedMessageId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    interactionCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

virtualCharacterMemorySchema.index(
  { characterId: 1, peerUserId: 1 },
  { unique: true }
);

export const VirtualCharacterMemory = mongoose.model<IVirtualCharacterMemory>(
  'VirtualCharacterMemory',
  virtualCharacterMemorySchema
);
