import axios from 'axios';
import type {
  AdminCommunityItem,
  AdminOverviewStats,
  AdminSpaceDetail,
  CallHistoryItem,
  CallSessionSnapshot,
  CallTokenResponse,
  CommunityDetail,
  CommunityMembersResponse,
  CommunitySettings,
  CommunitySummary,
  Conversation,
  Message,
  MessageAttachment,
  MyQrCodeData,
  PushDeviceSubscription,
  SearchResults,
  ServiceStatus,
  SharedMediaResponse,
  User,
  UserNotificationSettings,
  UserPrivacySettings,
  UserSettings,
  VirtualCharacter,
  VirtualCharacterInsights,
  VirtualCharacterLanguage,
  VirtualCharacterLifeState,
  VirtualCharacterReplyPace,
} from '../types';

const AUTH_TOKEN_KEY = 'blinkupz_token';
let memoryAuthToken: string | null = null;

export function getStoredAuthToken(): string | null {
  if (memoryAuthToken) return memoryAuthToken;
  try {
    const token = window.localStorage.getItem(AUTH_TOKEN_KEY);
    if (token) {
      memoryAuthToken = token;
      return token;
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
  return null;
}

export function setStoredAuthToken(token: string): void {
  memoryAuthToken = token;
  try {
    window.localStorage.setItem(AUTH_TOKEN_KEY, token);
  } catch {
    // Fallback to in-memory token only
  }
}

export function clearStoredAuthToken(): void {
  memoryAuthToken = null;
  try {
    window.localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use((config) => {
  const token = getStoredAuthToken();
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      const url = error.config?.url || '';
      const isAuthAttempt =
        url.includes('/auth/login') ||
        url.includes('/auth/register') ||
        url.includes('/auth/verify-otp') ||
        url.includes('/auth/forgot-password') ||
        url.includes('/auth/reset-password');
      if (!isAuthAttempt) {
        clearStoredAuthToken();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('blinkupz:unauthorized'));
        }
      }
    }
    return Promise.reject(error);
  }
);

export interface ApiErrorInfo {
  message: string;
  code?: string;
  status?: number;
  details?: Record<string, unknown>;
}

export function extractApiError(err: unknown): ApiErrorInfo {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as
      | { message?: string; code?: string; details?: Record<string, unknown> }
      | undefined;
    return {
      message: data?.message || err.message || 'Request failed.',
      code: data?.code,
      status: err.response?.status,
      details: data?.details,
    };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: 'An unexpected error occurred.' };
}

export const healthApi = {
  getStatus: async () => {
    const res = await api.get<{
      success: boolean;
      dbConnected: boolean;
      services: ServiceStatus;
    }>('/health');
    return res.data;
  },
};

export const authApi = {
  checkUsername: async (username: string) => {
    const res = await api.get<{ available: boolean; valid: boolean }>(
      '/auth/check-username',
      { params: { username } }
    );
    return res.data;
  },
  register: async (payload: {
    fullName: string;
    email: string;
    phone: string;
    username: string;
    password: string;
  }) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { phone: string; email?: string; username: string; cooldownSeconds: number; expiresAt: string };
    }>('/auth/register', payload);
    return res.data;
  },
  verifyOtp: async (payload: {
    phone: string;
    code: string;
    purpose: 'register' | 'reset_password';
  }) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data?: { user?: User; token?: string; phone?: string; resetToken?: string };
    }>('/auth/verify-otp', payload);
    return res.data;
  },
  resendOtp: async (payload: {
    phone: string;
    purpose: 'register' | 'reset_password';
  }) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { phone?: string; email?: string; cooldownSeconds: number };
    }>('/auth/resend-otp', payload);
    return res.data;
  },
  login: async (payload: { identifier: string; password: string }) => {
    const res = await api.post<{
      success: boolean;
      data: { user: User; token: string };
    }>('/auth/login', payload);
    return res.data;
  },
  forgotPassword: async (phone: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { phone: string; email?: string; cooldownSeconds: number };
    }>('/auth/forgot-password', { phone });
    return res.data;
  },
  resetPassword: async (payload: {
    phone: string;
    resetToken?: string;
    code?: string;
    newPassword: string;
  }) => {
    const res = await api.post<{ success: boolean; message: string }>(
      '/auth/reset-password',
      payload
    );
    return res.data;
  },
  logout: async () => {
    const res = await api.post('/auth/logout');
    return res.data;
  },
  exitImpersonation: async () => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { user: User; token: string };
    }>('/auth/exit-impersonation');
    return res.data;
  },
};

