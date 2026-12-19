import { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  Mic,
  Phone,
  RefreshCw,
  Sparkles,
  Users,
  Video,
} from 'lucide-react';
import { Modal } from './Modal';
import { UserAvatar } from './UserAvatar';
import { adminApi, extractApiError } from '../services/api';
import type {
  AdminCommunityItem,
  AdminSpaceDetail,
  AdminSpaceMember,
  Message,
} from '../types';
import { formatTime } from '../utils/formatters';

interface AdminSpaceInspectorModalProps {
  space: AdminCommunityItem | null;
  currentUserId: string;
  onClose: () => void;
  onEnterAccount: (member: AdminSpaceMember['user']) => void;
  busyUserId: string | null;
  onError: (message: string) => void;
}

function getSafeMediaUrl(raw?: string): string | null {
  if (!raw) return null;
  if (raw.startsWith('/')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function AdminSpaceInspectorModal({
  space,
  currentUserId,
  onClose,
  onEnterAccount,
  busyUserId,
  onError,
}: AdminSpaceInspectorModalProps) {
  const [innerTab, setInnerTab] = useState<'messages' | 'members'>('messages');
  const [detail, setDetail] = useState<AdminSpaceDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const loadSpaceData = useCallback(
    async (target: AdminCommunityItem) => {
      setLoading(true);
      setDetail(null);
      setMessages([]);
      setHasMore(false);
      setNextCursor(null);
      try {
        const isGroup = target.type === 'group';
        const detailPromise = isGroup
          ? adminApi.getGroupDetail(target.id)
          : adminApi.getCommunityDetail(target.id);
        const convId = target.conversationId || '';
        const msgPromise = convId
          ? adminApi.listSpaceMessages(convId, { limit: 30 })
          : Promise.resolve(null);

        const [fetchedDetail, fetchedMsgs] = await Promise.all([
          detailPromise,
          msgPromise,
        ]);
        setDetail(fetchedDetail);

        if (fetchedMsgs) {
          setMessages(fetchedMsgs.messages);
          setHasMore(fetchedMsgs.hasMore);
          setNextCursor(fetchedMsgs.nextCursor);
        } else if (fetchedDetail.conversationId) {
          const fallbackMsgs = await adminApi.listSpaceMessages(
            fetchedDetail.conversationId,
            { limit: 30 }
          );
          setMessages(fallbackMsgs.messages);
          setHasMore(fallbackMsgs.hasMore);
          setNextCursor(fallbackMsgs.nextCursor);
        }
      } catch (err) {
        onError(extractApiError(err).message);
      } finally {
        setLoading(false);
      }
    },
    [onError]
  );

  useEffect(() => {
    if (!space) return;
    setInnerTab('messages');
    void loadSpaceData(space);
  }, [space, loadSpaceData]);

  const handleLoadOlder = async () => {
    const convId = detail?.conversationId || space?.conversationId;
    if (!convId || !nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const data = await adminApi.listSpaceMessages(convId, {
        cursor: nextCursor,
        limit: 30,
      });
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const older = data.messages.filter((m) => !seen.has(m.id));
        return [...older, ...prev];
      });
      setHasMore(data.hasMore);
      setNextCursor(data.nextCursor);
    } catch (err) {
      onError(extractApiError(err).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const title = space ? space.name : 'Inspect';

  const memberRoleMap = new Map<string, string>();
  if (detail) {
    for (const m of detail.members) {
      memberRoleMap.set(m.user.id, m.role);
    }
  }

  return (
    <Modal open={space !== null} onClose={onClose} title={title} maxWidth="max-w-2xl">
      {space && (
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <UserAvatar
                src={detail?.image || space.image || ''}
                name={space.name}
                size="md"
              />
              <div className="min-w-0">
                <p className="text-xs text-[#999999] tabular-nums flex items-center gap-1.5 flex-wrap">
                  <span>{space.type === 'group' ? 'Group' : 'Community'}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 capitalize">
                    {space.privacy === 'public' ? (
                      <Globe className="w-3 h-3" />
                    ) : (
                      <Lock className="w-3 h-3" />
                    )}
                    {space.privacy}
                  </span>
                  <span>·</span>
                  <span>{detail?.memberCount ?? space.memberCount} members</span>
                  <span>·</span>
                  <span>{detail?.messageCount ?? space.messageCount ?? 0} msgs</span>
                </p>
                {(detail?.description || space.description) && (
                  <p className="text-xs text-[#FFFFFF]/70 truncate mt-0.5">
                    {detail?.description || space.description}
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadSpaceData(space)}
              title="Refresh"
              aria-label="Refresh space details"
              className="h-8 w-8 rounded-lg bg-[#242424] border border-[#303030] text-[#999999] hover:text-[#FFFFFF] flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="flex items-center gap-5 border-b border-[#303030]">
            <button
              type="button"
              onClick={() => setInnerTab('messages')}
              className={`pb-2 text-xs font-medium border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                innerTab === 'messages'
                  ? 'border-[#FFFFFF] text-[#FFFFFF]'
                  : 'border-transparent text-[#999999] hover:text-[#FFFFFF]'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Messages</span>
            </button>
            <button
              type="button"
              onClick={() => setInnerTab('members')}
              className={`pb-2 text-xs font-medium border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                innerTab === 'members'
                  ? 'border-[#FFFFFF] text-[#FFFFFF]'
                  : 'border-transparent text-[#999999] hover:text-[#FFFFFF]'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Members</span>
            </button>
          </div>

          {loading ? (
            <div className="py-10 flex items-center justify-center text-[#999999]">
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
          ) : innerTab === 'messages' ? (
            <div className="space-y-2.5">
              {hasMore && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void handleLoadOlder()}
                    className="h-7 px-3 rounded-lg bg-[#242424] border border-[#303030] text-[11px] text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {loadingOlder && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Older</span>
                  </button>
                </div>
              )}

              {messages.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#999999]">
                  No messages yet
                </div>
              ) : (
                <div className="space-y-2 max-h-[52vh] overflow-y-auto pr-1">
                  {messages.map((msg) => {
                    if (msg.messageType === 'system') {
                      return (
                        <div
                          key={msg.id}
                          className="text-center text-[11px] text-[#999999] py-1"
                        >
                          {msg.content} · {formatTime(msg.createdAt)}
                        </div>
                      );
                    }

                    const senderName =
                      msg.sender?.fullName ||
                      (msg.senderType === 'ai' ? 'Blink AI' : 'Unknown');
                    const role = memberRoleMap.get(msg.senderId);
                    const isDeleted = Boolean(msg.deletedAt);

                    return (
                      <div
                        key={msg.id}
                        className="rounded-xl bg-[#181818] border border-[#303030] p-3 flex items-start gap-2.5"
                      >
                        <UserAvatar
                          src={msg.sender?.avatar || ''}
                          name={senderName}
                          size="sm"
                        />
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                              <span className="text-xs font-semibold text-[#FFFFFF] truncate">
                                {senderName}
                              </span>
                              {role && role !== 'member' && (
                                <span className="px-1.5 py-0.5 rounded bg-[#242424] border border-[#303030] text-[10px] text-[#999999] capitalize">
                                  {role}
                                </span>
                              )}
                              {msg.editedAt && !isDeleted && (
                                <span className="text-[10px] text-[#999999]">(edited)</span>
                              )}
                            </div>
                            <span className="text-[10px] font-mono tabular-nums text-[#999999] shrink-0">
                              {formatTime(msg.createdAt)}
                            </span>
                          </div>

                          {msg.replyTo && !isDeleted && (
                            <div className="rounded-lg bg-[#202020] border-l-2 border-[#303030] px-2.5 py-1 text-[11px] text-[#999999] truncate">
                              Replying to {msg.replyTo.senderName}: {msg.replyTo.content}
                            </div>
                          )}

                          {isDeleted ? (
                            <p className="text-xs italic text-[#999999]">
                              This message was deleted
                            </p>
                          ) : (
                            <>
                              {msg.messageType === 'call_event' ? (
                                <p className="text-xs text-[#999999] flex items-center gap-1.5">
                                  <Phone className="w-3.5 h-3.5" />
                                  <span>{msg.content || 'Call event'}</span>
                                </p>
                              ) : (
                                msg.content && (
                                  <p className="text-xs text-[#FFFFFF]/90 whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                                    {msg.content}
                                  </p>
                                )
                              )}

                              {msg.attachments && msg.attachments.length > 0 && (
                                <div className="flex flex-wrap gap-2 pt-1">
                                  {msg.attachments.map((att, idx) => {
                                    const safeUrl = getSafeMediaUrl(att.url);
                                    const isImg =
                                      msg.messageType === 'image' ||
                                      att.mimeType?.startsWith('image/');
                                    const isVid =
                                      msg.messageType === 'video' ||
                                      att.mimeType?.startsWith('video/');
                                    const isVoice =
                                      msg.messageType === 'voice' ||
                                      att.mimeType?.startsWith('audio/');
                                    return (
                                      <div
                                        key={`${msg.id}-att-${idx}`}
                                        className="rounded-lg bg-[#242424] border border-[#303030] px-2.5 py-1.5 text-[11px] text-[#FFFFFF]/80 inline-flex items-center gap-1.5"
                                      >
                                        {isImg ? (
                                          <ImageIcon className="w-3.5 h-3.5 text-[#999999]" />
                                        ) : isVid ? (
                                          <Video className="w-3.5 h-3.5 text-[#999999]" />
                                        ) : isVoice ? (
                                          <Mic className="w-3.5 h-3.5 text-[#999999]" />
                                        ) : (
                                          <FileText className="w-3.5 h-3.5 text-[#999999]" />
                                        )}
                                        {safeUrl ? (
                                          <a
                                            href={safeUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="hover:underline max-w-[180px] truncate"
                                          >
                                            {att.fileName || msg.messageType}
                                          </a>
                                        ) : (
                                          <span className="max-w-[180px] truncate">
                                            {att.fileName || msg.messageType}
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {msg.reactions && msg.reactions.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  {msg.reactions.map((r) => (
                                    <span
                                      key={r.emoji}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#242424] border border-[#303030] text-[11px]"
                                    >
                                      <span>{r.emoji}</span>
                                      <span className="text-[#999999] tabular-nums">
                                        {r.userIds.length}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4 max-h-[55vh] overflow-y-auto pr-1">
              {detail && detail.members.length > 0 ? (
                <div className="rounded-xl bg-[#181818] border border-[#303030] divide-y divide-[#303030] overflow-hidden">
                  {detail.members.map((m) => {
                    const isSelf = m.user.id === currentUserId;
                    return (
                      <div
                        key={m.user.id}
                        className="p-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <UserAvatar
                            src={m.user.avatar}
                            name={m.user.fullName}
                            size="sm"
                            online={m.user.onlineStatus}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-xs font-semibold text-[#FFFFFF] truncate">
                                {m.user.fullName}
                              </p>
                              <span className="px-1.5 py-0.5 rounded bg-[#242424] border border-[#303030] text-[10px] text-[#999999] capitalize">
                                {m.role}
                              </span>
                              {m.user.isVirtualCharacter && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#242424] border border-[#303030] text-[10px] text-[#999999]">
                                  <Sparkles className="w-2.5 h-2.5" />
                                  Character
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-[#999999] truncate">
                              @{m.user.username}
                            </p>
                          </div>
                        </div>

                        {!isSelf && m.user.isVerified && (
                          <button
                            type="button"
                            disabled={busyUserId === m.user.id}
                            onClick={() => onEnterAccount(m.user)}
                            className="h-8 px-2.5 rounded-lg bg-[#242424] border border-[#303030] text-[11px] font-medium text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1 shrink-0 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <LogIn className="w-3 h-3" />
                            <span>Enter</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl bg-[#181818] border border-[#303030] p-6 text-center text-sm text-[#999999]">
                  No members found.
                </div>
              )}

              {detail && detail.pendingRequests.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#999999]">
                    Pending Join Requests ({detail.pendingRequests.length})
                  </p>
                  <div className="rounded-xl bg-[#181818] border border-[#303030] divide-y divide-[#303030] overflow-hidden">
                    {detail.pendingRequests.map((reqUser) => (
                      <div
                        key={reqUser.id}
                        className="p-3 flex items-center gap-2.5"
                      >
                        <UserAvatar
                          src={reqUser.avatar}
                          name={reqUser.fullName}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#FFFFFF] truncate">
                            {reqUser.fullName}
                          </p>
                          <p className="text-[11px] text-[#999999] truncate">
                            @{reqUser.username}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
