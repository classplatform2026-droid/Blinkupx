import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  setAuthCookie,
  signAuthToken,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { Community } from '../models/Community.ts';
import { Conversation } from '../models/Conversation.ts';
import { Message } from '../models/Message.ts';
import { User, type IUser } from '../models/User.ts';
import { VirtualPendingReply } from '../models/VirtualPendingReply.ts';
import {
  createAndDispatchMessage,
  hydrateAndSerializeMessages,
  MESSAGE_LIST_SELECT,
} from '../services/messageService.ts';
import { sanitizeGeminiApiKey } from '../services/ai/geminiProvider.ts';
import {
  getCharacterLocalDateInfo,
  getOrAdvanceCharacterLifeState,
  isWithinQuietHours,
  regenerateCharacterLifeState,
} from '../services/virtualCharacterLifeService.ts';
import {
  clearCharacterPeerMemory,
  listCharacterMemoriesForAdmin,
} from '../services/virtualCharacterMemoryService.ts';
import {
  getCharacterMessagesSentToday,
  initiateVirtualCharacterConnection,
} from '../services/virtualCharacterService.ts';
import { getIO } from '../sockets/index.ts';
import { AppError } from '../utils/errors.ts';
import {
  decodeMessageCursor,
  encodeMessageCursor,
} from '../utils/messageCursor.ts';
import { serializeUser } from '../utils/serializers.ts';

const adminUpdateUserSchema = z
  .object({
    role: z.enum(['user', 'admin']).optional(),
    isVerified: z.boolean().optional(),
  })
  .refine(
    (data) => data.role !== undefined || data.isVerified !== undefined,
    { message: 'Provide role or verification status to update.' }
  );

const hhmmRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;

const createVirtualCharacterSchema = z.object({
  fullName: z.string().trim().min(2, 'Name must be at least 2 characters').max(60),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{3,24}$/, 'Username must be 3-24 chars (a-z, 0-9, _)')
    .optional()
    .or(z.literal('')),
  bio: z.string().trim().max(200).optional().default(''),
  avatar: z.string().trim().max(500).optional().default(''),
  personality: z
    .string()
    .trim()
    .min(5, 'Personality & behavior must be at least 5 characters')
    .max(2000),
  apiKey: z.string().trim().max(300).optional().default(''),
  autoEngage: z.boolean().optional().default(true),
  realisticSchedule: z.boolean().optional().default(false),
  timezoneOffsetMinutes: z.number().int().min(-720).max(840).optional().default(360),
  preferredLanguage: z.enum(['auto', 'banglish', 'bangla', 'english']).optional().default('auto'),
  replyPace: z.enum(['instant', 'natural', 'slow']).optional().default('natural'),
  allowProactiveInitiative: z.boolean().optional().default(true),
  quietHoursEnabled: z.boolean().optional().default(false),
  quietHoursStart: z.string().trim().regex(hhmmRegex, 'Use HH:MM format').optional().default('01:00'),
  quietHoursEnd: z.string().trim().regex(hhmmRegex, 'Use HH:MM format').optional().default('07:30'),
  dailyMessageLimit: z.number().int().min(0).max(500).optional().default(0),
  customRules: z.string().trim().max(600).optional().default(''),
});

const updateVirtualCharacterSchema = z.object({
  fullName: z.string().trim().min(2).max(60).optional(),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{3,24}$/, 'Username must be 3-24 chars (a-z, 0-9, _)')
    .optional(),
  bio: z.string().trim().max(200).optional(),
  avatar: z.string().trim().max(500).optional(),
  personality: z.string().trim().min(5).max(2000).optional(),
  apiKey: z.string().trim().max(300).optional(),
  clearApiKey: z.boolean().optional(),
  isActive: z.boolean().optional(),
  autoEngage: z.boolean().optional(),
  realisticSchedule: z.boolean().optional(),
  timezoneOffsetMinutes: z.number().int().min(-720).max(840).optional(),
  preferredLanguage: z.enum(['auto', 'banglish', 'bangla', 'english']).optional(),
  replyPace: z.enum(['instant', 'natural', 'slow']).optional(),
  allowProactiveInitiative: z.boolean().optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietHoursStart: z.string().trim().regex(hhmmRegex, 'Use HH:MM format').optional(),
  quietHoursEnd: z.string().trim().regex(hhmmRegex, 'Use HH:MM format').optional(),
  dailyMessageLimit: z.number().int().min(0).max(500).optional(),
  customRules: z.string().trim().max(600).optional(),
});

const blockCharacterUserSchema = z.object({
  userId: z.string().trim().min(1),
});

const connectUserSchema = z.object({
  targetUserId: z.string().trim().min(1),
  customStarter: z.string().trim().max(500).optional(),
});

const joinCommunitySchema = z.object({
  communityId: z.string().trim().min(1),
});

function maskApiKey(rawKey?: string): string {
  const k = (rawKey || '').trim();
  if (!k) return '';
  if (k.length <= 6) return '••••••';
  return `••••${k.slice(-4)}`;
}

