import type { Response } from 'express';
import { Types } from 'mongoose';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import { Community } from '../models/Community.ts';
import { Conversation } from '../models/Conversation.ts';
import { Message } from '../models/Message.ts';
import {
  createAndDispatchMessage,
  serializeMessage,
} from '../services/messageService.ts';
import {
  notifyNewlyMentionedOnEdit,
  resolveConversationMentions,
} from '../services/mentionService.ts';
import {
  getViewerRelationshipContext,
  PUBLIC_USER_SELECT,
} from '../services/privacyService.ts';
import { getIO } from '../sockets/index.ts';
import { AppError } from '../utils/errors.ts';
import { extractAndFetchLinkPreviews } from '../utils/linkPreview.ts';
import {
  decodeMessageCursor,
  encodeMessageCursor,
} from '../utils/messageCursor.ts';
import {
  editMessageSchema,
  reactionSchema,
} from '../validators/schemas.ts';

export async function listMessages(req: AuthenticatedRequest, res: Response) {
  const userId = req.userId!;
  const { conversationId } = req.params;
  const rawLimit = Number(req.query.limit ?? 20);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50)
    : 20;
  const rawCursor = req.query.cursor
    ? String(req.query.cursor)
    : req.query.before
      ? String(req.query.before)
      : '';

  if (!Types.ObjectId.isValid(conversationId)) {
    throw new AppError('Invalid conversation identifier.', 400, 'INVALID_CONVERSATION_ID');
  }

  let decodedCursor: ReturnType<typeof decodeMessageCursor> = null;
  if (rawCursor.trim()) {
    decodedCursor = decodeMessageCursor(rawCursor);
    if (!decodedCursor) {
      throw new AppError('Invalid pagination cursor.', 400, 'INVALID_CURSOR');
    }
  }

  const convObjectId = new Types.ObjectId(conversationId);
  const viewerObjectId = new Types.ObjectId(userId);

  const query: Record<string, unknown> = {
    conversationId: convObjectId,
    deletedFor: { $ne: viewerObjectId },
  };
  if (decodedCursor) {
    if (decodedCursor.id) {
      query.$or = [
        { createdAt: { $lt: decodedCursor.createdAt } },
        {
          createdAt: decodedCursor.createdAt,
          _id: { $lt: decodedCursor.id },
        },
      ];
    } else {
      query.createdAt = { $lt: decodedCursor.createdAt };
    }
  }

  const [conv, docs] = await Promise.all([
    Conversation.findOne({
      _id: convObjectId,
      'participants.userId': viewerObjectId,
    })
      .select('_id')
      .lean(),
    Message.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate('senderId', PUBLIC_USER_SELECT)
      .populate({
        path: 'replyTo',
        select: 'content messageType senderType deletedAt senderId mentions',
        populate: { path: 'senderId', select: 'fullName username' },
      })
      .lean(),
  ]);

  if (!conv) {
    throw new AppError('Conversation not found or access denied.', 404, 'CONVERSATION_NOT_FOUND');
  }

  const hasMore = docs.length > limit;
  const pageDocs = hasMore ? docs.slice(0, limit) : docs;
  pageDocs.reverse();

  const oldestDoc = pageDocs.length > 0 ? pageDocs[0] : null;
  const nextCursor =
    hasMore && oldestDoc
      ? encodeMessageCursor(oldestDoc.createdAt, oldestDoc._id.toString())
      : null;

  const senderIds = Array.from(
    new Set(
      pageDocs
        .map((d) => {
          const s = d.senderId as unknown as { _id?: { toString(): string } };
          return s?._id ? s._id.toString() : String(d.senderId);
        })
        .filter(Boolean)
    )
  );
  const viewerContext = await getViewerRelationshipContext(userId, senderIds);

  res.json({
    success: true,
    data: {
      messages: pageDocs.map((m) => serializeMessage(m, viewerContext)),
      hasMore,
      nextCursor,
    },
  });
}