export const userApi = {
  getMe: async () => {
    const res = await api.get<{
      success: boolean;
      data: { user: User; services: ServiceStatus };
    }>('/users/me');
    return res.data.data;
  },
  search: async (q: string) => {
    const res = await api.get<{ success: boolean; data: User[] }>('/users/search', {
      params: { q },
    });
    return res.data.data;
  },
  getById: async (id: string) => {
    const res = await api.get<{ success: boolean; data: User }>(`/users/${id}`);
    return res.data.data;
  },
  getPublicByUsername: async (username: string) => {
    const clean = username.trim().toLowerCase().replace(/^@/, '');
    const res = await api.get<{ success: boolean; data: User }>(
      `/users/public/${encodeURIComponent(clean)}`
    );
    return res.data.data;
  },
  getMyQrCode: async (origin?: string) => {
    const res = await api.get<{ success: boolean; data: MyQrCodeData }>('/users/me/qr', {
      params: origin ? { origin } : undefined,
    });
    return res.data.data;
  },
  updateProfile: async (payload: {
    fullName?: string;
    username?: string;
    bio?: string;
    avatar?: string;
    settings?: Partial<UserSettings>;
  }) => {
    const res = await api.patch<{ success: boolean; data: User; message: string }>(
      '/users/profile',
      payload
    );
    return res.data;
  },
  updatePrivacy: async (payload: Partial<UserPrivacySettings>) => {
    const res = await api.patch<{ success: boolean; data: User; message: string }>(
      '/users/privacy',
      payload
    );
    return res.data;
  },
  updateNotifications: async (payload: Partial<UserNotificationSettings>) => {
    const res = await api.patch<{ success: boolean; data: User; message: string }>(
      '/users/notifications',
      payload
    );
    return res.data;
  },
  getBlockedUsers: async () => {
    const res = await api.get<{ success: boolean; data: User[] }>('/users/blocked');
    return res.data.data;
  },
  blockUser: async (userId: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { user: User | null; blockedUser: User };
    }>(`/users/block/${encodeURIComponent(userId)}`);
    return res.data;
  },
  unblockUser: async (userId: string) => {
    const res = await api.delete<{
      success: boolean;
      message: string;
      data: { user: User | null };
    }>(`/users/block/${encodeURIComponent(userId)}`);
    return res.data;
  },
};

export const pushApi = {
  getVapidPublicKey: async () => {
    const res = await api.get<{
      success: boolean;
      data: { publicKey: string };
    }>('/push/vapid-public-key');
    return res.data.data.publicKey;
  },
  listSubscriptions: async () => {
    const res = await api.get<{
      success: boolean;
      data: PushDeviceSubscription[];
    }>('/push/subscriptions');
    return res.data.data;
  },
  subscribe: async (payload: {
    subscription: {
      endpoint: string;
      expirationTime?: number | null;
      keys: { p256dh: string; auth: string };
    };
    deviceId: string;
    deviceLabel: string;
    enablePreference?: boolean;
  }) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: {
        subscription: PushDeviceSubscription;
        subscriptions: PushDeviceSubscription[];
        user?: User;
      };
    }>('/push/subscribe', payload);
    return res.data;
  },
  unsubscribe: async (payload: {
    endpoint?: string;
    deviceId?: string;
    disablePreference?: boolean;
  }) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: {
        removedCount: number;
        subscriptions: PushDeviceSubscription[];
        user?: User;
      };
    }>('/push/unsubscribe', payload);
    return res.data;
  },
  removeSubscriptionById: async (subscriptionId: string) => {
    const res = await api.delete<{
      success: boolean;
      message: string;
      data: PushDeviceSubscription[];
    }>(`/push/subscriptions/${encodeURIComponent(subscriptionId)}`);
    return res.data;
  },
  updatePreferences: async (payload: Partial<UserNotificationSettings>) => {
    const res = await api.patch<{
      success: boolean;
      message: string;
      data: User;
    }>('/push/preferences', payload);
    return res.data;
  },
};