function serializeVirtualCharacter(
  user: IUser,
  conversationCount = 0,
  messagesSentToday = 0
) {
  const cfg = user.virtualConfig;
  const apiKey = (cfg?.apiKey || '').trim();
  const tz = cfg?.timezoneOffsetMinutes ?? 360;
  const clock = getCharacterLocalDateInfo(tz);
  const blockedUserIds = (cfg?.blockedUserIds || []).map((id) => id.toString());

  return {
    id: user._id.toString(),
    fullName: user.fullName,
    username: user.username,
    bio: user.bio || '',
    avatar: user.avatar || '',
    onlineStatus: Boolean(user.onlineStatus),
    personality: cfg?.personality || '',
    isActive: cfg?.isActive ?? true,
    autoEngage: cfg?.autoEngage ?? true,
    realisticSchedule: cfg?.realisticSchedule ?? false,
    timezoneOffsetMinutes: tz,
    preferredLanguage: cfg?.preferredLanguage ?? 'auto',
    replyPace: cfg?.replyPace ?? 'natural',
    allowProactiveInitiative: cfg?.allowProactiveInitiative ?? true,
    quietHoursEnabled: cfg?.quietHoursEnabled ?? false,
    quietHoursStart: cfg?.quietHoursStart || '01:00',
    quietHoursEnd: cfg?.quietHoursEnd || '07:30',
    dailyMessageLimit: cfg?.dailyMessageLimit ?? 0,
    customRules: cfg?.customRules || '',
    blockedUserIds,
    localTimeDisplay: clock.formattedTime,
    localDateDisplay: clock.formattedDate,
    localDayOfWeek: clock.dayOfWeek,
    utcOffsetLabel: clock.utcOffsetLabel,
    isQuietHoursNow: isWithinQuietHours(cfg),
    messagesSentToday,
    hasApiKey: Boolean(apiKey),
    apiKeyMasked: maskApiKey(apiKey),
    conversationCount,
    createdAt: user.createdAt,
  };
}

async function generateUniqueUsername(baseName: string): Promise<string> {
  const base =
    baseName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 18) || 'member';
  const normalizedBase = base.length >= 3 ? base : `${base}_user`;

  const directMatch = await User.exists({ username: normalizedBase });
  if (!directMatch) return normalizedBase;

  for (let i = 0; i < 10; i++) {
    const suffix = String(crypto.randomInt(100, 9999));
    const candidate = `${normalizedBase.slice(0, 19)}_${suffix}`;
    if (!(await User.exists({ username: candidate }))) {
      return candidate;
    }
  }
  return `user_${crypto.randomBytes(4).toString('hex')}`;
}

export async function getAdminOverview(_req: AuthenticatedRequest, res: Response) {
  const [
    totalUsers,
    verifiedUsers,
    onlineUsers,
    adminCount,
    virtualCharacterCount,
    totalCommunities,
    totalGroups,
    totalConversations,
    totalMessages,
  ] = await Promise.all([
    User.countDocuments({}),
    User.countDocuments({ isVerified: true }),
    User.countDocuments({ onlineStatus: true }),
    User.countDocuments({ role: 'admin' }),
    User.countDocuments({ isVirtualCharacter: true }),
    Community.countDocuments({}),
    Conversation.countDocuments({ type: 'group' }),
    Conversation.countDocuments({}),
    Message.countDocuments({ deletedAt: null }),
  ]);

  res.json({
    success: true,
    data: {
      stats: {
        totalUsers,
        verifiedUsers,
        onlineUsers,
        adminCount,
        virtualCharacterCount,
        totalCommunities,
        totalGroups,
        totalConversations,
        totalMessages,
      },
    },
  });
}

export async function listAdminUsers(req: AuthenticatedRequest, res: Response) {
  const q = String(req.query.q || '').trim();
  const typeFilter = String(req.query.type || 'all').trim().toLowerCase();
  const filter: Record<string, unknown> = {};

  if (typeFilter === 'users') {
    filter.isVirtualCharacter = { $ne: true };
    filter.role = { $ne: 'admin' };
  } else if (typeFilter === 'admins') {
    filter.role = 'admin';
  } else if (typeFilter === 'characters') {
    filter.isVirtualCharacter = true;
  }

  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    filter.$or = [
      { fullName: regex },
      { username: regex },
      { phone: regex },
      { email: regex },
    ];
  }

  const users = await User.find(filter)
    .select('-passwordHash -virtualConfig.apiKey')
    .sort({ role: 1, createdAt: -1 })
    .limit(200)
    .lean();

  res.json({
    success: true,
    data: users.map((u) => serializeUser(u as unknown as IUser)),
  });
}

