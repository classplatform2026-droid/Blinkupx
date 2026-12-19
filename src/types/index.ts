export type PrivacyVisibility = 'everyone' | 'contacts' | 'nobody';
export type NotificationSoundTone = 'chime' | 'ping' | 'pop' | 'soft';

export interface UserPrivacySettings {
  lastSeen: PrivacyVisibility;
  onlineStatus: PrivacyVisibility;
  profilePhoto: PrivacyVisibility;
  about: PrivacyVisibility;
  readReceipts: boolean;
}

export interface UserNotificationSettings {
  pushEnabled: boolean;
  privateMessages: boolean;
  groupMessages: boolean;
  communityMessages: boolean;
  communityActivity: boolean;
  incomingCalls: boolean;
  voiceCallRingtone: boolean;
  videoCallRingtone: boolean;
  soundEnabled: boolean;
  soundTone: NotificationSoundTone;
  messagePreview: boolean;
  vibrationEnabled: boolean;
}

export interface PushDeviceSubscription {
  id: string;
  deviceId: string;
  deviceLabel: string;
  lastUsedAt: string;
  createdAt: string;
}

export interface UserSettings {
  density: 'comfortable' | 'compact';
  enterToSend: boolean;
  readReceipts: boolean;
  typingIndicators: boolean;
  autoDownloadMedia: boolean;
  language: string;
  privacy?: UserPrivacySettings;
  notifications?: UserNotificationSettings;
}

export interface PrivacyStatusFlags {
  lastSeenHidden: boolean;
  onlineHidden: boolean;
  avatarHidden: boolean;
  aboutHidden: boolean;
}

export interface User {
  id: string;
  fullName: string;
  username: string;
  phone?: string;
  email?: string;
  avatar: string;
  bio: string;
  role?: 'user' | 'admin';
  isVirtualCharacter?: boolean;
  impersonatedBy?: string;
  isVerified?: boolean;
  onlineStatus: boolean;
  lastSeen: string | null;
  blockedUsers?: string[];
  isBlockedByMe?: boolean;
  hasBlockedMe?: boolean;
  privacyStatus?: PrivacyStatusFlags;
  settings?: UserSettings;
  createdAt?: string;
}

export interface ServiceStatus {
  database: string;
  cloudinary: boolean;
  webPush?: boolean;
  livekit?: boolean;
  blinkAi?: boolean;
  otpProvider: boolean;
  otpProviderType: string;
  missingOtpVars: string[];
  missingCloudinaryVars: string[];
}

export interface ConversationParticipant {
  userId: string;
  role: 'owner' | 'admin' | 'moderator' | 'member';
  user: User | null;
  lastReadAt: string;
}

export interface Conversation {
  id: string;
  type: 'direct' | 'group' | 'community';
  name: string;
  username: string;
  avatar: string;
  onlineStatus: boolean;
  lastSeen: string | null;
  isBlockedByMe?: boolean;
  hasBlockedMe?: boolean;
  peerPrivacy?: PrivacyStatusFlags | null;
  communityId: string | null;
  participants: ConversationParticipant[];
  lastMessage: {
    messageId: string | null;
    senderId: string | null;
    content: string;
    messageType: string;
    createdAt: string | null;
  } | null;
  pinnedMessage: {
    id: string;
    content: string;
    messageType: string;
    sender?: { fullName?: string };
    mentions?: MessageMention[];
  } | null;
  unreadCount: number;
  isPinned: boolean;
  pinnedAt: string | null;
  isMuted: boolean;
  mutedUntil: string | null;
  isArchived: boolean;
  updatedAt: string;
  createdAt: string;
}

export interface MessageAttachment {
  url: string;
  publicId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  duration?: number;
  caption?: string;
}

export type MentionType = 'user' | 'everyone' | 'ai';

export interface MessageMention {
  type: MentionType;
  userId: string | null;
  username: string;
  fullName?: string;
}

export interface MessageReaction {
  emoji: string;
  userIds: string[];
}

export interface MessageLinkPreview {
  url: string;
  domain: string;
  title: string;
  description: string;
  image: string;
  siteName: string;
}

export type MessageDeliveryStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export type MediaUploadStage =
  | 'preparing'
  | 'uploading'
  | 'processing'
  | 'sent'
  | 'failed';

export interface MediaUploadProgressItem {
  clientItemId: string;
  stage: MediaUploadStage;
  progress: number;
  error?: string | null;
}