export async function sendMessage(req: AuthenticatedRequest, res: Response) {
  const result = await createAndDispatchMessage({
    userId: req.userId!,
    senderFullName: req.user?.fullName,
    body: req.body,
    io: getIO(),
  });

  res.status(result.duplicate ? 200 : 201).json({
    success: true,
    data: result.message,
  });
}

export async function editMessage(req: AuthenticatedRequest, res: Response) {
  const userId = req.userId!;
  const parsed = editMessageSchema.parse(req.body);

  const msg = await Message.findById(req.params.id);
  if (!msg) {
    throw new AppError('Message not found.', 404, 'MESSAGE_NOT_FOUND');
  }
  if (msg.senderType === 'ai') {
    throw new AppError('AI messages cannot be edited.', 403, 'FORBIDDEN');
  }
  if (msg.senderId.toString() !== userId) {
    throw new AppError('You can only edit your own messages.', 403, 'FORBIDDEN');
  }
  if (msg.deletedAt) {
    throw new AppError('Deleted messages cannot be edited.', 400, 'BAD_REQUEST');
  }
  if (msg.messageType === 'system' || msg.messageType === 'call_event' || msg.messageType === 'voice') {
    throw new AppError('This message type cannot be edited.', 400, 'BAD_REQUEST');
  }
  if (msg.messageType === 'text' && !parsed.content.trim()) {
    throw new AppError('Message cannot be empty.', 400, 'VALIDATION_ERROR');
  }

  const conv = await Conversation.findById(msg.conversationId);
  const previousMentions = msg.mentions ? [...msg.mentions] : [];

  msg.content = parsed.content.trim();
  if (parsed.attachmentCaptions && msg.attachments.length > 0) {
    for (const item of parsed.attachmentCaptions) {
      if (msg.attachments[item.index]) {
        msg.attachments[item.index].caption = item.caption.trim();
      }
    }
  }
  msg.links = msg.content ? await extractAndFetchLinkPreviews(msg.content) : [];

  let editDirectMentionIds = new Set<string>();
  let editMentionsEveryone = false;
  if (conv) {
    const resolved = await resolveConversationMentions({
      conversation: conv,
      content: msg.content,
      attachments: msg.attachments,
      senderId: userId,
      senderType: 'user',
    });
    msg.mentions = resolved.mentions;
    editDirectMentionIds = resolved.directlyMentionedIds;
    editMentionsEveryone = resolved.mentionsEveryone;
  }

  msg.editedAt = new Date();
  await msg.save();

  if (conv?.lastMessage?.messageId?.toString() === msg._id.toString()) {
    const fallbackLabel =
      msg.messageType === 'image'
        ? msg.attachments.length > 1
          ? `${msg.attachments.length} Photos`
          : 'Photo'
        : msg.messageType === 'video'
          ? msg.attachments.length > 1
            ? `${msg.attachments.length} Videos`
            : 'Video'
          : msg.messageType === 'document'
            ? msg.attachments.length > 1
              ? `${msg.attachments.length} Documents`
              : 'Document'
            : 'Message';
    conv.lastMessage.content = (msg.content || fallbackLabel).slice(0, 140);
    await conv.save();
  }

  const populated = await Message.findById(msg._id)
    .populate('senderId', 'fullName username avatar')
    .populate({
      path: 'replyTo',
      select: 'content messageType senderType deletedAt senderId mentions',
      populate: { path: 'senderId', select: 'fullName username' },
    });

  const serialized = serializeMessage(populated!);

  const io = getIO();
  io?.to(`conversation:${msg.conversationId.toString()}`).emit('message:edit', serialized);

  if (conv) {
    const previewForMention =
      msg.content ||
      msg.attachments.find((a) => a.caption?.trim())?.caption?.trim() ||
      'Edited message';
    void notifyNewlyMentionedOnEdit({
      conversation: conv,
      messageId: msg._id.toString(),
      editorUserId: userId,
      previewText: previewForMention,
      previousMentions,
      nextMentions: msg.mentions,
      directlyMentionedIds: editDirectMentionIds,
      mentionsEveryone: editMentionsEveryone,
      createdAt: msg.createdAt,
      io,
    }).catch(() => {
      // Best-effort edit mention notification
    });
  }

  res.json({ success: true, data: serialized });
}