export async function updateAdminUser(req: AuthenticatedRequest, res: Response) {
  const targetId = req.params.id;
  if (!Types.ObjectId.isValid(targetId)) {
    throw new AppError('Invalid user identifier.', 400, 'INVALID_USER_ID');
  }

  const parsed = adminUpdateUserSchema.parse(req.body);
  const target = await User.findById(targetId);
  if (!target) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }

  if (targetId === req.userId && parsed.role === 'user') {
    throw new AppError('You cannot remove your own administrator role.', 400, 'CANNOT_DEMOTE_SELF');
  }
  if (targetId === req.userId && parsed.isVerified === false) {
    throw new AppError('You cannot unverify your own administrator account.', 400, 'CANNOT_UNVERIFY_SELF');
  }

  if (parsed.role !== undefined) {
    target.role = parsed.role;
  }
  if (parsed.isVerified !== undefined) {
    target.isVerified = parsed.isVerified;
  }
  await target.save();

  res.json({
    success: true,
    message: `Updated ${target.fullName}.`,
    data: serializeUser(target),
  });
}

export async function deleteAdminUser(req: AuthenticatedRequest, res: Response) {
  const targetId = req.params.id;
  if (!Types.ObjectId.isValid(targetId)) {
    throw new AppError('Invalid user identifier.', 400, 'INVALID_USER_ID');
  }
  if (targetId === req.userId) {
    throw new AppError('You cannot delete your own administrator account.', 400, 'CANNOT_DELETE_SELF');
  }

  const target = await User.findByIdAndDelete(targetId);
  if (!target) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }

  res.json({
    success: true,
    message: `Deleted user ${target.fullName}.`,
  });
}

export async function enterUserAccount(
  req: AuthenticatedRequest,
  res: Response
) {
  const targetId = req.params.id;
  if (!Types.ObjectId.isValid(targetId)) {
    throw new AppError('Invalid user identifier.', 400, 'INVALID_USER_ID');
  }
  if (targetId === req.userId) {
    throw new AppError('You are already signed into this account.', 400, 'ALREADY_IN_ACCOUNT');
  }

  const targetUser = await User.findById(targetId).select(
    '-passwordHash -virtualConfig.apiKey'
  );
  if (!targetUser) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }
  if (!targetUser.isVerified) {
    throw new AppError(
      'This account is unverified. Verify it first before entering.',
      400,
      'ACCOUNT_NOT_VERIFIED'
    );
  }

  const adminId = req.impersonatedBy || req.userId!;
  const token = signAuthToken(targetUser, { impersonatedBy: adminId });
  setAuthCookie(req, res, token);

  res.json({
    success: true,
    message: `Entered ${targetUser.fullName}'s account.`,
    data: {
      user: serializeUser(targetUser, { impersonatedBy: adminId }),
      token,
    },
  });
}

function buildSafeSearchRegex(raw: string): RegExp | null {
  const q = raw.trim();
  if (!q) return null;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, 'i');
}

async function getMessageCountsByConversation(
  conversationIds: Types.ObjectId[]
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (conversationIds.length === 0) return map;
  const rows = await Message.aggregate<{ _id: Types.ObjectId; count: number }>([
    { $match: { conversationId: { $in: conversationIds }, deletedAt: null } },
    { $group: { _id: '$conversationId', count: { $sum: 1 } } },
  ]);
  for (const row of rows) {
    map.set(row._id.toString(), row.count);
  }
  return map;
}

export async function listAdminCommunities(req: AuthenticatedRequest, res: Response) {
  const regex = buildSafeSearchRegex(String(req.query.q || ''));
  const filter: Record<string, unknown> = regex
    ? { $or: [{ name: regex }, { description: regex }] }
    : {};

  const communities = await Community.find(filter)
    .populate('ownerId', 'fullName username avatar')
    .sort({ createdAt: -1 })
    .limit(150)
    .lean();

  const convIds = communities
    .map((c) => c.conversationId)
    .filter((id): id is Types.ObjectId => Boolean(id));

  const [convs, msgCountMap] = await Promise.all([
    convIds.length > 0
      ? Conversation.find({ _id: { $in: convIds } })
          .select('lastMessage updatedAt')
          .lean()
      : Promise.resolve([]),
    getMessageCountsByConversation(convIds),
  ]);
  const convMap = new Map(convs.map((cv) => [cv._id.toString(), cv]));

  res.json({
    success: true,
    data: communities.map((c) => {
      const owner = c.ownerId as unknown as {
        _id?: { toString(): string };
        fullName?: string;
        username?: string;
        avatar?: string;
      } | null;
      const convIdStr = c.conversationId?.toString() || '';
      const convDoc = convMap.get(convIdStr);
      return {
        id: c._id.toString(),
        type: 'community' as const,
        conversationId: convIdStr,
        name: c.name,
        description: c.description || '',
        image: c.image || '',
        privacy: c.privacy,
        memberCount: c.members.length,
        pendingCount: c.pendingRequests.length,
        messageCount: msgCountMap.get(convIdStr) || 0,
        lastMessage: convDoc?.lastMessage?.createdAt
          ? {
              content: convDoc.lastMessage.content || '',
              messageType: convDoc.lastMessage.messageType || 'text',
              createdAt: convDoc.lastMessage.createdAt,
            }
          : null,
        owner: owner
          ? {
              id: owner._id?.toString() || '',
              fullName: owner.fullName || 'Unknown',
              username: owner.username || '',
            }
          : null,
        createdAt: c.createdAt,
      };
    }),
  });
}

