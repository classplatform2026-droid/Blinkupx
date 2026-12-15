import { Types } from 'mongoose';
import type { Server } from 'socket.io';
import { Community } from '../models/Community.ts';
import { Conversation } from '../models/Conversation.ts';
import { Message, type IMessage, type IMessageMention } from '../models/Message.ts';
import { User } from '../models/User.ts';
import {
  resolveConversationMentions,
  serializeMessageMentions,
} from './mentionService.ts';
import {
  getBlockRelationship,
  PUBLIC_USER_SELECT,
  serializeUserWithPrivacy,
  type PrivacyTargetUserLike,
  type ViewerRelationshipContext,
} from './privacyService.ts';
import { dispatchMessagePushNotifications } from './pushService.ts';
import {
  BLINK_AI_DISPLAY_NAME,
  BLINK_AI_SENDER_ID,
  BLINK_AI_SERIALIZED_SENDER,
  isAiMessageLike,
} from './ai/blinkIdentity.ts';
import { maybeTriggerBlinkReply } from './ai/blinkRouter.ts';
import { maybeTriggerVirtualCharacterReplies } from './virtualCharacterService.ts';
import { AppError } from '../utils/errors.ts';
import { extractAndFetchLinkPreviews, extractUrlStubs } from '../utils/linkPreview.ts';
import { resolveUserSettings } from '../utils/serializers.ts';
import { sendMessageSchema } from '../validators/schemas.ts';

export function serializeMessage(
  msg: IMessage | (Record<string, any> & { _id: { toString(): string } }),
  viewerContext?: ViewerRelationshipContext
) {
  const isAi = isAiMessageLike(msg as IMessage);
  const rawSender = msg.senderId as unknown;
  const senderObj =
    !isAi && typeof rawSender === 'object' && rawSender !== null && 'fullName' in rawSender
      ? (rawSender as PrivacyTargetUserLike)
      : null;

  const senderSerialized = isAi
    ? BLINK_AI_SERIALIZED_SENDER
    : senderObj
      ? viewerContext
        ? serializeUserWithPrivacy(senderObj, viewerContext)
        : {
            id: senderObj._id.toString(),
            fullName: senderObj.fullName,
            username: senderObj.username,
            avatar: senderObj.avatar || '',
          }
      : null;

  const rawReply = msg.replyTo as unknown;
  const replyObj =
    typeof rawReply === 'object' && rawReply !== null && 'content' in rawReply
      ? (rawReply as {
          _id: { toString(): string };
          content: string;
          messageType: string;
          senderType?: string;
          deletedAt?: Date | null;
          mentions?: IMessageMention[];
          senderId?: { _id?: { toString(): string }; fullName?: string; username?: string };
        })
      : null;

  const isDeleted = Boolean(msg.deletedAt);

  return {
    id: msg._id.toString(),
    conversationId: msg.conversationId.toString(),
    senderId: isAi
      ? BLINK_AI_SENDER_ID
      : senderObj
        ? senderObj._id.toString()
        : String(msg.senderId),
    senderType: isAi ? ('ai' as const) : ('user' as const),
    clientMessageId: msg.clientMessageId || null,
    sender: senderSerialized
      ? {
          id: senderSerialized.id,
          fullName: senderSerialized.fullName,
          username: senderSerialized.username,
          avatar: senderSerialized.avatar || '',
          ...(isAi ? { isAi: true } : {}),
        }
      : null,
    content: isDeleted ? 'This message was deleted' : msg.content,
    messageType: msg.messageType,
    attachments: isDeleted ? [] : msg.attachments || [],
    links: isDeleted ? [] : msg.links || [],
    replyTo: replyObj
      ? {
          id: replyObj._id.toString(),
          content: replyObj.deletedAt ? 'This message was deleted' : replyObj.content,
          messageType: replyObj.messageType,
          senderName:
            replyObj.senderType === 'ai'
              ? BLINK_AI_DISPLAY_NAME
              : replyObj.senderId?.fullName || 'User',
          mentions: replyObj.deletedAt
            ? []
            : serializeMessageMentions(replyObj.mentions),
        }
      : null,
    forwardedFrom: isDeleted ? null : msg.forwardedFrom || null,
    mentions: isDeleted ? [] : serializeMessageMentions(msg.mentions),
    callEvent:
      !isDeleted && msg.callEvent && msg.callEvent.callId
        ? {
            callId: msg.callEvent.callId,
            callType: msg.callEvent.callType,
            callStatus: msg.callEvent.callStatus,
            duration: msg.callEvent.duration || 0,
            callerId: msg.callEvent.callerId.toString(),
            receiverId: msg.callEvent.receiverId.toString(),
            timestamp: msg.callEvent.timestamp || msg.createdAt,
          }
        : null,
    aiMeta:
      isAi && msg.aiMeta
        ? {
            status: msg.aiMeta.status,
            isError: msg.aiMeta.status === 'failed',
          }
        : undefined,
    reactions: isDeleted
      ? []
      : (msg.reactions || []).map((r: { emoji: string; userIds?: Array<{ toString(): string }> }) => ({
          emoji: r.emoji,
          userIds: (r.userIds || []).map((id) => id.toString()),
        })),
    editedAt: msg.editedAt || null,
    deletedAt: msg.deletedAt || null,
    deliveredTo: (msg.deliveredTo || []).map((id: { toString(): string }) => id.toString()),
    readBy: (msg.readBy || []).map((id: { toString(): string }) => id.toString()),
    deliveryStatus: msg.deliveryStatus,
    createdAt: msg.createdAt,
  };
}

