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
import { createAndDispatchMessage } from '../services/messageService.ts';
import { sanitizeGeminiApiKey } from '../services/ai/geminiProvider.ts';
import {
  getOrAdvanceCharacterLifeState,
  regenerateCharacterLifeState,
} from '../services/virtualCharacterLifeService.ts';
import {
  clearCharacterPeerMemory,
  listCharacterMemoriesForAdmin,
} from '../services/virtualCharacterMemoryService.ts';
import { initiateVirtualCharacterConnection } from '../services/virtualCharacterService.ts';
import { getIO } from '../sockets/index.ts';
import { AppError } from '../utils/errors.ts';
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

function serializeVirtualCharacter(user: IUser, conversationCount = 0) {
  const apiKey = (user.virtualConfig?.apiKey || '').trim();
  return {
    id: user._id.toString(),
    fullName: user.fullName,
    username: user.username,
    bio: user.bio || '',
    avatar: user.avatar || '',
    onlineStatus: Boolean(user.onlineStatus),
    personality: user.virtualConfig?.personality || '',
    isActive: user.virtualConfig?.isActive ?? true,
    autoEngage: user.virtualConfig?.autoEngage ?? true,
    realisticSchedule: user.virtualConfig?.realisticSchedule ?? false,
    timezoneOffsetMinutes: user.virtualConfig?.timezoneOffsetMinutes ?? 360,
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
    totalConversations,
    totalMessages,
  ] = await Promise.all([
    User.countDocuments({}),
    User.countDocuments({ isVerified: true }),
    User.countDocuments({ onlineStatus: true }),
    User.countDocuments({ role: 'admin' }),
    User.countDocuments({ isVirtualCharacter: true }),
    Community.countDocuments({}),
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

export async function listAdminCommunities(_req: AuthenticatedRequest, res: Response) {
  const communities = await Community.find({})
    .populate('ownerId', 'fullName username')
    .sort({ createdAt: -1 })
    .limit(100);

  res.json({
    success: true,
    data: communities.map((c) => {
      const owner = c.ownerId as unknown as {
        _id?: { toString(): string };
        fullName?: string;
        username?: string;
      } | null;
      return {
        id: c._id.toString(),
        name: c.name,
        description: c.description,
        privacy: c.privacy,
        memberCount: c.members.length,
        pendingCount: c.pendingRequests.length,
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

export async function deleteAdminCommunity(req: AuthenticatedRequest, res: Response) {
  const communityId = req.params.id;
  if (!Types.ObjectId.isValid(communityId)) {
    throw new AppError('Invalid community identifier.', 400, 'INVALID_COMMUNITY_ID');
  }

  const community = await Community.findById(communityId);
  if (!community) {
    throw new AppError('Community not found.', 404, 'COMMUNITY_NOT_FOUND');
  }

  await Promise.all([
    Message.deleteMany({ conversationId: community.conversationId }),
    Conversation.deleteOne({ _id: community.conversationId }),
    Community.deleteOne({ _id: community._id }),
  ]);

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

  const convCounts = await Promise.all(
    characters.map((c) =>
      Conversation.countDocuments({ 'participants.userId': c._id })
    )
  );

  res.json({
    success: true,
    data: characters.map((c, idx) => serializeVirtualCharacter(c, convCounts[idx] || 0)),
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
    },
    isVerified: true,
    onlineStatus: true,
    lastSeen: new Date(),
  });

  res.status(201).json({
    success: true,
    message: `Created virtual character "${character.fullName}".`,
    data: serializeVirtualCharacter(character, 0),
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
  };
  if (parsed.isActive !== undefined) {
    character.onlineStatus = parsed.isActive;
  }
  character.markModified('virtualConfig');
  await character.save();

  const convCount = await Conversation.countDocuments({
    'participants.userId': character._id,
  });

  res.json({
    success: true,
    message: `Updated "${character.fullName}".`,
    data: serializeVirtualCharacter(character, convCount),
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