export async function listAdminGroups(req: AuthenticatedRequest, res: Response) {
  const regex = buildSafeSearchRegex(String(req.query.q || ''));
  const filter: Record<string, unknown> = { type: 'group' };
  if (regex) {
    filter.name = regex;
  }

  const groups = await Conversation.find(filter)
    .populate('createdBy', 'fullName username avatar')
    .sort({ updatedAt: -1 })
    .limit(150)
    .lean();

  const groupIds = groups.map((g) => g._id as Types.ObjectId);
  const msgCountMap = await getMessageCountsByConversation(groupIds);

  res.json({
    success: true,
    data: groups.map((g) => {
      const creator = g.createdBy as unknown as {
        _id?: { toString(): string };
        fullName?: string;
        username?: string;
      } | null;
      const gid = g._id.toString();
      return {
        id: gid,
        type: 'group' as const,
        conversationId: gid,
        name: g.name || 'Unnamed Group',
        description: '',
        image: g.avatar || '',
        privacy: 'private' as const,
        memberCount: g.participants.length,
        pendingCount: 0,
        messageCount: msgCountMap.get(gid) || 0,
        lastMessage: g.lastMessage?.createdAt
          ? {
              content: g.lastMessage.content || '',
              messageType: g.lastMessage.messageType || 'text',
              createdAt: g.lastMessage.createdAt,
            }
          : null,
        owner: creator
          ? {
              id: creator._id?.toString() || '',
              fullName: creator.fullName || 'Unknown',
              username: creator.username || '',
            }
          : null,
        createdAt: g.createdAt,
      };
    }),
  });
}

export async function getAdminCommunityDetail(
  req: AuthenticatedRequest,
  res: Response
) {
  const communityId = req.params.id;
  if (!Types.ObjectId.isValid(communityId)) {
    throw new AppError('Invalid community identifier.', 400, 'INVALID_COMMUNITY_ID');
  }

  const community = await Community.findById(communityId)
    .populate(
      'members.userId',
      'fullName username avatar onlineStatus isVerified isVirtualCharacter role'
    )
    .populate(
      'pendingRequests',
      'fullName username avatar onlineStatus isVerified isVirtualCharacter role'
    )
    .lean();

  if (!community) {
    throw new AppError('Community not found.', 404, 'COMMUNITY_NOT_FOUND');
  }

  const messageCount = await Message.countDocuments({
    conversationId: community.conversationId,
    deletedAt: null,
  });

  const members = community.members
    .filter((m) => m.userId)
    .map((m) => {
      const u = m.userId as unknown as {
        _id: Types.ObjectId;
        fullName: string;
        username: string;
        avatar?: string;
        onlineStatus?: boolean;
        isVerified?: boolean;
        isVirtualCharacter?: boolean;
        role?: string;
      };
      return {
        role: m.role,
        joinedAt: m.joinedAt,
        user: {
          id: u._id.toString(),
          fullName: u.fullName,
          username: u.username,
          avatar: u.avatar || '',
          onlineStatus: Boolean(u.onlineStatus),
          isVerified: Boolean(u.isVerified),
          isVirtualCharacter: Boolean(u.isVirtualCharacter),
          accountRole: u.role || 'user',
        },
      };
    });

  const pendingRequests = (community.pendingRequests || [])
    .filter(Boolean)
    .map((raw) => {
      const u = raw as unknown as {
        _id: Types.ObjectId;
        fullName: string;
        username: string;
        avatar?: string;
        onlineStatus?: boolean;
        isVerified?: boolean;
        isVirtualCharacter?: boolean;
      };
      return {
        id: u._id.toString(),
        fullName: u.fullName,
        username: u.username,
        avatar: u.avatar || '',
        onlineStatus: Boolean(u.onlineStatus),
        isVerified: Boolean(u.isVerified),
        isVirtualCharacter: Boolean(u.isVirtualCharacter),
      };
    });

  res.json({
    success: true,
    data: {
      id: community._id.toString(),
      type: 'community' as const,
      conversationId: community.conversationId.toString(),
      name: community.name,
      description: community.description || '',
      image: community.image || '',
      privacy: community.privacy,
      memberCount: members.length,
      messageCount,
      pendingCount: pendingRequests.length,
      settings: community.settings || null,
      members,
      pendingRequests,
      createdAt: community.createdAt,
    },
  });
}