export type CallEventStatus =
  | 'completed'
  | 'missed'
  | 'no_answer'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export interface MessageCallEvent {
  callId: string;
  callType: 'voice' | 'video';
  callStatus: CallEventStatus;
  duration: number;
  callerId: string;
  receiverId: string;
  timestamp: string;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  senderType?: 'user' | 'ai';
  clientMessageId?: string | null;
  sender: {
    id: string;
    fullName: string;
    username: string;
    avatar: string;
    isAi?: boolean;
  } | null;
  content: string;
  messageType: 'text' | 'image' | 'video' | 'document' | 'voice' | 'system' | 'call_event';
  attachments: MessageAttachment[];
  links?: MessageLinkPreview[];
  mentions?: MessageMention[];
  replyTo: {
    id: string;
    content: string;
    messageType: string;
    senderName: string;
    mentions?: MessageMention[];
  } | null;
  forwardedFrom: {
    messageId: string;
    senderName: string;
  } | null;
  callEvent?: MessageCallEvent | null;
  aiMeta?: {
    status?: 'completed' | 'failed';
    isError?: boolean;
  };
  reactions: MessageReaction[];
  editedAt: string | null;
  deletedAt: string | null;
  deliveredTo: string[];
  readBy: string[];
  deliveryStatus: MessageDeliveryStatus;
  localQueued?: boolean;
  mediaProgress?: MediaUploadProgressItem[];
  localError?: string | null;
  retryPayload?: {
    content?: string;
    messageType: 'text' | 'image' | 'video' | 'document' | 'voice';
    attachments?: MessageAttachment[];
    replyTo?: string | null;
    duration?: number;
  } | null;
  createdAt: string;
}

export type CommunityRole = 'owner' | 'admin' | 'moderator' | 'member';
export type CommunityInvitePermission = 'owner_only' | 'admins' | 'moderators' | 'all_members';
export type CommunityPinPermission = 'admins' | 'moderators';
export type CommunityPostPermission = 'all_members' | 'moderators_only';

export interface CommunitySettings {
  whoCanInvite: CommunityInvitePermission;
  whoCanPinMessages: CommunityPinPermission;
  whoCanPost: CommunityPostPermission;
}

export interface CommunityPermissions {
  canInvite: boolean;
  canManageRoles: boolean;
  canManageSettings: boolean;
  canManageRequests: boolean;
  canChangePrivacy: boolean;
  canTransferOwnership: boolean;
  canDeleteCommunity: boolean;
}

export interface CommunityMemberEntry {
  role: CommunityRole;
  joinedAt: string;
  user: User;
}

export interface CommunitySummary {
  id: string;
  name: string;
  description: string;
  image: string;
  privacy: 'public' | 'private';
  ownerId: string;
  conversationId: string;
  memberCount: number;
  isMember: boolean;
  myRole: CommunityRole | null;
  isPending: boolean;
  pendingRequestsCount?: number;
  settings?: CommunitySettings;
  createdAt: string;
}

export interface CommunityDetail extends Omit<CommunitySummary, 'conversationId' | 'settings'> {
  conversationId: string | null;
  settings: CommunitySettings | null;
  permissions?: CommunityPermissions;
  members: CommunityMemberEntry[];
  pendingRequests: User[];
}

export interface CommunityMembersResponse {
  communityId: string;
  communityName: string;
  myRole: CommunityRole;
  counts: {
    all: number;
    admins: number;
    moderators: number;
    members: number;
    requests: number;
  };
  permissions: {
    canInvite: boolean;
    canManageRoles: boolean;
    canManageRequests: boolean;
  };
  members: CommunityMemberEntry[];
  pendingRequests: User[];
}

export type CallType = 'voice' | 'video';

export type CallState =
  | 'idle'
  | 'initiating'
  | 'ringing'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'ended'
  | 'rejected'
  | 'missed'
  | 'failed';

export interface CallPeerInfo {
  id: string;
  fullName: string;
  username: string;
  avatar: string;
}

export interface CallSessionSnapshot {
  callId: string;
  roomName: string;
  conversationId: string | null;
  callType: CallType;
  role: 'caller' | 'receiver';
  state: CallState;
  peer: CallPeerInfo;
  startedAt: string;
  expiresAt?: string;
  answeredAt: string | null;
  endedAt: string | null;
  endReason: string;
  recipientOnline?: boolean;
}

export interface CallTokenResponse {
  url: string;
  token: string;
  roomName: string;
  callId: string;
  callType: CallType;
}

export interface CallHistoryItem {
  id: string;
  callId?: string | null;
  roomName?: string;
  conversationId?: string | null;
  callType: 'voice' | 'video';
  direction: 'incoming' | 'outgoing' | 'missed';
  status: 'completed' | 'missed' | 'declined' | 'rejected' | 'cancelled' | 'failed' | 'busy';
  duration: number;
  startedAt?: string | null;
  answeredAt?: string | null;
  endedAt?: string | null;
  endReason?: string;
  createdAt: string;
  contact: User | null;
}

export interface SearchResults {
  messages: Array<{
    id: string;
    conversationId: string;
    conversationName: string;
    conversationType: string;
    content: string;
    senderName: string;
    createdAt: string;
  }>;
  people: User[];
  groups: Array<{
    id: string;
    conversationId: string;
    communityId: string | null;
    name: string;
    avatar: string;
    memberCount: number;
    kind: 'group' | 'community';
  }>;
}

export interface SharedMediaSender {
  id: string;
  fullName: string;
  username: string;
  avatar: string;
}