export const conversationApi = {
  list: async (filter: 'all' | 'unread' | 'groups' | 'archived' = 'all') => {
    const res = await api.get<{ success: boolean; data: Conversation[] }>(
      '/conversations',
      { params: { filter } }
    );
    return res.data.data;
  },
  create: async (payload: {
    type: 'direct' | 'group';
    participantIds: string[];
    name?: string;
    avatar?: string;
  }) => {
    const res = await api.post<{ success: boolean; data: Conversation }>(
      '/conversations',
      payload
    );
    return res.data.data;
  },
  getById: async (id: string) => {
    const res = await api.get<{ success: boolean; data: Conversation }>(
      `/conversations/${id}`
    );
    return res.data.data;
  },
  updateMeta: async (
    id: string,
    action:
      | 'pin'
      | 'unpin'
      | 'mute'
      | 'unmute'
      | 'archive'
      | 'unarchive'
      | 'read'
      | 'pinMessage'
      | 'unpinMessage',
    pinnedMessageId?: string
  ) => {
    const res = await api.patch<{ success: boolean; data: Conversation }>(
      `/conversations/${id}`,
      { action, pinnedMessageId }
    );
    return res.data.data;
  },
  markAllRead: async () => {
    const res = await api.post('/conversations/mark-all-read');
    return res.data;
  },
  getSharedMedia: async (
    id: string,
    params: {
      tab: 'media' | 'files' | 'links';
      q?: string;
      subType?: string;
    }
  ) => {
    const res = await api.get<{ success: boolean; data: SharedMediaResponse }>(
      `/conversations/${id}/shared-media`,
      { params }
    );
    return res.data.data;
  },
  delete: async (id: string) => {
    const res = await api.delete(`/conversations/${id}`);
    return res.data;
  },
};

export const messageApi = {
  list: async (
    conversationId: string,
    cursorOrOptions?:
      | string
      | { cursor?: string | null; before?: string | null; limit?: number }
  ) => {
    const opts =
      typeof cursorOrOptions === 'string'
        ? { cursor: cursorOrOptions }
        : cursorOrOptions || {};
    const limit = opts.limit ?? 20;
    const params: Record<string, string | number> = { limit };
    if (opts.cursor) {
      params.cursor = opts.cursor;
    } else if (opts.before) {
      params.before = opts.before;
    }

    const res = await api.get<{
      success: boolean;
      data: { messages: Message[]; hasMore: boolean; nextCursor: string | null };
    }>(`/messages/${conversationId}`, { params });
    return res.data.data;
  },
  getAround: async (conversationId: string, messageId: string) => {
    const res = await api.get<{
      success: boolean;
      data: {
        messages: Message[];
        hasMore: boolean;
        hasNewer?: boolean;
        nextCursor?: string | null;
      };
    }>(`/messages/${conversationId}/around/${messageId}`);
    return res.data.data;
  },
  send: async (payload: {
    conversationId: string;
    clientMessageId?: string;
    content?: string;
    messageType?: 'text' | 'image' | 'video' | 'document' | 'voice';
    attachments?: MessageAttachment[];
    replyTo?: string | null;
    forwardedFrom?: { messageId: string; senderName: string } | null;
  }) => {
    const res = await api.post<{ success: boolean; data: Message }>('/messages', payload);
    return res.data.data;
  },
  edit: async (
    id: string,
    content: string,
    attachmentCaptions?: Array<{ index: number; caption: string }>
  ) => {
    const res = await api.patch<{ success: boolean; data: Message }>(
      `/messages/${id}`,
      { content, ...(attachmentCaptions ? { attachmentCaptions } : {}) }
    );
    return res.data.data;
  },
  delete: async (id: string, scope: 'everyone' | 'me' = 'everyone') => {
    const res = await api.delete(`/messages/${id}`, { params: { scope } });
    return res.data;
  },
  toggleReaction: async (id: string, emoji: string) => {
    const res = await api.post<{
      success: boolean;
      data: { messageId: string; reactions: Array<{ emoji: string; userIds: string[] }> };
    }>(`/messages/${id}/reactions`, { emoji });
    return res.data.data;
  },
};