export async function getAdminGroupDetail(
  req: AuthenticatedRequest,
  res: Response
) {
  const groupId = req.params.id;
  if (!Types.ObjectId.isValid(groupId)) {
    throw new AppError('Invalid group identifier.', 400, 'INVALID_GROUP_ID');
  }

  const group = await Conversation.findOne({ _id: groupId, type: 'group' })
    .populate(
      'participants.userId',
      'fullName username avatar onlineStatus isVerified isVirtualCharacter role'
    )
    .lean();

  if (!group) {
    throw new AppError('Group not found.', 404, 'GROUP_NOT_FOUND');
  }

  const messageCount = await Message.countDocuments({
    conversationId: group._id,
    deletedAt: null,
  });

  const members = group.participants
    .filter((p) => p.userId)
    .map((p) => {
      const u = p.userId as unknown as {
        _id: Types.ObjectId;
        fullName: string;
        username: string;
        avatar?: string;
        onlineStatus?: boolean;
        isVerified?: boolean;
        isVirtualCharacter?: boolean;
        role?: string;
      };
      return {
        role: p.role,
        joinedAt: p.joinedAt,
        user: {
          id: u._id.toString(),
          fullName: u.fullName,
          username: u.username,
          avatar: u.avatar || '',
          onlineStatus: Boolean(u.onlineStatus),
          isVerified: Boolean(u.isVerified),
          isVirtualCharacter: Boolean(u.isVirtualCharacter),
          accountRole: u.role || 'user',
        },
      };
    });

  res.json({
    success: true,
    data: {
      id: group._id.toString(),
      type: 'group' as const,
      conversationId: group._id.toString(),
      name: group.name || 'Unnamed Group',
      description: '',
      image: group.avatar || '',
      privacy: 'private' as const,
      memberCount: members.length,
      messageCount,
      pendingCount: 0,
      settings: null,
      members,
      pendingRequests: [],
      createdAt: group.createdAt,
    },
  });
}

export async function listAdminConversationMessages(
  req: AuthenticatedRequest,
  res: Response
) {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid conversation identifier.', 400, 'INVALID_CONVERSATION_ID');
  }

  const rawLimit = Number(req.query.limit ?? 30);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50)
    : 30;
  const rawCursor = req.query.cursor ? String(req.query.cursor).trim() : '';

  let decodedCursor: ReturnType<typeof decodeMessageCursor> = null;
  if (rawCursor) {
    decodedCursor = decodeMessageCursor(rawCursor);
    if (!decodedCursor) {
      throw new AppError('Invalid pagination cursor.', 400, 'INVALID_CURSOR');
    }
  }

  const convObjectId = new Types.ObjectId(id);
  const query: Record<string, unknown> = { conversationId: convObjectId };
  if (decodedCursor) {
    if (decodedCursor.id) {
      query.$or = [
        { createdAt: { $lt: decodedCursor.createdAt } },
        { createdAt: decodedCursor.createdAt, _id: { $lt: decodedCursor.id } },
      ];
    } else {
      query.createdAt = { $lt: decodedCursor.createdAt };
    }
  }

  // Strictly scope admin direct-message inspector to communities & groups
  const [conv, docs] = await Promise.all([
    Conversation.findOne({
      _id: convObjectId,
      type: { $in: ['community', 'group'] },
    })
      .select('_id type name')
      .lean(),
    Message.find(query)
      .select(MESSAGE_LIST_SELECT)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean(),
  ]);

  if (!conv) {
    throw new AppError(
      'Community or group conversation not found.',
      404,
      'CONVERSATION_NOT_FOUND'
    );
  }

  const hasMore = docs.length > limit;
  const pageDocs = hasMore ? docs.slice(0, limit) : docs;
  pageDocs.reverse();

  const oldestDoc = pageDocs.length > 0 ? pageDocs[0] : null;
  const nextCursor =
    hasMore && oldestDoc
      ? encodeMessageCursor(oldestDoc.createdAt, oldestDoc._id.toString())
      : null;

  const messages = await hydrateAndSerializeMessages(pageDocs, null, {
    skipPrivacy: true,
  });

  res.json({
    success: true,
    data: {
      conversationId: conv._id.toString(),
      conversationType: conv.type,
      conversationName: conv.name,
      messages,
      hasMore,
      nextCursor,
    },
  });
}

export async function deleteAdminGroup(req: AuthenticatedRequest, res: Response) {
  const groupId = req.params.id;
  if (!Types.ObjectId.isValid(groupId)) {
    throw new AppError('Invalid group identifier.', 400, 'INVALID_GROUP_ID');
  }

  const group = await Conversation.findOne({ _id: groupId, type: 'group' });
  if (!group) {
    throw new AppError('Group not found.', 404, 'GROUP_NOT_FOUND');
  }

  const memberIds = group.participants.map((p) => p.userId.toString());

  await Promise.all([
    Message.deleteMany({ conversationId: group._id }),
    Conversation.deleteOne({ _id: group._id }),
  ]);

  const io = getIO();
  for (const memberId of memberIds) {
    io?.to(`user:${memberId}`).emit('conversation:deleted', {
      conversationId: group._id.toString(),
    });
  }

  res.json({
    success: true,
    message: `Deleted group "${group.name || 'Unnamed Group'}".`,
  });
}