export interface SharedMediaItem {
  id: string;
  messageId: string;
  attachmentIndex: number;
  kind: 'image' | 'video';
  url: string;
  downloadUrl: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  caption: string;
  sender: SharedMediaSender | null;
  createdAt: string;
}

export interface SharedFileItem {
  id: string;
  messageId: string;
  attachmentIndex: number;
  url: string;
  downloadUrl: string;
  fileName: string;
  fileExtension: string;
  fileSize: number;
  mimeType: string;
  caption: string;
  sender: SharedMediaSender | null;
  createdAt: string;
}

export interface SharedLinkItem {
  id: string;
  messageId: string;
  url: string;
  domain: string;
  title: string;
  description: string;
  image: string;
  siteName: string;
  messageContent: string;
  sender: SharedMediaSender | null;
  createdAt: string;
}

export interface SharedMediaCounts {
  media: number;
  files: number;
  links: number;
}

export interface SharedMediaResponse {
  tab: 'media' | 'files' | 'links';
  counts: SharedMediaCounts;
  items: SharedMediaItem[] | SharedFileItem[] | SharedLinkItem[];
}

export interface MyQrCodeData {
  username: string;
  fullName: string;
  profileUrl: string;
  qrSvg: string;
  qrDataUrl: string;
}

export interface AdminOverviewStats {
  totalUsers: number;
  verifiedUsers: number;
  onlineUsers: number;
  adminCount: number;
  virtualCharacterCount?: number;
  totalCommunities: number;
  totalGroups?: number;
  totalConversations: number;
  totalMessages: number;
}

export interface AdminCommunityItem {
  id: string;
  type?: 'community' | 'group';
  conversationId?: string;
  name: string;
  description: string;
  image?: string;
  privacy: 'public' | 'private';
  memberCount: number;
  pendingCount: number;
  messageCount?: number;
  lastMessage?: {
    content: string;
    messageType: string;
    createdAt: string;
  } | null;
  owner: {
    id: string;
    fullName: string;
    username: string;
  } | null;
  createdAt: string;
}

export interface AdminSpaceMember {
  role: CommunityRole;
  joinedAt: string;
  user: {
    id: string;
    fullName: string;
    username: string;
    avatar: string;
    onlineStatus: boolean;
    isVerified: boolean;
    isVirtualCharacter: boolean;
    accountRole: string;
  };
}

export interface AdminSpaceDetail {
  id: string;
  type: 'community' | 'group';
  conversationId: string;
  name: string;
  description: string;
  image: string;
  privacy: 'public' | 'private';
  memberCount: number;
  messageCount: number;
  pendingCount: number;
  settings: CommunitySettings | null;
  members: AdminSpaceMember[];
  pendingRequests: Array<{
    id: string;
    fullName: string;
    username: string;
    avatar: string;
    onlineStatus: boolean;
    isVerified: boolean;
    isVirtualCharacter: boolean;
  }>;
  createdAt: string;
}

export type VirtualCharacterLanguage = 'auto' | 'banglish' | 'bangla' | 'english';
export type VirtualCharacterReplyPace = 'instant' | 'natural' | 'slow';

export interface VirtualCharacter {
  id: string;
  fullName: string;
  username: string;
  bio: string;
  avatar: string;
  onlineStatus: boolean;
  personality: string;
  isActive: boolean;
  autoEngage: boolean;
  realisticSchedule?: boolean;
  timezoneOffsetMinutes?: number;
  preferredLanguage?: VirtualCharacterLanguage;
  replyPace?: VirtualCharacterReplyPace;
  allowProactiveInitiative?: boolean;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  dailyMessageLimit?: number;
  customRules?: string;
  blockedUserIds?: string[];
  localTimeDisplay?: string;
  localDateDisplay?: string;
  localDayOfWeek?: string;
  utcOffsetLabel?: string;
  isQuietHoursNow?: boolean;
  messagesSentToday?: number;
  hasApiKey: boolean;
  apiKeyMasked: string;
  conversationCount: number;
  createdAt: string;
}

export interface VirtualCharacterLifeState {
  localDateKey: string;
  mood: string;
  moodReason: string;
  currentActivity: string;
  currentActivityType?: string;
  currentAvailability?: string;
  lastUpdatedBlock: string;
  dailyArc: {
    morning: string;
    afternoon: string;
    evening: string;
    lateNight: string;
  };
}

export interface VirtualCharacterMemoryFact {
  fact: string;
  category: string;
  updatedAt: string;
}

export interface VirtualCharacterPeerMemory {
  id: string;
  peerUserId: string;
  peerFullName: string;
  peerUsername: string;
  peerAvatar: string;
  preferredLanguage: 'bangla' | 'banglish' | 'english' | 'mixed';
  nickname: string;
  vibeNote: string;
  interactionCount: number;
  facts: VirtualCharacterMemoryFact[];
  updatedAt: string;
}

export interface VirtualCharacterInsights {
  lifeState: VirtualCharacterLifeState | null;
  memories: VirtualCharacterPeerMemory[];
}