export const communityApi = {
  list: async (tab: 'joined' | 'discover' = 'joined', q = '') => {
    const res = await api.get<{ success: boolean; data: CommunitySummary[] }>(
      '/communities',
      { params: { tab, q } }
    );
    return res.data.data;
  },
  create: async (payload: {
    name: string;
    description?: string;
    image?: string;
    privacy: 'public' | 'private';
  }) => {
    const res = await api.post<{ success: boolean; data: CommunitySummary }>(
      '/communities',
      payload
    );
    return res.data.data;
  },
  getById: async (id: string) => {
    const res = await api.get<{ success: boolean; data: CommunityDetail }>(
      `/communities/${id}`
    );
    return res.data.data;
  },
  listMembers: async (
    id: string,
    params: { q?: string; role?: 'all' | 'admins' | 'moderators' | 'members' } = {}
  ) => {
    const res = await api.get<{ success: boolean; data: CommunityMembersResponse }>(
      `/communities/${id}/members`,
      { params }
    );
    return res.data.data;
  },
  inviteMembers: async (id: string, userIds: string[]) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { addedCount: number };
    }>(`/communities/${id}/invite`, { userIds });
    return res.data;
  },
  join: async (id: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: CommunitySummary;
    }>(`/communities/${id}/join`);
    return res.data;
  },
  cancelJoinRequest: async (id: string) => {
    const res = await api.delete<{
      success: boolean;
      message: string;
      data: CommunitySummary;
    }>(`/communities/${id}/join-request`);
    return res.data;
  },
  leave: async (id: string) => {
    const res = await api.post<{ success: boolean; message: string }>(
      `/communities/${id}/leave`
    );
    return res.data;
  },
  handleRequest: async (
    communityId: string,
    targetUserId: string,
    decision: 'approve' | 'reject'
  ) => {
    const res = await api.post<{ success: boolean; message: string }>(
      `/communities/${communityId}/requests`,
      {
        targetUserId,
        decision,
      }
    );
    return res.data;
  },
  updateRole: async (
    communityId: string,
    memberId: string,
    role: 'admin' | 'moderator' | 'member'
  ) => {
    const res = await api.patch<{ success: boolean; message: string }>(
      `/communities/${communityId}/members/${memberId}`,
      { role }
    );
    return res.data;
  },
  removeMember: async (communityId: string, memberId: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/communities/${communityId}/members/${memberId}`
    );
    return res.data;
  },
  updateSettings: async (
    communityId: string,
    payload: {
      name?: string;
      description?: string;
      image?: string;
      privacy?: 'public' | 'private';
      settings?: Partial<CommunitySettings>;
    }
  ) => {
    const res = await api.patch<{
      success: boolean;
      message: string;
      data: CommunitySummary;
    }>(`/communities/${communityId}/settings`, payload);
    return res.data;
  },
  transferOwnership: async (communityId: string, newOwnerId: string) => {
    const res = await api.post<{ success: boolean; message: string }>(
      `/communities/${communityId}/transfer-ownership`,
      { newOwnerId }
    );
    return res.data;
  },
  delete: async (communityId: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/communities/${communityId}`
    );
    return res.data;
  },
};

export const callApi = {
  getToken: async (callId: string) => {
    const res = await api.post<{ success: boolean; data: CallTokenResponse }>(
      '/calls/token',
      { callId }
    );
    return res.data.data;
  },
  getActive: async () => {
    const res = await api.get<{
      success: boolean;
      data: CallSessionSnapshot | null;
    }>('/calls/active');
    return res.data.data;
  },
  getCall: async (callId: string) => {
    const res = await api.get<{
      success: boolean;
      data: {
        session: CallSessionSnapshot;
        canAccept: boolean;
        isExpired: boolean;
      };
    }>(`/calls/${encodeURIComponent(callId)}`);
    return res.data.data;
  },
  accept: async (callId: string) => {
    const res = await api.post<{
      success: boolean;
      data: CallSessionSnapshot;
    }>(`/calls/${encodeURIComponent(callId)}/accept`);
    return res.data.data;
  },
  decline: async (callId: string, reason = 'Call declined') => {
    const res = await api.post<{
      success: boolean;
      data: CallSessionSnapshot;
    }>(`/calls/${encodeURIComponent(callId)}/decline`, { reason });
    return res.data.data;
  },
  listHistory: async (filter: 'all' | 'missed' = 'all', q = '') => {
    const res = await api.get<{ success: boolean; data: CallHistoryItem[] }>(
      '/calls/history',
      { params: { filter, q } }
    );
    return res.data.data;
  },
  deleteEntry: async (id: string) => {
    const res = await api.delete(`/calls/${id}`);
    return res.data;
  },
};