export async function deleteAdminCommunity(req: AuthenticatedRequest, res: Response) {
  const communityId = req.params.id;
  if (!Types.ObjectId.isValid(communityId)) {
    throw new AppError('Invalid community identifier.', 400, 'INVALID_COMMUNITY_ID');
  }

  const community = await Community.findById(communityId);
  if (!community) {
    throw new AppError('Community not found.', 404, 'COMMUNITY_NOT_FOUND');
  }

  const convId = community.conversationId.toString();
  const memberIds = community.members.map((m) => m.userId.toString());

  await Promise.all([
    Message.deleteMany({ conversationId: community.conversationId }),
    Conversation.deleteOne({ _id: community.conversationId }),
    Community.deleteOne({ _id: community._id }),
  ]);

  const io = getIO();
  io?.to(`conversation:${convId}`).emit('community:deleted', {
    communityId: community._id.toString(),
    communityName: community.name,
  });
  for (const memberId of memberIds) {
    io?.to(`user:${memberId}`).emit('community:deleted', {
      communityId: community._id.toString(),
      communityName: community.name,
    });
  }

  res.json({
    success: true,
    message: `Deleted community "${community.name}".`,
  });
}

export async function listVirtualCharacters(_req: AuthenticatedRequest, res: Response) {
  const characters = await User.find({ isVirtualCharacter: true })
    .select('+virtualConfig.apiKey')
    .sort({ createdAt: -1 })
    .limit(100);

  const [convCounts, todayCounts] = await Promise.all([
    Promise.all(
      characters.map((c) =>
        Conversation.countDocuments({ 'participants.userId': c._id })
      )
    ),
    Promise.all(characters.map((c) => getCharacterMessagesSentToday(c))),
  ]);

  res.json({
    success: true,
    data: characters.map((c, idx) =>
      serializeVirtualCharacter(c, convCounts[idx] || 0, todayCounts[idx] || 0)
    ),
  });
}

export async function createVirtualCharacter(req: AuthenticatedRequest, res: Response) {
  const parsed = createVirtualCharacterSchema.parse(req.body);
  const username = parsed.username
    ? parsed.username
    : await generateUniqueUsername(parsed.fullName);

  const taken = await User.exists({ username });
  if (taken) {
    throw new AppError('This username is already taken.', 409, 'USERNAME_EXISTS');
  }

  const internalPhone = `vc_${crypto.randomBytes(6).toString('hex')}`;
  const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);

  const character = await User.create({
    fullName: parsed.fullName,
    username,
    phone: internalPhone,
    email: `${username}@vc.blinkupz.internal`,
    passwordHash: randomPasswordHash,
    bio: parsed.bio || '',
    avatar: parsed.avatar || '',
    role: 'user',
    isVirtualCharacter: true,
    virtualConfig: {
      personality: parsed.personality,
      apiKey: sanitizeGeminiApiKey(parsed.apiKey || ''),
      isActive: true,
      autoEngage: parsed.autoEngage,
      realisticSchedule: parsed.realisticSchedule,
      timezoneOffsetMinutes: parsed.timezoneOffsetMinutes,
      preferredLanguage: parsed.preferredLanguage,
      replyPace: parsed.replyPace,
      allowProactiveInitiative: parsed.allowProactiveInitiative,
      quietHoursEnabled: parsed.quietHoursEnabled,
      quietHoursStart: parsed.quietHoursStart,
      quietHoursEnd: parsed.quietHoursEnd,
      dailyMessageLimit: parsed.dailyMessageLimit,
      customRules: parsed.customRules,
      blockedUserIds: [],
    },
    isVerified: true,
    onlineStatus: true,
    lastSeen: new Date(),
  });

  res.status(201).json({
    success: true,
    message: `Created virtual character "${character.fullName}".`,
    data: serializeVirtualCharacter(character, 0, 0),
  });
}

export async function updateVirtualCharacter(req: AuthenticatedRequest, res: Response) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }

  const parsed = updateVirtualCharacterSchema.parse(req.body);
  const character = await User.findOne({ _id: id, isVirtualCharacter: true }).select(
    '+virtualConfig.apiKey'
  );
  if (!character) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  if (parsed.username && parsed.username !== character.username) {
    const taken = await User.exists({
      username: parsed.username,
      _id: { $ne: character._id },
    });
    if (taken) {
      throw new AppError('This username is already taken.', 409, 'USERNAME_EXISTS');
    }
    character.username = parsed.username;
  }

  if (parsed.fullName !== undefined) character.fullName = parsed.fullName;
  if (parsed.bio !== undefined) character.bio = parsed.bio;
  if (parsed.avatar !== undefined) character.avatar = parsed.avatar;

  const currentConfig = character.virtualConfig || {
    personality: '',
    apiKey: '',
    isActive: true,
    autoEngage: true,
    realisticSchedule: false,
    timezoneOffsetMinutes: 360,
  };

  const cleanedUpdateKey = parsed.apiKey ? sanitizeGeminiApiKey(parsed.apiKey) : '';
  character.virtualConfig = {
    personality: parsed.personality ?? currentConfig.personality,
    apiKey: parsed.clearApiKey
      ? ''
      : cleanedUpdateKey
        ? cleanedUpdateKey
        : currentConfig.apiKey,
    isActive: parsed.isActive ?? currentConfig.isActive,
    autoEngage: parsed.autoEngage ?? currentConfig.autoEngage,
    realisticSchedule:
      parsed.realisticSchedule ?? currentConfig.realisticSchedule ?? false,
    timezoneOffsetMinutes:
      parsed.timezoneOffsetMinutes ?? currentConfig.timezoneOffsetMinutes ?? 360,
    preferredLanguage:
      parsed.preferredLanguage ?? currentConfig.preferredLanguage ?? 'auto',
    replyPace: parsed.replyPace ?? currentConfig.replyPace ?? 'natural',
    allowProactiveInitiative:
      parsed.allowProactiveInitiative ?? currentConfig.allowProactiveInitiative ?? true,
    quietHoursEnabled:
      parsed.quietHoursEnabled ?? currentConfig.quietHoursEnabled ?? false,
    quietHoursStart:
      parsed.quietHoursStart ?? currentConfig.quietHoursStart ?? '01:00',
    quietHoursEnd:
      parsed.quietHoursEnd ?? currentConfig.quietHoursEnd ?? '07:30',
    dailyMessageLimit:
      parsed.dailyMessageLimit ?? currentConfig.dailyMessageLimit ?? 0,
    customRules: parsed.customRules ?? currentConfig.customRules ?? '',
    blockedUserIds: currentConfig.blockedUserIds || [],
  };
  if (parsed.isActive !== undefined) {
    character.onlineStatus = parsed.isActive;
  }
  character.markModified('virtualConfig');
  await character.save();

  const [convCount, sentToday] = await Promise.all([
    Conversation.countDocuments({ 'participants.userId': character._id }),
    getCharacterMessagesSentToday(character),
  ]);

  res.json({
    success: true,
    message: `Updated "${character.fullName}".`,
    data: serializeVirtualCharacter(character, convCount, sentToday),
  });
}

