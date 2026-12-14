import mongoose, { type Document, Schema, type Types } from 'mongoose';

export interface IVirtualPendingReply extends Document {
  conversationId: Types.ObjectId;
  characterId: Types.ObjectId;
  triggerMessageId: Types.ObjectId;
  senderUserId: Types.ObjectId;
  mode: string;
  readAt: Date;
  deliverAfter: Date;
  importance: 'low' | 'normal' | 'high' | 'urgent';
  status: 'pending' | 'processing' | 'done' | 'cancelled';
  createdAt: Date;
  updatedAt: Date;
}

const virtualPendingReplySchema = new Schema<IVirtualPendingReply>(
  {
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
    },
    characterId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    triggerMessageId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      required: true,
    },
    senderUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    mode: {
      type: String,
      default: 'normal_conversation',
    },
    readAt: {
      type: Date,
      required: true,
    },
    deliverAfter: {
      type: Date,
      required: true,
    },
    importance: {
      type: String,
      enum: ['low', 'normal', 'high', 'urgent'],
      default: 'normal',
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'done', 'cancelled'],
      default: 'pending',
    },
  },
  { timestamps: true }
);

virtualPendingReplySchema.index(
  { conversationId: 1, characterId: 1, status: 1 },
  { name: 'vc_pending_lookup' }
);
virtualPendingReplySchema.index({ status: 1, deliverAfter: 1 });

export const VirtualPendingReply = mongoose.model<IVirtualPendingReply>(
  'VirtualPendingReply',
  virtualPendingReplySchema
);