export const searchApi = {
  global: async (q: string, filter: 'all' | 'messages' | 'people' | 'groups' = 'all') => {
    const res = await api.get<{ success: boolean; data: SearchResults }>('/search', {
      params: { q, filter },
    });
    return res.data.data;
  },
};

export const mediaApi = {
  upload: async (
    file: File | Blob,
    folder = 'attachments',
    onProgress?: (percent: number) => void,
    fileName?: string
  ): Promise<MessageAttachment> => {
    const form = new FormData();
    if (file instanceof File) {
      form.append('file', file);
    } else {
      form.append('file', file, fileName || 'voice-message.webm');
    }
    form.append('folder', folder);

    const res = await api.post<{ success: boolean; data: MessageAttachment }>(
      '/media/upload',
      form,
      {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (evt) => {
          if (evt.total && onProgress) {
            onProgress(Math.round((evt.loaded * 100) / evt.total));
          }
        },
      }
    );
    return res.data.data;
  },
  fetchAttachmentBlobUrl: async (
    messageId: string,
    attachmentIndex: number
  ): Promise<string> => {
    const res = await api.get<Blob>(
      `/media/download/${encodeURIComponent(messageId)}/${attachmentIndex}`,
      { params: { inline: 1 }, responseType: 'blob' }
    );
    return URL.createObjectURL(res.data);
  },
  fetchAttachmentText: async (
    messageId: string,
    attachmentIndex: number,
    maxBytes = 65536
  ): Promise<{ text: string; truncated: boolean }> => {
    const res = await api.get<Blob>(
      `/media/download/${encodeURIComponent(messageId)}/${attachmentIndex}`,
      { params: { inline: 1 }, responseType: 'blob' }
    );
    const truncated = res.data.size > maxBytes;
    const slice = truncated ? res.data.slice(0, maxBytes) : res.data;
    const text = await slice.text();
    return { text, truncated };
  },
  downloadAttachment: async (
    messageId: string,
    attachmentIndex: number,
    fileName: string
  ): Promise<void> => {
    const res = await api.get<Blob>(
      `/media/download/${encodeURIComponent(messageId)}/${attachmentIndex}`,
      { responseType: 'blob' }
    );
    const blobUrl = URL.createObjectURL(res.data);
    try {
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = fileName || 'download';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    }
  },
};