export async function blockVirtualCharacterUser(
  req: AuthenticatedRequest,
  res: Response
) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }
  const parsed = blockCharacterUserSchema.parse(req.body);
  if (!Types.ObjectId.isValid(parsed.userId)) {
    throw new AppError('Invalid target user identifier.', 400, 'INVALID_USER_ID');
  }
  if (id === parsed.userId) {
    throw new AppError('A character cannot block itself.', 400, 'INVALID_TARGET');
  }

  const [character, targetUser] = await Promise.all([
    User.findOne({ _id: id, isVirtualCharacter: true }),
    User.findById(parsed.userId).select('fullName username'),
  ]);
  if (!character) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }
  if (!targetUser) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }

  await Promise.all([
    User.updateOne(
      { _id: character._id, isVirtualCharacter: true },
      { $addToSet: { 'virtualConfig.blockedUserIds': new Types.ObjectId(parsed.userId) } }
    ),
    VirtualPendingReply.updateMany(
      {
        characterId: character._id,
        senderUserId: new Types.ObjectId(parsed.userId),
        status: 'pending',
      },
      { $set: { status: 'cancelled' } }
    ),
  ]);

  const refreshed = await User.findOne({ _id: id, isVirtualCharacter: true }).select(
    '+virtualConfig.apiKey'
  );
  if (!refreshed) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }
  const [convCount, sentToday] = await Promise.all([
    Conversation.countDocuments({ 'participants.userId': refreshed._id }),
    getCharacterMessagesSentToday(refreshed),
  ]);

  res.json({
    success: true,
    message: `${refreshed.fullName} will no longer message ${targetUser.fullName}.`,
    data: serializeVirtualCharacter(refreshed, convCount, sentToday),
  });
}

export async function unblockVirtualCharacterUser(
  req: AuthenticatedRequest,
  res: Response
) {
  const { id, userId } = req.params;
  if (!Types.ObjectId.isValid(id) || !Types.ObjectId.isValid(userId)) {
    throw new AppError('Invalid identifier.', 400, 'INVALID_USER_ID');
  }

  const updated = await User.findOneAndUpdate(
    { _id: id, isVirtualCharacter: true },
    { $pull: { 'virtualConfig.blockedUserIds': new Types.ObjectId(userId) } },
    { returnDocument: 'after' }
  ).select('+virtualConfig.apiKey');

  if (!updated) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  const [convCount, sentToday] = await Promise.all([
    Conversation.countDocuments({ 'participants.userId': updated._id }),
    getCharacterMessagesSentToday(updated),
  ]);

  res.json({
    success: true,
    message: `Removed restriction for ${updated.fullName}.`,
    data: serializeVirtualCharacter(updated, convCount, sentToday),
  });
}

export async function deleteVirtualCharacter(req: AuthenticatedRequest, res: Response) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }
  if (id === req.userId) {
    throw new AppError('Exit this account before deleting it.', 400, 'CANNOT_DELETE_ACTIVE');
  }

  const deleted = await User.findOneAndDelete({ _id: id, isVirtualCharacter: true });
  if (!deleted) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  res.json({
    success: true,
    message: `Deleted virtual character "${deleted.fullName}".`,
  });
}