export async function deleteMessage(req: AuthenticatedRequest, res: Response) {
  const userId = req.userId!;
  const scope = req.query.scope === 'me' ? 'me' : 'everyone';

  const msg = await Message.findById(req.params.id);
  if (!msg) {
    throw new AppError('Message not found.', 404, 'MESSAGE_NOT_FOUND');
  }

  const conv = await Conversation.findOne({
    _id: msg.conversationId,
    'participants.userId': new Types.ObjectId(userId),
  });
  if (!conv) {
    throw new AppError('Access denied.', 403, 'FORBIDDEN');
  }

  if (scope === 'me') {
    await Message.updateOne(
      { _id: msg._id },
      { $addToSet: { deletedFor: new Types.ObjectId(userId) } }
    );
    return res.json({
      success: true,
      data: { id: msg._id.toString(), scope: 'me' },
    });
  }

  let canModerate =
    msg.senderId.toString() === userId ||
    (msg.senderType === 'ai' && msg.aiMeta?.triggerUserId?.toString() === userId);
  if (!canModerate && conv.communityId) {
    const community = await Community.findById(conv.communityId).select('members');
    const member = community?.members.find((m) => m.userId.toString() === userId);
    if (member && ['owner', 'admin', 'moderator'].includes(member.role)) {
      canModerate = true;
    }
  }

  if (!canModerate) {
    throw new AppError('You can only delete your own messages for everyone.', 403, 'FORBIDDEN');
  }

  msg.deletedAt = new Date();
  msg.content = '';
  msg.attachments = [];
  msg.links = [];
  msg.mentions = [];
  msg.reactions = [];
  await msg.save();

  if (conv.lastMessage?.messageId?.toString() === msg._id.toString()) {
    conv.lastMessage.content = 'This message was deleted';
    await conv.save();
  }

  const io = getIO();
  io?.to(`conversation:${msg.conversationId.toString()}`).emit('message:delete', {
    id: msg._id.toString(),
    conversationId: msg.conversationId.toString(),
    deletedAt: msg.deletedAt,
  });

  res.json({
    success: true,
    data: {
      id: msg._id.toString(),
      conversationId: msg.conversationId.toString(),
      deletedAt: msg.deletedAt,
      scope: 'everyone',
    },
  });
}

export async function toggleReaction(req: AuthenticatedRequest, res: Response) {
  const userId = req.userId!;
  const parsed = reactionSchema.parse(req.body);

  const msg = await Message.findById(req.params.id);
  if (!msg || msg.deletedAt) {
    throw new AppError('Message not found.', 404, 'MESSAGE_NOT_FOUND');
  }

  const conv = await Conversation.findOne({
    _id: msg.conversationId,
    'participants.userId': new Types.ObjectId(userId),
  }).select('_id');
  if (!conv) {
    throw new AppError('Access denied.', 403, 'FORBIDDEN');
  }

  const existingIdx = msg.reactions.findIndex((r) => r.emoji === parsed.emoji);
  let action: 'add' | 'remove' = 'add';

  if (existingIdx >= 0) {
    const hasReacted = msg.reactions[existingIdx].userIds.some(
      (id) => id.toString() === userId
    );
    if (hasReacted) {
      action = 'remove';
      msg.reactions[existingIdx].userIds = msg.reactions[existingIdx].userIds.filter(
        (id) => id.toString() !== userId
      );
      if (msg.reactions[existingIdx].userIds.length === 0) {
        msg.reactions.splice(existingIdx, 1);
      }
    } else {
      msg.reactions[existingIdx].userIds.push(new Types.ObjectId(userId));
    }
  } else {
    msg.reactions.push({
      emoji: parsed.emoji,
      userIds: [new Types.ObjectId(userId)],
    });
  }

  await msg.save();

  const serializedReactions = msg.reactions.map((r) => ({
    emoji: r.emoji,
    userIds: r.userIds.map((id) => id.toString()),
  }));

  const io = getIO();
  io?.to(`conversation:${msg.conversationId.toString()}`).emit(
    action === 'add' ? 'reaction:add' : 'reaction:remove',
    {
      messageId: msg._id.toString(),
      conversationId: msg.conversationId.toString(),
      emoji: parsed.emoji,
      userId,
      reactions: serializedReactions,
    }
  );

  res.json({
    success: true,
    data: {
      messageId: msg._id.toString(),
      reactions: serializedReactions,
    },
  });
}

