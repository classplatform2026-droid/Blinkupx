import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  Bell,
  BellOff,
  Images,
  Info,
  Loader2,
  LogOut,
  MoreVertical,
  Pin,
  Search,
  Settings,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { DropdownMenu } from '../../components/DropdownMenu';
import { FormattedMessagePreview } from '../../components/FormattedMessageText';
import { MediaGalleryModal } from '../../components/MediaGalleryModal';
import { MessageBubble } from '../../components/MessageBubble';
import { MessageInput, type OutgoingMessagePayload } from '../../components/MessageInput';
import { Modal } from '../../components/Modal';
import { PrimaryButton } from '../../components/PrimaryButton';
import { SharedMediaPanel } from '../../components/SharedMediaPanel';
import { EmptyState, ErrorState, LoadingState } from '../../components/States';
import {
  ChatTypingBubble,
  TypingDots,
  formatTypingLabel,
  type TypingParticipantInfo,
} from '../../components/TypingIndicator';
import { UserAvatar } from '../../components/UserAvatar';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import { useToast } from '../../context/ToastContext';
import { useOptimisticChatSender } from '../../hooks/useOptimisticChatSender';
import {
  MESSAGE_PAGE_SIZE,
  usePaginatedConversationMessages,
} from '../../hooks/usePaginatedConversationMessages';
import { useQueryClient } from '@tanstack/react-query';
import {
  communityApi,
  conversationApi,
  extractApiError,
  messageApi,
} from '../../services/api';
import type {
  CommunityDetail,
  Conversation,
  Message,
  MessageLinkPreview,
} from '../../types';
import { formatDateSeparator } from '../../utils/formatters';
import {
  getCachedCommunityDetail,
  getCachedConversationById,
  saveCachedCommunityDetail,
  saveCachedConversation,
} from '../../utils/indexedDb';
import {
  CACHE_TIMES,
  queryKeys,
  syncMessageDeleteCaches,
  syncMessageEditCaches,
  syncReactionCaches,
  type ThreadMessagesCacheData,
} from '../../utils/queryClient';