export async function connectVirtualCharacterToUser(
  req: AuthenticatedRequest,
  res: Response
) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }
  const parsed = connectUserSchema.parse(req.body);
  if (!Types.ObjectId.isValid(parsed.targetUserId)) {
    throw new AppError('Invalid target user identifier.', 400, 'INVALID_USER_ID');
  }

  const result = await initiateVirtualCharacterConnection({
    characterId: id,
    targetUserId: parsed.targetUserId,
    customStarter: parsed.customStarter,
    io: getIO(),
    dispatchMessage: createAndDispatchMessage,
  });

  res.json({
    success: true,
    message: 'Connection initiated with a friendly opening message.',
    data: result,
  });
}

export async function joinVirtualCharacterToCommunity(
  req: AuthenticatedRequest,
  res: Response
) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }
  const parsed = joinCommunitySchema.parse(req.body);
  if (!Types.ObjectId.isValid(parsed.communityId)) {
    throw new AppError('Invalid community identifier.', 400, 'INVALID_COMMUNITY_ID');
  }

  const [character, community] = await Promise.all([
    User.findOne({ _id: id, isVirtualCharacter: true, isVerified: true }),
    Community.findById(parsed.communityId),
  ]);

  if (!character) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }
  if (!community) {
    throw new AppError('Community not found.', 404, 'COMMUNITY_NOT_FOUND');
  }

  const alreadyMember = community.members.some(
    (m) => m.userId.toString() === character._id.toString()
  );
  if (!alreadyMember) {
    community.members.push({
      userId: character._id as Types.ObjectId,
      role: 'member',
      joinedAt: new Date(),
    });
    await community.save();

    await Conversation.updateOne(
      { _id: community.conversationId, 'participants.userId': { $ne: character._id } },
      {
        $push: {
          participants: {
            userId: character._id,
            role: 'member',
            joinedAt: new Date(),
            lastReadAt: new Date(),
          },
        },
      }
    );
  }

  res.json({
    success: true,
    message: `${character.fullName} joined "${community.name}".`,
  });
}

export async function enterVirtualCharacterAccount(
  req: AuthenticatedRequest,
  res: Response
) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }

  const character = await User.findOne({
    _id: id,
    isVirtualCharacter: true,
    isVerified: true,
  });
  if (!character) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  const adminId = req.impersonatedBy || req.userId!;
  const token = signAuthToken(character, { impersonatedBy: adminId });
  setAuthCookie(req, res, token);

  res.json({
    success: true,
    message: `Entered ${character.fullName}'s account.`,
    data: {
      user: serializeUser(character, { impersonatedBy: adminId }),
      token,
    },
  });
}

function serializeLifeState(
  lifeState: Awaited<ReturnType<typeof getOrAdvanceCharacterLifeState>>
) {
  if (!lifeState) return null;
  return {
    localDateKey: lifeState.localDateKey,
    mood: lifeState.mood,
    moodReason: lifeState.moodReason || '',
    currentActivity: lifeState.currentActivity || '',
    currentActivityType: lifeState.currentActivityType || 'relaxing',
    currentAvailability: lifeState.currentAvailability || 'available',
    lastUpdatedBlock: lifeState.lastUpdatedBlock,
    dailyArc: {
      morning: lifeState.dailyArc?.morning || '',
      afternoon: lifeState.dailyArc?.afternoon || '',
      evening: lifeState.dailyArc?.evening || '',
      lateNight: lifeState.dailyArc?.lateNight || '',
    },
  };
}

export async function getVirtualCharacterInsights(
  req: AuthenticatedRequest,
  res: Response
) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }

  const character = await User.findOne({ _id: id, isVirtualCharacter: true }).select(
    '+virtualConfig.apiKey'
  );
  if (!character) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  const [lifeState, memories] = await Promise.all([
    getOrAdvanceCharacterLifeState(character),
    listCharacterMemoriesForAdmin(id),
  ]);

  res.json({
    success: true,
    data: {
      lifeState: serializeLifeState(lifeState),
      memories,
    },
  });
}

export async function refreshVirtualCharacterLife(
  req: AuthenticatedRequest,
  res: Response
) {
  const id = req.params.id;
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError('Invalid character identifier.', 400, 'INVALID_USER_ID');
  }

  const character = await User.findOne({ _id: id, isVirtualCharacter: true }).select(
    '+virtualConfig.apiKey'
  );
  if (!character) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  const lifeState = await regenerateCharacterLifeState(character);

  res.json({
    success: true,
    message: `Refreshed ${character.fullName}'s daily mood & life story.`,
    data: {
      lifeState: serializeLifeState(lifeState),
    },
  });
}

export async function deleteVirtualCharacterMemory(
  req: AuthenticatedRequest,
  res: Response
) {
  const { id, peerUserId } = req.params;
  if (!Types.ObjectId.isValid(id) || !Types.ObjectId.isValid(peerUserId)) {
    throw new AppError('Invalid identifier.', 400, 'INVALID_USER_ID');
  }

  const characterExists = await User.exists({ _id: id, isVirtualCharacter: true });
  if (!characterExists) {
    throw new AppError('Virtual character not found.', 404, 'USER_NOT_FOUND');
  }

  await clearCharacterPeerMemory(id, peerUserId);

  res.json({
    success: true,
    message: 'Cleared personal mini-memory for this user.',
  });
}