export const adminApi = {
  getOverview: async () => {
    const res = await api.get<{
      success: boolean;
      data: { stats: AdminOverviewStats };
    }>('/admin/overview');
    return res.data.data;
  },
  listUsers: async (q = '', type: 'all' | 'users' | 'admins' | 'characters' = 'all') => {
    const params: Record<string, string> = {};
    if (q) params.q = q;
    if (type !== 'all') params.type = type;
    const res = await api.get<{ success: boolean; data: User[] }>('/admin/users', {
      params: Object.keys(params).length > 0 ? params : undefined,
    });
    return res.data.data;
  },
  enterUserAccount: async (id: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { user: User; token: string };
    }>(`/admin/users/${encodeURIComponent(id)}/enter`);
    return res.data;
  },
  updateUser: async (
    id: string,
    payload: { role?: 'user' | 'admin'; isVerified?: boolean }
  ) => {
    const res = await api.patch<{
      success: boolean;
      message: string;
      data: User;
    }>(`/admin/users/${encodeURIComponent(id)}`, payload);
    return res.data;
  },
  deleteUser: async (id: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/admin/users/${encodeURIComponent(id)}`
    );
    return res.data;
  },
  listCommunities: async (q = '') => {
    const res = await api.get<{
      success: boolean;
      data: AdminCommunityItem[];
    }>('/admin/communities', { params: q ? { q } : undefined });
    return res.data.data;
  },
  getCommunityDetail: async (id: string) => {
    const res = await api.get<{
      success: boolean;
      data: AdminSpaceDetail;
    }>(`/admin/communities/${encodeURIComponent(id)}`);
    return res.data.data;
  },
  deleteCommunity: async (id: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/admin/communities/${encodeURIComponent(id)}`
    );
    return res.data;
  },
  listGroups: async (q = '') => {
    const res = await api.get<{
      success: boolean;
      data: AdminCommunityItem[];
    }>('/admin/groups', { params: q ? { q } : undefined });
    return res.data.data;
  },
  getGroupDetail: async (id: string) => {
    const res = await api.get<{
      success: boolean;
      data: AdminSpaceDetail;
    }>(`/admin/groups/${encodeURIComponent(id)}`);
    return res.data.data;
  },
  deleteGroup: async (id: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/admin/groups/${encodeURIComponent(id)}`
    );
    return res.data;
  },
  listSpaceMessages: async (
    conversationId: string,
    opts?: { cursor?: string | null; limit?: number }
  ) => {
    const params: Record<string, string | number> = { limit: opts?.limit ?? 30 };
    if (opts?.cursor) params.cursor = opts.cursor;
    const res = await api.get<{
      success: boolean;
      data: {
        conversationId: string;
        conversationType: 'community' | 'group';
        conversationName: string;
        messages: Message[];
        hasMore: boolean;
        nextCursor: string | null;
      };
    }>(`/admin/conversations/${encodeURIComponent(conversationId)}/messages`, {
      params,
    });
    return res.data.data;
  },
  listVirtualCharacters: async () => {
    const res = await api.get<{
      success: boolean;
      data: VirtualCharacter[];
    }>('/admin/virtual-characters');
    return res.data.data;
  },
  createVirtualCharacter: async (payload: {
    fullName: string;
    username?: string;
    bio?: string;
    avatar?: string;
    personality: string;
    apiKey?: string;
    autoEngage?: boolean;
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
  }) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: VirtualCharacter;
    }>('/admin/virtual-characters', payload);
    return res.data;
  },
  updateVirtualCharacter: async (
    id: string,
    payload: {
      fullName?: string;
      username?: string;
      bio?: string;
      avatar?: string;
      personality?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      isActive?: boolean;
      autoEngage?: boolean;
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
    }
  ) => {
    const res = await api.patch<{
      success: boolean;
      message: string;
      data: VirtualCharacter;
    }>(`/admin/virtual-characters/${encodeURIComponent(id)}`, payload);
    return res.data;
  },
  blockVirtualCharacterUser: async (id: string, userId: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: VirtualCharacter;
    }>(`/admin/virtual-characters/${encodeURIComponent(id)}/block-user`, { userId });
    return res.data;
  },
  unblockVirtualCharacterUser: async (id: string, userId: string) => {
    const res = await api.delete<{
      success: boolean;
      message: string;
      data: VirtualCharacter;
    }>(
      `/admin/virtual-characters/${encodeURIComponent(id)}/block-user/${encodeURIComponent(userId)}`
    );
    return res.data;
  },
  deleteVirtualCharacter: async (id: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/admin/virtual-characters/${encodeURIComponent(id)}`
    );
    return res.data;
  },
  connectVirtualCharacterToUser: async (
    id: string,
    payload: { targetUserId: string; customStarter?: string }
  ) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { conversationId: string; messageSent: string };
    }>(`/admin/virtual-characters/${encodeURIComponent(id)}/connect-user`, payload);
    return res.data;
  },
  joinVirtualCharacterToCommunity: async (id: string, communityId: string) => {
    const res = await api.post<{ success: boolean; message: string }>(
      `/admin/virtual-characters/${encodeURIComponent(id)}/join-community`,
      { communityId }
    );
    return res.data;
  },
  enterVirtualCharacterAccount: async (id: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { user: User; token: string };
    }>(`/admin/virtual-characters/${encodeURIComponent(id)}/enter`);
    return res.data;
  },
  getVirtualCharacterInsights: async (id: string) => {
    const res = await api.get<{
      success: boolean;
      data: VirtualCharacterInsights;
    }>(`/admin/virtual-characters/${encodeURIComponent(id)}/insights`);
    return res.data.data;
  },
  refreshVirtualCharacterLife: async (id: string) => {
    const res = await api.post<{
      success: boolean;
      message: string;
      data: { lifeState: VirtualCharacterLifeState | null };
    }>(`/admin/virtual-characters/${encodeURIComponent(id)}/life-refresh`);
    return res.data;
  },
  clearVirtualCharacterMemory: async (id: string, peerUserId: string) => {
    const res = await api.delete<{ success: boolean; message: string }>(
      `/admin/virtual-characters/${encodeURIComponent(id)}/memories/${encodeURIComponent(peerUserId)}`
    );
    return res.data;
  },
};