async function enrichMessageLinksInBackground(
  messageId: Types.ObjectId,
  conversationId: string,
  text: string,
  io: Server | null
): Promise<void> {
  try {
    const richLinks = await extractAndFetchLinkPreviews(text);
    if (richLinks.length === 0) return;

    const updated = await Message.findOneAndUpdate(
      { _id: messageId, deletedAt: null },
      { $set: { links: richLinks } },
      { new: true }
    ).select('links');

    if (updated && io) {
      io.to(`conversation:${conversationId}`).emit('message:links', {
        id: messageId.toString(),
        conversationId,
        links: updated.links || [],
      });
    }
  } catch {
    // Best-effort link metadata enrichment
  }
}

export async function createAndDispatchMessage(params: {
  userId: string;
  senderFullName?: string;
  body: unknown;
  io: Server | null;
}) {
  const { userId, senderFullName, body, io } = params;
  const parsed = sendMessageSchema.parse(body);

  if (!Types.ObjectId.isValid(parsed.conversationId)) {
    throw new AppError('Invalid conversation identifier.', 400, 'INVALID_CONVERSATION_ID');
  }

  const conv = await Conversation.findOne({
    _id: parsed.conversationId,
    'participants.userId': new Types.ObjectId(userId),
  });
  if (!conv) {
    throw new AppError('Conversation not found or access denied.', 404, 'CONVERSATION_NOT_FOUND');
  }

  if (conv.type === 'direct') {
    const peer = conv.participants.find((p) => p.userId.toString() !== userId);
    if (peer) {
      const blockRel = await getBlockRelationship(userId, peer.userId.toString());
      if (blockRel.blocked) {
        throw new AppError(
          blockRel.blockedByA
            ? 'You blocked this contact. Unblock them to send messages.'
            : 'You cannot send messages to this user.',
          403,
          'USER_BLOCKED'
        );
      }
    }
  }

  if (conv.communityId) {
    const community = await Community.findById(conv.communityId).select('members settings');
    if (community?.settings?.whoCanPost === 'moderators_only') {
      const member = community.members.find((m) => m.userId.toString() === userId);
      if (!member || !['owner', 'admin', 'moderator'].includes(member.role)) {
        throw new AppError(
          'Only moderators, admins, and the owner can send messages in this community.',
          403,
          'POSTING_RESTRICTED'
        );
      }
    }
  }

  const hasText = parsed.content.trim().length > 0;
  const hasAttachments = parsed.attachments.length > 0;
  if (!hasText && !hasAttachments) {
    throw new AppError('Message content or attachment is required.', 400, 'EMPTY_MESSAGE');
  }

  const clientMessageId = parsed.clientMessageId?.trim() || null;

  if (clientMessageId) {
    const existing = await Message.findOne({
      conversationId: conv._id,
      senderId: new Types.ObjectId(userId),
      clientMessageId,
    })
      .populate('senderId', PUBLIC_USER_SELECT)
      .populate({
        path: 'replyTo',
        select: 'content messageType senderType deletedAt senderId mentions',
        populate: { path: 'senderId', select: 'fullName username' },
      });

    if (existing) {
      return {
        message: serializeMessage(existing),
        duplicate: true,
      };
    }
  }

  const otherParticipantIds = conv.participants
    .map((p) => p.userId.toString())
    .filter((id) => id !== userId);

  const initialLinks = hasText ? extractUrlStubs(parsed.content.trim()) : [];

  let forwardedSourceMentions: IMessageMention[] | undefined;
  if (
    parsed.forwardedFrom?.messageId &&
    Types.ObjectId.isValid(parsed.forwardedFrom.messageId)
  ) {
    const sourceMsg = await Message.findById(parsed.forwardedFrom.messageId)
      .select('conversationId mentions deletedAt')
      .lean();
    if (sourceMsg && !sourceMsg.deletedAt && sourceMsg.mentions?.length) {
      const canAccessSource = await Conversation.exists({
        _id: sourceMsg.conversationId,
        'participants.userId': new Types.ObjectId(userId),
      });
      if (canAccessSource) {
        forwardedSourceMentions = sourceMsg.mentions;
      }
    }
  }

  const {
    mentions: resolvedMentions,
    directlyMentionedIds,
    mentionsEveryone,
  } = await resolveConversationMentions({
    conversation: conv,
    content: parsed.content.trim(),
    attachments: parsed.attachments,
    senderId: userId,
    senderType: 'user',
    forwardedSourceMentions,
  });

  let msg: IMessage;
  try {
    msg = await Message.create({
      conversationId: conv._id,
      senderId: new Types.ObjectId(userId),
      clientMessageId,
      content: parsed.content.trim(),
      messageType: parsed.messageType,
      attachments: parsed.attachments,
      links: initialLinks,
      replyTo: parsed.replyTo ? new Types.ObjectId(parsed.replyTo) : null,
      forwardedFrom: parsed.forwardedFrom
        ? {
            messageId: new Types.ObjectId(parsed.forwardedFrom.messageId),
            senderName: parsed.forwardedFrom.senderName,
          }
        : null,
      mentions: resolvedMentions,
      deliveredTo: [],
      readBy: [new Types.ObjectId(userId)],
      deliveryStatus: 'sent',
    });
  } catch (err: unknown) {
    const mongoErr = err as { code?: number };
    if (mongoErr?.code === 11000 && clientMessageId) {
      const existing = await Message.findOne({
        conversationId: conv._id,
        senderId: new Types.ObjectId(userId),
        clientMessageId,
      })
        .populate('senderId', PUBLIC_USER_SELECT)
        .populate({
          path: 'replyTo',
          select: 'content messageType senderType deletedAt senderId mentions',
          populate: { path: 'senderId', select: 'fullName username' },
        });
      if (existing) {
        return {
          message: serializeMessage(existing),
          duplicate: true,
        };
      }
    }
    throw err;
  }

  const attCount = parsed.attachments.length;
  const firstAttCaption = parsed.attachments.find((a) => a.caption?.trim())?.caption?.trim();
  const previewText =
    parsed.content.trim() ||
    firstAttCaption ||
    (parsed.messageType === 'voice'
      ? 'Voice message'
      : parsed.messageType === 'image'
        ? attCount > 1
          ? `${attCount} Photos`
          : 'Photo'
        : parsed.messageType === 'video'
          ? attCount > 1
            ? `${attCount} Videos`
            : 'Video'
          : attCount > 1
            ? `${attCount} Documents`
            : 'Document');

  conv.lastMessage = {
    messageId: msg._id as Types.ObjectId,
    senderId: new Types.ObjectId(userId),
    content: previewText.slice(0, 140),
    messageType: parsed.messageType,
    createdAt: msg.createdAt,
  };

  for (const part of conv.participants) {
    part.deletedAt = null;
    if (part.userId.toString() === userId) {
      part.lastReadAt = new Date();
    }
  }
  await conv.save();

  const populated = await Message.findById(msg._id)
    .populate('senderId', PUBLIC_USER_SELECT)
    .populate({
      path: 'replyTo',
      select: 'content messageType senderType deletedAt senderId mentions',
      populate: { path: 'senderId', select: 'fullName username' },
    });

  const serialized = serializeMessage(populated!);

  if (initialLinks.length > 0) {
    void enrichMessageLinksInBackground(
      msg._id as Types.ObjectId,
      conv._id.toString(),
      parsed.content.trim(),
      io
    );
  }

  if (io) {
    io.to(`conversation:${conv._id.toString()}`).emit('message:new', serialized);
  }

  if (otherParticipantIds.length > 0) {
    const [recipients, senderDoc] = await Promise.all([
      User.find({ _id: { $in: otherParticipantIds } })
        .select('settings blockedUsers')
        .lean(),
      User.findById(userId)
        .select('fullName avatar blockedUsers settings.privacy.profilePhoto isVirtualCharacter')
        .lean(),
    ]);

    const recipientMap = new Map(recipients.map((r) => [r._id.toString(), r]));
    const senderBlockedSet = new Set(
      (senderDoc?.blockedUsers || []).map((id) => id.toString())
    );
    const now = new Date();
    const resolvedSenderName =
      senderFullName ||
      senderDoc?.fullName ||
      serialized.sender?.fullName ||
      'New message';

    const participantMuteMap = new Map<string, Date | null>();
    for (const part of conv.participants) {
      participantMuteMap.set(part.userId.toString(), part.mutedUntil || null);
    }

    if (io) {
      for (const pid of otherParticipantIds) {
        const recipient = recipientMap.get(pid);
        const isBlockedRecipient =
          senderBlockedSet.has(pid) ||
          Boolean(recipient?.blockedUsers?.some((id) => id.toString() === userId));
        if (isBlockedRecipient) continue;

        io.to(`user:${pid}`).emit('conversation:activity', {
          conversationId: conv._id.toString(),
          message: serialized,
        });

        const part = conv.participants.find((p) => p.userId.toString() === pid);
        const isMuted = Boolean(part?.mutedUntil && part.mutedUntil > now);
        if (isMuted) continue;

        const notif = resolveUserSettings(recipient?.settings).notifications;
        const categoryEnabled =
          conv.type === 'direct'
            ? notif.privateMessages
            : conv.type === 'group'
              ? notif.groupMessages
              : notif.communityMessages;

        if (!categoryEnabled) continue;

        const isDirectMention = directlyMentionedIds.has(pid);
        const isEveryoneMention = !isDirectMention && mentionsEveryone;
        const showPreview = notif.messagePreview;
        const defaultTitle =
          conv.type === 'direct'
            ? resolvedSenderName
            : `${resolvedSenderName} • ${conv.name}`;
        const mentionTitle = isDirectMention
          ? conv.type === 'direct'
            ? `${resolvedSenderName} mentioned you`
            : `${resolvedSenderName} mentioned you • ${conv.name}`
          : isEveryoneMention
            ? `${resolvedSenderName} mentioned @everyone • ${conv.name}`
            : defaultTitle;
        const mentionBody = showPreview
          ? previewText.slice(0, 120)
          : isDirectMention
            ? 'You were mentioned in a message'
            : isEveryoneMention
              ? 'Everyone was mentioned in a message'
              : 'New message';

        io.to(`user:${pid}`).emit('notification:message', {
          id: serialized.id,
          conversationId: conv._id.toString(),
          conversationType: conv.type,
          communityId: conv.communityId ? conv.communityId.toString() : null,
          title: mentionTitle,
          body: mentionBody,
          previewHidden: !showPreview,
          mentioned: isDirectMention || isEveryoneMention,
          mentionType: isDirectMention ? 'direct' : isEveryoneMention ? 'everyone' : null,
          soundEnabled: notif.soundEnabled,
          soundTone: notif.soundTone,
          vibrationEnabled: notif.vibrationEnabled,
          createdAt: serialized.createdAt,
        });
      }
    }

    const senderPrivacy = resolveUserSettings(senderDoc?.settings).privacy;
    void dispatchMessagePushNotifications({
      messageId: serialized.id,
      conversationId: conv._id.toString(),
      conversationType: conv.type,
      conversationName: conv.name || 'Chat',
      communityId: conv.communityId ? conv.communityId.toString() : null,
      senderId: userId,
      senderName: resolvedSenderName,
      senderAvatar: senderDoc?.avatar || serialized.sender?.avatar || '',
      senderProfilePhotoPrivacy: senderPrivacy.profilePhoto,
      senderBlockedUsers: senderBlockedSet,
      previewText,
      recipientDocs: recipients,
      participantMuteMap,
      directlyMentionedIds,
      mentionsEveryone,
    }).catch((err) => {
      console.error('[Push] Failed to dispatch message push notifications:', err);
    });
  }

  if (parsed.messageType === 'text' && hasText) {
    void maybeTriggerBlinkReply({
      conversation: conv,
      triggerMessage: msg,
      triggerUserId: userId,
      triggerUserName: senderFullName || serialized.sender?.fullName,
      io,
    }).catch((err) => {
      console.error('[BlinkAI] Unexpected async trigger failure:', err);
    });
  }

  // Trigger virtual character replies if any active virtual character is in this chat
  void (async () => {
    const senderRecord = await User.findById(userId)
      .select('isVirtualCharacter')
      .lean();
    await maybeTriggerVirtualCharacterReplies({
      conversation: conv,
      triggerMessage: msg,
      senderUserId: userId,
      senderIsVirtual: Boolean(senderRecord?.isVirtualCharacter),
      directlyMentionedIds,
      mentionsEveryone,
      io,
      dispatchMessage: createAndDispatchMessage,
    });
  })().catch((err) => {
    console.error('[VirtualCharacter] Async reply trigger error:', err);
  });

  return {
    message: serialized,
    duplicate: false,
  };
}