export function GroupChatPage() {
  const { communityId } = useParams<{ communityId: string }>();
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get('highlight');
  const navigate = useNavigate();
  const { user } = useAuth();
  const { socket, typingMap, aiStatusMap } = useSocket();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const userId = user?.id || '';

  const [community, setCommunity] = useState<CommunityDetail | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [editingMessage, setEditingMessage] = useState<Message | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
  const [forwardTargets, setForwardTargets] = useState<Conversation[]>([]);
  const [galleryPreview, setGalleryPreview] = useState<{
    message: Message;
    index: number;
  } | null>(null);

  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sharedMediaOpen, setSharedMediaOpen] = useState(false);
  const [jumpedMessageId, setJumpedMessageId] = useState<string | null>(null);
  const [pendingScrollId, setPendingScrollId] = useState<string | null>(null);

  const convIdForHook = community?.conversationId || '';

  const {
    messages,
    setMessages,
    hasMore,
    setHasMore,
    setNextCursor,
    hasNewerMessages,
    setHasNewerMessages,
    loadingOlder,
    unseenNewCount,
    scrollContainerRef,
    contentWrapperRef,
    bottomRef,
    scrollToBottom,
    checkIsNearBottom,
    handleScroll,
    loadOlder,
    hydrateCachedThread,
    applyServerPage,
    appendRealtimeMessage,
    markInitialScrollPending,
  } = usePaginatedConversationMessages({
    conversationId: convIdForHook,
    userId,
    highlightId,
    onError: (msg) => showToast(msg, 'error'),
  });

  const {
    sendOutgoingMessage,
    retryFailedMessage,
    dismissFailedMessage,
    scheduleCleanupLocalResources,
  } = useOptimisticChatSender({
    conversationId: convIdForHook,
    conversation,
    user,
    socket,
    hasNewerMessages,
    setHasNewerMessages,
    setMessages,
    setHasMore,
    setNextCursor,
    onScrollToBottom: () => scrollToBottom('smooth'),
  });

  const socketRef = useRef(socket);
  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  useEffect(() => {
    if (!socket || !convIdForHook) return;
    socket.emit('group:join', { conversationId: convIdForHook });
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      socket.emit('message:read', { conversationId: convIdForHook });
    }
  }, [socket, convIdForHook]);

  const loadGroupChat = useCallback(async (forceRefresh = false) => {
    if (!communityId) return;
    const shouldForce = forceRefresh === true;
    setError(null);
    let hydrated = false;
    let skipMessagesFetch = false;
    let hydratedIds = new Set<string>();
    let knownConvId = '';

    if (userId && !highlightId) {
      const memComm = qc.getQueryData<CommunityDetail>(
        queryKeys.community(userId, communityId)
      );
      const idbComm = memComm || (await getCachedCommunityDetail(userId, communityId));
      if (idbComm) {
        setCommunity(idbComm);
        if (idbComm.isMember && idbComm.conversationId) {
          const cid = idbComm.conversationId;
          knownConvId = cid;
          const memConv = qc.getQueryData<Conversation>(
            queryKeys.conversation(userId, cid)
          );
          if (memConv) {
            setConversation(memConv);
            hydrated = true;
            setLoading(false);
          }
          const [idbConv, cacheRes] = await Promise.all([
            memConv ? Promise.resolve(memConv) : getCachedConversationById(userId, cid),
            hydrateCachedThread(memConv?.lastMessage?.messageId),
          ]);
          if (idbConv && !memConv) {
            setConversation(idbConv);
            hydrated = true;
            setLoading(false);
          }
          if (cacheRes.hydrated) {
            hydrated = true;
            hydratedIds = cacheRes.hydratedIds;
            setLoading(false);
          }
          skipMessagesFetch = cacheRes.skipNetworkFetch && Boolean(idbConv);
        } else {
          hydrated = true;
          setLoading(false);
        }
      }
    }

    if (!hydrated) {
      setLoading(true);
    }

    try {
      const isOffline =
        typeof navigator !== 'undefined' && navigator.onLine === false;

      const fetchGroupMessages = async (cid: string) => {
        if (highlightId) {
          return messageApi
            .getAround(cid, highlightId)
            .catch(() => messageApi.list(cid, { limit: MESSAGE_PAGE_SIZE }));
        }
        const cachedQuery = await qc.fetchQuery<ThreadMessagesCacheData>({
          queryKey: queryKeys.messages(userId || 'anon', cid),
          staleTime: 2_000,
          queryFn: async () => {
            const data = await messageApi.list(cid, { limit: MESSAGE_PAGE_SIZE });
            return {
              messages: data.messages,
              hasMore: data.hasMore,
              nextCursor: data.nextCursor ?? null,
              hasNewer: false,
              fetchedAt: Date.now(),
            };
          },
        });
        return {
          messages: cachedQuery.messages,
          hasMore: cachedQuery.hasMore,
          nextCursor: cachedQuery.nextCursor,
          hasNewer: Boolean(cachedQuery.hasNewer),
        };
      };

      const canPreloadWithKnownConv = Boolean(knownConvId);
      const eagerMsgAllowed = !isOffline && (!skipMessagesFetch || Boolean(highlightId));

      const communityKey = queryKeys.community(userId || 'anon', communityId);
      if (shouldForce) {
        await Promise.all([
          qc.invalidateQueries({ queryKey: communityKey }),
          knownConvId
            ? qc.invalidateQueries({
                queryKey: queryKeys.conversation(userId || 'anon', knownConvId),
              })
            : Promise.resolve(),
        ]);
      }

      const [commData, preloadedConv, preloadedMsgs] = await Promise.all([
        qc.fetchQuery({
          queryKey: communityKey,
          staleTime: CACHE_TIMES.communityDetail.staleTime,
          queryFn: () => communityApi.getById(communityId),
        }),
        canPreloadWithKnownConv
          ? qc.fetchQuery({
              queryKey: queryKeys.conversation(userId || 'anon', knownConvId),
              staleTime: CACHE_TIMES.conversationDetail.staleTime,
              queryFn: () => conversationApi.getById(knownConvId),
            })
          : Promise.resolve(null),
        canPreloadWithKnownConv && eagerMsgAllowed
          ? fetchGroupMessages(knownConvId)
          : Promise.resolve(null),
      ]);

      setCommunity(commData);
      if (userId) {
        void saveCachedCommunityDetail(userId, commData);
      }

      if (commData.isMember && commData.conversationId) {
        const cid = commData.conversationId;
        const needFreshConv = !preloadedConv || cid !== knownConvId;
        const needFreshMsgs =
          !isOffline &&
          ((!preloadedMsgs && (!skipMessagesFetch || Boolean(highlightId))) ||
            cid !== knownConvId);

        const [convData, msgData] = await Promise.all([
          needFreshConv
            ? qc.fetchQuery({
                queryKey: queryKeys.conversation(userId || 'anon', cid),
                staleTime: CACHE_TIMES.conversationDetail.staleTime,
                queryFn: () => conversationApi.getById(cid),
              })
            : Promise.resolve(preloadedConv!),
          needFreshMsgs ? fetchGroupMessages(cid) : Promise.resolve(preloadedMsgs),
        ]);

        setConversation(convData);
        if (userId) {
          void saveCachedConversation(userId, convData);
        }

        if (msgData) {
          await applyServerPage(msgData, { isHighlightView: Boolean(highlightId) });
        } else {
          const convHasNewerLastMsg = Boolean(
            !isOffline &&
              convData.lastMessage?.messageId &&
              !hydratedIds.has(convData.lastMessage.messageId)
          );
          if (convHasNewerLastMsg) {
            const latestMsgs = await messageApi.list(cid, { limit: MESSAGE_PAGE_SIZE });
            await applyServerPage(latestMsgs, { isHighlightView: false });
          }
        }

        if (highlightId) {
          setPendingScrollId(highlightId);
          setJumpedMessageId(highlightId);
        }

        socketRef.current?.emit('group:join', { conversationId: cid });
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          socketRef.current?.emit('message:read', { conversationId: cid });
        }
      }
    } catch (err) {
      if (!hydrated) {
        setError(extractApiError(err).message);
      }
    } finally {
      setLoading(false);
    }
  }, [communityId, highlightId, userId, qc, hydrateCachedThread, applyServerPage]);

  useEffect(() => {
    void loadGroupChat();
  }, [loadGroupChat]);

  useEffect(() => {
    if (loading) return;
    if (pendingScrollId) {
      const el = document.getElementById(`msg-${pendingScrollId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setPendingScrollId(null);
      }
    }
  }, [loading, messages, pendingScrollId]);

  const convId = community?.conversationId || '';

  const emitReadIfVisible = useCallback(() => {
    if (!socket || !convId) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return;
    }
    socket.emit('message:read', { conversationId: convId });
  }, [socket, convId]);

  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        emitReadIfVisible();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [emitReadIfVisible]);

  useEffect(() => {
    if (!socket || !convId) return;

    const onNewMessage = (msg: Message) => {
      if (msg.conversationId !== convId) return;
      scheduleCleanupLocalResources(msg.clientMessageId, false);
      appendRealtimeMessage(msg);
      if (msg.senderId !== user?.id) {
        emitReadIfVisible();
      }
    };

    const onEditMessage = (updated: Message) => {
      if (updated.conversationId !== convId) return;
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    };

    const onMessageLinks = (payload: {
      id: string;
      conversationId: string;
      links: MessageLinkPreview[];
    }) => {
      if (payload.conversationId !== convId) return;
      setMessages((prev) =>
        prev.map((m) => (m.id === payload.id ? { ...m, links: payload.links } : m))
      );
    };

    const onDeleteMessage = (payload: {
      id: string;
      conversationId: string;
      deletedAt: string;
    }) => {
      if (payload.conversationId !== convId) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.id
            ? {
                ...m,
                deletedAt: payload.deletedAt,
                content: 'This message was deleted',
                attachments: [],
                reactions: [],
                mentions: [],
              }
            : m
        )
      );
    };

    const onDelivered = (payload: {
      conversationId: string;
      messageIds: string[];
      userId?: string;
    }) => {
      if (payload.conversationId !== convId) return;
      const idSet = new Set(payload.messageIds);
      setMessages((prev) =>
        prev.map((m) => {
          if (!idSet.has(m.id)) return m;
          const nextDeliveredTo =
            payload.userId && !m.deliveredTo.includes(payload.userId)
              ? [...m.deliveredTo, payload.userId]
              : m.deliveredTo;
          return {
            ...m,
            deliveredTo: nextDeliveredTo,
            deliveryStatus: m.deliveryStatus === 'sent' ? 'delivered' : m.deliveryStatus,
          };
        })
      );
    };

    const onRead = (payload: {
      conversationId: string;
      messageIds: string[];
      userId: string;
    }) => {
      if (payload.conversationId !== convId) return;
      const idSet = new Set(payload.messageIds);
      setMessages((prev) =>
        prev.map((m) =>
          idSet.has(m.id)
            ? {
                ...m,
                deliveryStatus: 'read',
                deliveredTo: m.deliveredTo.includes(payload.userId)
                  ? m.deliveredTo
                  : [...m.deliveredTo, payload.userId],
                readBy: m.readBy.includes(payload.userId)
                  ? m.readBy
                  : [...m.readBy, payload.userId],
              }
            : m
        )
      );
    };

    const onReaction = (payload: {
      messageId: string;
      conversationId: string;
      reactions: Array<{ emoji: string; userIds: string[] }>;
    }) => {
      if (payload.conversationId !== convId) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.messageId ? { ...m, reactions: payload.reactions } : m
        )
      );
    };

    const onConvUpdated = (payload: {
      conversationId: string;
      pinnedMessage?: Conversation['pinnedMessage'];
    }) => {
      if (payload.conversationId !== convId) return;
      setConversation((prev) =>
        prev ? { ...prev, pinnedMessage: payload.pinnedMessage || null } : prev
      );
    };

    const onMemberChange = () => {
      void loadGroupChat(true);
    };

    const onCommunityUpdated = (payload: { communityId?: string }) => {
      if (payload?.communityId === communityId) {
        void loadGroupChat(true);
      }
    };

    const onCommunityDeleted = (payload: { communityId?: string }) => {
      if (payload?.communityId === communityId) {
        navigate('/community', { replace: true });
      }
    };

    socket.on('message:new', onNewMessage);
    socket.on('message:edit', onEditMessage);
    socket.on('message:links', onMessageLinks);
    socket.on('message:delete', onDeleteMessage);
    socket.on('message:delivered', onDelivered);
    socket.on('message:read', onRead);
    socket.on('reaction:add', onReaction);
    socket.on('reaction:remove', onReaction);
    socket.on('conversation:updated', onConvUpdated);
    socket.on('group:join', onMemberChange);
    socket.on('group:leave', onMemberChange);
    socket.on('community:updated', onCommunityUpdated);
    socket.on('community:deleted', onCommunityDeleted);
    socket.on('community:removed', onCommunityDeleted);

    return () => {
      socket.off('message:new', onNewMessage);
      socket.off('message:edit', onEditMessage);
      socket.off('message:links', onMessageLinks);
      socket.off('message:delete', onDeleteMessage);
      socket.off('message:delivered', onDelivered);
      socket.off('message:read', onRead);
      socket.off('reaction:add', onReaction);
      socket.off('reaction:remove', onReaction);
      socket.off('conversation:updated', onConvUpdated);
      socket.off('group:join', onMemberChange);
      socket.off('group:leave', onMemberChange);
      socket.off('community:updated', onCommunityUpdated);
      socket.off('community:deleted', onCommunityDeleted);
      socket.off('community:removed', onCommunityDeleted);
    };
  }, [
    socket,
    convId,
    user?.id,
    loadGroupChat,
    communityId,
    navigate,
    scheduleCleanupLocalResources,
    appendRealtimeMessage,
    emitReadIfVisible,
    setMessages,
  ]);

  const handleLeaveCommunity = async () => {
    if (!community) return;
    try {
      await communityApi.leave(community.id);
      socket?.emit('group:leave', { conversationId: convId });
      showToast(`Left ${community.name}.`, 'info');
      navigate('/community', { replace: true });
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    }
  };

  const handleJumpToMessage = async (messageId: string) => {
    if (!convId) return;
    if (window.innerWidth < 1024) {
      setSharedMediaOpen(false);
    }
    setSearchOpen(false);
    setSearchQuery('');

    setJumpedMessageId(messageId);
    setTimeout(() => {
      setJumpedMessageId((curr) => (curr === messageId ? null : curr));
    }, 2600);

    if (messages.some((m) => m.id === messageId)) {
      setPendingScrollId(messageId);
      return;
    }

    try {
      const around = await messageApi.getAround(convId, messageId);
      setMessages(around.messages);
      setHasMore(around.hasMore);
      setNextCursor(around.nextCursor ?? null);
      setHasNewerMessages(Boolean(around.hasNewer));
      setPendingScrollId(messageId);
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    }
  };

  const handleSendMessage = (payload: OutgoingMessagePayload) => {
    const replySnapshot = replyingTo;
    setReplyingTo(null);
    sendOutgoingMessage(payload, replySnapshot);
  };

  const handleBackToLatest = async () => {
    if (!convId) return;
    try {
      markInitialScrollPending();
      const latest = await messageApi.list(convId, { limit: MESSAGE_PAGE_SIZE });
      await applyServerPage(latest, { isHighlightView: false });
      requestAnimationFrame(() => {
        scrollToBottom('smooth');
      });
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    }
  };

  const activeTypingCount = convIdForHook ? (typingMap[convIdForHook] || []).length : 0;
  useEffect(() => {
    if (activeTypingCount > 0 && !hasNewerMessages && checkIsNearBottom()) {
      requestAnimationFrame(() => {
        scrollToBottom('smooth');
      });
    }
  }, [activeTypingCount, hasNewerMessages, checkIsNearBottom, scrollToBottom]);

  if (loading) {
    return (
      <div className="flex-1 flex flex-col bg-[#181818]">
        <LoadingState rows={6} />
      </div>
    );
  }

  if (error || !community) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#181818]">
        <ErrorState
          message={error || 'Community not found.'}
          onRetry={loadGroupChat}
        />
      </div>
    );
  }

  if (!community.isMember) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-[#181818] p-6">
        <EmptyState
          icon={<Users className="w-6 h-6" />}
          title={community.name}
          description={
            community.description ||
            'Join this community to participate in real-time group discussions.'
          }
          actionLabel="View Community Details"
          onAction={() => navigate(`/community/${community.id}/details`)}
        />
      </div>
    );
  }

  const roleMap: Record<string, string> = {};
  community.members.forEach((m) => {
    roleMap[m.user.id] = m.role;
  });

  const canModerate = Boolean(
    community.myRole && ['owner', 'admin', 'moderator'].includes(community.myRole)
  );
  const canPin = Boolean(
    community.myRole &&
      (community.settings?.whoCanPinMessages === 'admins'
        ? ['owner', 'admin'].includes(community.myRole)
        : ['owner', 'admin', 'moderator'].includes(community.myRole))
  );
  const canSend =
    community.settings?.whoCanPost !== 'moderators_only' || canModerate;
  const isOwner = community.myRole === 'owner';

  const typingList = typingMap[convId] || [];
  const resolvedTypers: TypingParticipantInfo[] = typingList.map((entry) => {
    const member = community.members.find((m) => m.user.id === entry.userId)?.user;
    const convParticipant = conversation?.participants.find(
      (p) => p.userId === entry.userId
    );
    return {
      userId: entry.userId,
      username: entry.username,
      fullName:
        entry.fullName || member?.fullName || convParticipant?.user?.fullName,
      avatar:
        member?.avatar || convParticipant?.user?.avatar || undefined,
    };
  });
  const aiStatus = convId ? aiStatusMap[convId] : undefined;
  const filteredMessages = searchQuery.trim()
    ? messages.filter((m) =>
        m.content.toLowerCase().includes(searchQuery.trim().toLowerCase())
      )
    : messages;

  return (
    <div className="flex-1 flex h-full bg-[#181818] overflow-hidden">
      <div className="flex-1 flex flex-col min-w-0 h-full bg-[#181818] overflow-hidden">
      <header className="min-h-[calc(4rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-3 border-b border-[#303030] shrink-0">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => navigate('/community')}
            aria-label="Back to communities"
            className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-[#999999] hover:text-white hover:bg-[#242424] cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => navigate(`/community/${community.id}/details`)}
            className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 text-left cursor-pointer hover:opacity-90 transition-opacity"
          >
            <UserAvatar src={community.image} name={community.name} size="sm" />
            <div className="min-w-0 flex-1">
              <h1 className="text-sm sm:text-base font-semibold text-[#FFFFFF] truncate">
                {community.name}
              </h1>
              <p className="text-xs text-[#999999] font-mono tabular-nums truncate">
                {aiStatus?.status === 'thinking' ? (
                  <span className="inline-flex items-center gap-1.5 text-[#A3E635] font-sans">
                    <TypingDots size="xs" tone="lime" className="shrink-0" />
                    <span>Blink is thinking</span>
                  </span>
                ) : resolvedTypers.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 text-[#22C55E] font-sans">
                    <TypingDots size="xs" tone="accent" className="shrink-0" />
                    <span className="truncate">
                      {formatTypingLabel(resolvedTypers, true)}
                    </span>
                  </span>
                ) : (
                  `${community.memberCount} members · ${community.privacy}`
                )}
              </p>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <DropdownMenu
            trigger={
              <button
                type="button"
                aria-label="More options"
                className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-[#999999] hover:text-white hover:bg-[#242424] cursor-pointer"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            }
            options={[
              {
                label: 'Community details',
                icon: <Info className="w-4 h-4" />,
                onClick: () => navigate(`/community/${community.id}/details`),
              },
              {
                label: 'Members & Roles',
                icon: <Shield className="w-4 h-4" />,
                onClick: () => navigate(`/community/${community.id}/members`),
              },
              ...(community.permissions?.canManageSettings
                ? [
                    {
                      label: 'Community settings',
                      icon: <Settings className="w-4 h-4" />,
                      onClick: () => navigate(`/community/${community.id}/settings`),
                    },
                  ]
                : []),
              {
                label: searchOpen ? 'Close search' : 'Search messages',
                icon: <Search className="w-4 h-4" />,
                onClick: () => {
                  setSearchOpen((p) => !p);
                  setSearchQuery('');
                },
              },
              {
                label: sharedMediaOpen ? 'Close shared media' : 'Shared media',
                icon: <Images className="w-4 h-4" />,
                onClick: () => setSharedMediaOpen((p) => !p),
              },
              ...(convId && conversation
                ? [
                    {
                      label: conversation.isMuted
                        ? 'Unmute notifications'
                        : 'Mute notifications',
                      icon: conversation.isMuted ? (
                        <Bell className="w-4 h-4" />
                      ) : (
                        <BellOff className="w-4 h-4" />
                      ),
                      onClick: async () => {
                        try {
                          const next = await conversationApi.updateMeta(
                            convId,
                            conversation.isMuted ? 'unmute' : 'mute'
                          );
                          setConversation(next);
                          showToast(
                            next.isMuted
                              ? 'Community notifications muted'
                              : 'Community notifications unmuted',
                            'success'
                          );
                        } catch (err) {
                          showToast(extractApiError(err).message, 'error');
                        }
                      },
                    },
                  ]
                : []),
              ...(!isOwner
                ? [
                    {
                      label: 'Leave community',
                      icon: <LogOut className="w-4 h-4" />,
                      danger: true,
                      onClick: () => setLeaveConfirmOpen(true),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </header>

      {searchOpen && (
        <div className="px-4 py-2 border-b border-[#303030] bg-[#202020] flex items-center gap-2 shrink-0">
          <Search className="w-4 h-4 text-[#999999]" />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter messages in this community..."
            className="flex-1 bg-transparent text-sm text-[#FFFFFF] placeholder:text-[#999999] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery('');
            }}
            className="text-[#999999] hover:text-white p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {conversation?.pinnedMessage && (
        <div className="px-4 py-2 border-b border-[#303030] bg-[#202020] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Pin className="w-3.5 h-3.5 text-[#999999] shrink-0" />
            <div className="min-w-0">
              <p className="text-[11px] text-[#999999]">Pinned message</p>
              <p className="text-xs text-[#FFFFFF] truncate">
                {conversation.pinnedMessage.content ? (
                  <FormattedMessagePreview
                    text={conversation.pinnedMessage.content}
                    variant="incoming"
                    mentions={conversation.pinnedMessage.mentions}
                    currentUserId={user?.id}
                  />
                ) : (
                  conversation.pinnedMessage.messageType
                )}
              </p>
            </div>
          </div>
          {canPin && (
            <button
              type="button"
              onClick={async () => {
                const next = await conversationApi.updateMeta(convId, 'unpinMessage');
                setConversation(next);
              }}
              aria-label="Unpin message"
              className="text-[#999999] hover:text-white p-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto overflow-x-hidden py-4 [overflow-anchor:none]"
        >
          <div ref={contentWrapperRef} className="space-y-1">
            {loadingOlder ? (
              <div className="flex items-center justify-center gap-2 py-2.5 text-xs text-[#999999]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Loading older messages...</span>
              </div>
            ) : hasMore ? (
              <div className="flex justify-center pb-2">
                <PrimaryButton
                  variant="secondary"
                  onClick={() => void loadOlder()}
                  className="text-xs min-h-[32px] py-1 px-3"
                >
                  Load older messages
                </PrimaryButton>
              </div>
            ) : filteredMessages.length > 0 && !searchQuery.trim() ? (
              <div className="flex justify-center pb-2.5">
                <span className="text-[11px] text-[#999999] px-3 py-1 rounded-lg bg-[#202020] border border-[#303030]">
                  Beginning of conversation
                </span>
              </div>
            ) : null}

            {filteredMessages.length === 0 ? (
              <EmptyState
                title="No messages yet"
                description="Start the discussion in this community."
              />
            ) : (
              filteredMessages.map((msg, idx) => {
                const prev = idx > 0 ? filteredMessages[idx - 1] : null;
                const showDate =
                  !prev ||
                  new Date(prev.createdAt).toDateString() !==
                    new Date(msg.createdAt).toDateString();

                return (
                  <React.Fragment key={msg.id}>
                    {showDate && (
                      <div className="flex justify-center py-3">
                        <span className="text-[11px] font-mono text-[#999999] px-3 py-1 rounded-lg bg-[#202020] border border-[#303030]">
                          {formatDateSeparator(msg.createdAt)}
                        </span>
                      </div>
                    )}
                    <MessageBubble
                      message={msg}
                      isOwn={msg.senderType !== 'ai' && msg.senderId === user?.id}
                      isGroup
                      senderRole={roleMap[msg.senderId]}
                      canModerate={canModerate}
                      highlighted={jumpedMessageId === msg.id}
                      compact={user?.settings?.density === 'compact'}
                      onReply={(m) => {
                        setEditingMessage(null);
                        setReplyingTo(m);
                      }}
                      onForward={async (m) => {
                        setForwardingMessage(m);
                        const convs = await conversationApi.list('all');
                        setForwardTargets(convs.filter((c) => c.id !== convId));
                      }}
                      onEdit={(m) => {
                        setReplyingTo(null);
                        setEditingMessage(m);
                      }}
                      onDelete={async (m, scope) => {
                        await messageApi.delete(m.id, scope);
                        const deletedAt = new Date().toISOString();
                        if (scope === 'me') {
                          setMessages((prev) => prev.filter((item) => item.id !== m.id));
                        } else {
                          setMessages((prev) =>
                            prev.map((item) =>
                              item.id === m.id
                                ? {
                                    ...item,
                                    deletedAt,
                                    content: 'This message was deleted',
                                    attachments: [],
                                    reactions: [],
                                    mentions: [],
                                  }
                                : item
                            )
                          );
                        }
                        if (userId) {
                          syncMessageDeleteCaches(userId, {
                            id: m.id,
                            conversationId: convId,
                            deletedAt,
                            scope,
                          });
                        }
                        window.dispatchEvent(
                          new CustomEvent('blinkupz:shared-media-refresh', {
                            detail: { conversationId: convId },
                          })
                        );
                      }}
                      onReact={async (m, emoji) => {
                        const res = await messageApi.toggleReaction(m.id, emoji);
                        setMessages((prev) =>
                          prev.map((item) =>
                            item.id === m.id ? { ...item, reactions: res.reactions } : item
                          )
                        );
                        if (userId) {
                          syncReactionCaches(userId, {
                            messageId: m.id,
                            conversationId: convId,
                            reactions: res.reactions,
                          });
                        }
                      }}
                      onPin={
                        canPin
                          ? async (m) => {
                              const next = await conversationApi.updateMeta(
                                convId,
                                'pinMessage',
                                m.id
                              );
                              setConversation(next);
                              showToast('Message pinned.', 'success');
                            }
                          : undefined
                      }
                      onCopy={(text) => {
                        navigator.clipboard?.writeText(text);
                        showToast('Copied to clipboard.', 'info');
                      }}
                      onPreviewMedia={(m, idx) => setGalleryPreview({ message: m, index: idx })}
                      onRetry={retryFailedMessage}
                      onDismissFailed={dismissFailedMessage}
                    />
                  </React.Fragment>
                );
              })
            )}
            {hasNewerMessages && (
              <div className="flex justify-center pt-3">
                <PrimaryButton
                  variant="secondary"
                  onClick={handleBackToLatest}
                  className="text-xs min-h-[36px] py-1.5 px-3.5"
                >
                  Back to latest messages
                </PrimaryButton>
              </div>
            )}
            {aiStatus?.status === 'thinking' && (
              <div className="flex items-start gap-2.5 px-3 sm:px-5 py-1.5">
                <div className="w-8 h-8 rounded-full bg-[#242730] border border-[#3E4554] flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4 text-[#A3E635] animate-pulse" />
                </div>
                <div className="rounded-2xl px-3.5 py-2.5 bg-[#21242B] border border-[#3A404D] text-xs text-[#CCCCCC] inline-flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A3E635]" />
                  <span>Blink is thinking...</span>
                </div>
              </div>
            )}
            {aiStatus?.status === 'failed' && (
              <div className="flex justify-center px-4 py-1.5">
                <span className="text-xs text-[#F87171] bg-[#23191A] border border-[#E5484D]/40 rounded-xl px-3.5 py-2 text-center">
                  {aiStatus.message || "Blink couldn't respond. Please try again."}
                </span>
              </div>
            )}
            {!hasNewerMessages && resolvedTypers.length > 0 && (
              <ChatTypingBubble
                typers={resolvedTypers}
                isGroup
                compact={user?.settings?.density === 'compact'}
              />
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {unseenNewCount > 0 && (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            className="absolute bottom-3 right-4 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#242424] border border-[#303030] text-xs font-medium text-[#FFFFFF] shadow-lg hover:bg-[#303030] transition-colors cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>
              {unseenNewCount} new {unseenNewCount === 1 ? 'message' : 'messages'}
            </span>
          </button>
        )}
      </div>

      {canSend ? (
        <MessageInput
          key={convId}
          conversation={conversation}
          canMentionEveryone={canSend}
          enterToSend={user?.settings?.enterToSend ?? true}
          replyingTo={replyingTo}
          editingMessage={editingMessage}
          onCancelReply={() => setReplyingTo(null)}
          onCancelEdit={() => setEditingMessage(null)}
          onTypingStart={() => socket?.emit('typing:start', { conversationId: convId })}
          onTypingStop={() => socket?.emit('typing:stop', { conversationId: convId })}
          onSendMessage={handleSendMessage}
          onSaveEdit={async (id, content, attachmentCaptions) => {
            const updated = await messageApi.edit(id, content, attachmentCaptions);
            setEditingMessage(null);
            setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
            if (userId) {
              syncMessageEditCaches(userId, updated);
            }
            window.dispatchEvent(
              new CustomEvent('blinkupz:shared-media-refresh', {
                detail: { conversationId: convId },
              })
            );
          }}
        />
      ) : (
        <div className="px-4 py-3.5 border-t border-[#303030] bg-[#202020] text-center text-xs text-[#999999] shrink-0">
          Only moderators, admins, and the owner can send messages in this community.
        </div>
      )}

      {/* Leave Community Confirmation Modal */}
      <Modal
        open={leaveConfirmOpen}
        onClose={() => setLeaveConfirmOpen(false)}
        title="Leave Community"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999] leading-relaxed">
            Are you sure you want to leave <strong className="text-[#FFFFFF]">{community.name}</strong>?
            {community.privacy === 'private'
              ? ' Because this is a private community, you will need admin approval to rejoin.'
              : ' You can rejoin anytime from Discover Communities.'}
          </p>
          <div className="flex justify-end gap-2">
            <PrimaryButton
              variant="secondary"
              onClick={() => setLeaveConfirmOpen(false)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton
              variant="danger"
              onClick={async () => {
                setLeaveConfirmOpen(false);
                await handleLeaveCommunity();
              }}
            >
              Leave Community
            </PrimaryButton>
          </div>
        </div>
      </Modal>

      <Modal
        open={forwardingMessage !== null}
        onClose={() => setForwardingMessage(null)}
        title="Forward message"
      >
        <div className="space-y-1">
          {forwardTargets.map((target) => (
            <button
              key={target.id}
              type="button"
              onClick={async () => {
                if (!forwardingMessage) return;
                await messageApi.send({
                  conversationId: target.id,
                  content: forwardingMessage.content,
                  messageType:
                    forwardingMessage.messageType === 'system' ||
                    forwardingMessage.messageType === 'call_event'
                      ? 'text'
                      : forwardingMessage.messageType,
                  attachments: forwardingMessage.attachments,
                  forwardedFrom: {
                    messageId: forwardingMessage.id,
                    senderName: forwardingMessage.sender?.fullName || 'Community Member',
                  },
                });
                setForwardingMessage(null);
                showToast('Message forwarded.', 'success');
              }}
              className="w-full flex items-center gap-3 p-2.5 rounded-xl hover:bg-[#242424] text-left cursor-pointer"
            >
              <UserAvatar src={target.avatar} name={target.name} size="sm" />
              <span className="text-sm font-medium text-[#FFFFFF] truncate">
                {target.name}
              </span>
            </button>
          ))}
        </div>
      </Modal>

      <MediaGalleryModal
        message={galleryPreview?.message || null}
        initialIndex={galleryPreview?.index || 0}
        onClose={() => setGalleryPreview(null)}
      />
      </div>

      {convId && (
        <SharedMediaPanel
          conversationId={convId}
          open={sharedMediaOpen}
          onClose={() => setSharedMediaOpen(false)}
          onJumpToMessage={handleJumpToMessage}
        />
      )}
    </div>
  );
}