export async function getMessagesAround(req: AuthenticatedRequest, res: Response) {
  const userId = req.userId!;
  const { conversationId, messageId } = req.params;

  if (!Types.ObjectId.isValid(conversationId) || !Types.ObjectId.isValid(messageId)) {
    throw new AppError('Invalid conversation or message identifier.', 400, 'INVALID_ID');
  }

  const convObjectId = new Types.ObjectId(conversationId);
  const viewerObjectId = new Types.ObjectId(userId);

  const [conv, target] = await Promise.all([
    Conversation.findOne({
      _id: convObjectId,
      'participants.userId': viewerObjectId,
    })
      .select('_id')
      .lean(),
    Message.findOne({
      _id: messageId,
      conversationId: convObjectId,
      deletedFor: { $ne: viewerObjectId },
    })
      .select('_id createdAt')
      .lean(),
  ]);

  if (!conv) {
    throw new AppError('Conversation not found or access denied.', 404, 'CONVERSATION_NOT_FOUND');
  }
  if (!target) {
    throw new AppError('Target message not found.', 404, 'MESSAGE_NOT_FOUND');
  }

  const baseFilter = {
    conversationId: conv._id,
    deletedFor: { $ne: viewerObjectId },
  };

  const [beforeDocs, afterDocs] = await Promise.all([
    Message.find({
      ...baseFilter,
      $or: [
        { createdAt: { $lt: target.createdAt } },
        { createdAt: target.createdAt, _id: { $lte: target._id } },
      ],
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(21)
      .populate('senderId', PUBLIC_USER_SELECT)
      .populate({
        path: 'replyTo',
        select: 'content messageType senderType deletedAt senderId mentions',
        populate: { path: 'senderId', select: 'fullName username' },
      })
      .lean(),
    Message.find({
      ...baseFilter,
      $or: [
        { createdAt: { $gt: target.createdAt } },
        { createdAt: target.createdAt, _id: { $gt: target._id } },
      ],
    })
      .sort({ createdAt: 1, _id: 1 })
      .limit(21)
      .populate('senderId', PUBLIC_USER_SELECT)
      .populate({
        path: 'replyTo',
        select: 'content messageType senderType deletedAt senderId mentions',
        populate: { path: 'senderId', select: 'fullName username' },
      })
      .lean(),
  ]);

  const hasMore = beforeDocs.length > 20;
  const olderSlice = hasMore ? beforeDocs.slice(0, 20) : beforeDocs;
  olderSlice.reverse();

  const hasNewer = afterDocs.length > 20;
  const newerSlice = hasNewer ? afterDocs.slice(0, 20) : afterDocs;

  const combined = [...olderSlice, ...newerSlice];
  const oldestLoaded = combined.length > 0 ? combined[0] : null;
  const nextCursor =
    hasMore && oldestLoaded
      ? encodeMessageCursor(oldestLoaded.createdAt, oldestLoaded._id.toString())
      : null;

  const senderIds = Array.from(
    new Set(
      combined
        .map((d) => {
          const s = d.senderId as unknown as { _id?: { toString(): string } };
          return s?._id ? s._id.toString() : String(d.senderId);
        })
        .filter(Boolean)
    )
  );
  const viewerContext = await getViewerRelationshipContext(userId, senderIds);

  res.json({
    success: true,
    data: {
      messages: combined.map((m) => serializeMessage(m, viewerContext)),
      hasMore,
      hasNewer,
      nextCursor,
    },
  });
}
