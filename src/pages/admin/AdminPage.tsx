import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Brain,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  LogIn,
  MessageSquare,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { AdminSpaceInspectorModal } from '../../components/AdminSpaceInspectorModal';
import { AppHeader } from '../../components/AppHeader';
import { Modal } from '../../components/Modal';
import { PrimaryButton } from '../../components/PrimaryButton';
import { UserAvatar } from '../../components/UserAvatar';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { adminApi, extractApiError, setStoredAuthToken } from '../../services/api';
import type {
  AdminCommunityItem,
  AdminOverviewStats,
  AdminSpaceMember,
  User,
  VirtualCharacter,
  VirtualCharacterInsights,
  VirtualCharacterLanguage,
  VirtualCharacterReplyPace,
} from '../../types';

const TIMEZONE_PRESETS = [
  { label: 'UTC+6 (Dhaka / Bangladesh)', value: 360 },
  { label: 'UTC+5:30 (Kolkata / India)', value: 330 },
  { label: 'UTC+5 (Karachi / Pakistan)', value: 300 },
  { label: 'UTC+4 (Dubai / UAE)', value: 240 },
  { label: 'UTC+3 (Riyadh / Saudi)', value: 180 },
  { label: 'UTC+8 (Singapore / Kuala Lumpur)', value: 480 },
  { label: 'UTC+0 (London / GMT)', value: 0 },
  { label: 'UTC-5 (New York / EST)', value: -300 },
  { label: 'UTC-8 (Los Angeles / PST)', value: -480 },
];

export function AdminPage() {
  const navigate = useNavigate();
  const { user: currentUser, setAuthenticatedUser } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'characters' | 'users' | 'communities'>('characters');
  const [stats, setStats] = useState<AdminOverviewStats | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [regularUsers, setRegularUsers] = useState<User[]>([]);
  const [communities, setCommunities] = useState<AdminCommunityItem[]>([]);
  const [groups, setGroups] = useState<AdminCommunityItem[]>([]);
  const [spaceFilter, setSpaceFilter] = useState<'all' | 'communities' | 'groups'>('all');
  const [spaceSearchQuery, setSpaceSearchQuery] = useState('');
  const [inspectSpace, setInspectSpace] = useState<AdminCommunityItem | null>(null);
  const [characters, setCharacters] = useState<VirtualCharacter[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [userTypeFilter, setUserTypeFilter] = useState<
    'all' | 'users' | 'admins' | 'characters'
  >('all');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [confirmDeleteUser, setConfirmDeleteUser] = useState<User | null>(null);
  const [confirmDeleteCommunity, setConfirmDeleteCommunity] =
    useState<AdminCommunityItem | null>(null);
  const [confirmDeleteCharacter, setConfirmDeleteCharacter] =
    useState<VirtualCharacter | null>(null);

  // Virtual Character Create/Edit Modal
  const [charModalOpen, setCharModalOpen] = useState(false);
  const [editingChar, setEditingChar] = useState<VirtualCharacter | null>(null);
  const [charName, setCharName] = useState('');
  const [charUsername, setCharUsername] = useState('');
  const [charBio, setCharBio] = useState('');
  const [charPersonality, setCharPersonality] = useState('');
  const [charApiKey, setCharApiKey] = useState('');
  const [showCharApiKey, setShowCharApiKey] = useState(false);
  const [charAutoEngage, setCharAutoEngage] = useState(true);
  const [charRealisticSchedule, setCharRealisticSchedule] = useState(false);
  const [charTimezoneOffset, setCharTimezoneOffset] = useState(360);
  const [charLanguage, setCharLanguage] = useState<VirtualCharacterLanguage>('auto');
  const [charReplyPace, setCharReplyPace] = useState<VirtualCharacterReplyPace>('natural');
  const [charAllowProactive, setCharAllowProactive] = useState(true);
  const [charQuietEnabled, setCharQuietEnabled] = useState(false);
  const [charQuietStart, setCharQuietStart] = useState('01:00');
  const [charQuietEnd, setCharQuietEnd] = useState('07:30');
  const [charDailyLimit, setCharDailyLimit] = useState(0);
  const [charCustomRules, setCharCustomRules] = useState('');
  const [charIsActive, setCharIsActive] = useState(true);
  const [savingChar, setSavingChar] = useState(false);

  // Per-Character Blocklist Modal
  const [blocklistChar, setBlocklistChar] = useState<VirtualCharacter | null>(null);
  const [blockSearchQuery, setBlockSearchQuery] = useState('');
  const [blockBusyUserId, setBlockBusyUserId] = useState<string | null>(null);

  // Build Connection Modal
  const [connectChar, setConnectChar] = useState<VirtualCharacter | null>(null);
  const [connectMode, setConnectMode] = useState<'user' | 'community'>('user');
  const [targetUserId, setTargetUserId] = useState('');
  const [customStarter, setCustomStarter] = useState('');
  const [targetCommunityId, setTargetCommunityId] = useState('');
  const [connecting, setConnecting] = useState(false);

  // Mood & Memory Insights Modal
  const [insightsChar, setInsightsChar] = useState<VirtualCharacter | null>(null);
  const [insightsData, setInsightsData] = useState<VirtualCharacterInsights | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [refreshingLife, setRefreshingLife] = useState(false);
  const [clearingPeerId, setClearingPeerId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [overview, commList, groupList, charList, nonCharUsers] = await Promise.all([
      adminApi.getOverview(),
      adminApi.listCommunities(),
      adminApi.listGroups(),
      adminApi.listVirtualCharacters(),
      adminApi.listUsers('', 'users'),
    ]);
    setStats(overview.stats);
    setCommunities(commList);
    setGroups(groupList);
    setCharacters(charList);
    setRegularUsers(nonCharUsers);
  }, []);

  const loadUsers = useCallback(
    async (q: string, type: 'all' | 'users' | 'admins' | 'characters') => {
      const list = await adminApi.listUsers(q, type);
      setUsers(list);
    },
    []
  );

  useEffect(() => {
    if (currentUser?.role !== 'admin') return;
    let active = true;
    setLoading(true);
    loadAll()
      .catch((err) => {
        if (active) showToast(extractApiError(err).message, 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentUser?.role, loadAll, showToast]);

  useEffect(() => {
    if (currentUser?.role !== 'admin') return;
    const timer = setTimeout(() => {
      loadUsers(searchQuery.trim(), userTypeFilter).catch((err) => {
        showToast(extractApiError(err).message, 'error');
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [currentUser?.role, loadUsers, searchQuery, showToast, userTypeFilter]);

  if (!currentUser || currentUser.role !== 'admin') {
    return <Navigate to="/chats" replace />;
  }

  const openCreateCharacterModal = () => {
    setEditingChar(null);
    setCharName('');
    setCharUsername('');
    setCharBio('');
    setCharPersonality('');
    setCharApiKey('');
    setShowCharApiKey(false);
    setCharAutoEngage(true);
    setCharRealisticSchedule(false);
    setCharTimezoneOffset(360);
    setCharLanguage('auto');
    setCharReplyPace('natural');
    setCharAllowProactive(true);
    setCharQuietEnabled(false);
    setCharQuietStart('01:00');
    setCharQuietEnd('07:30');
    setCharDailyLimit(0);
    setCharCustomRules('');
    setCharIsActive(true);
    setCharModalOpen(true);
  };

  const openEditCharacterModal = (vc: VirtualCharacter) => {
    setEditingChar(vc);
    setCharName(vc.fullName);
    setCharUsername(vc.username);
    setCharBio(vc.bio);
    setCharPersonality(vc.personality);
    setCharApiKey('');
    setShowCharApiKey(false);
    setCharAutoEngage(vc.autoEngage);
    setCharRealisticSchedule(Boolean(vc.realisticSchedule));
    setCharTimezoneOffset(vc.timezoneOffsetMinutes ?? 360);
    setCharLanguage(vc.preferredLanguage ?? 'auto');
    setCharReplyPace(vc.replyPace ?? 'natural');
    setCharAllowProactive(vc.allowProactiveInitiative ?? true);
    setCharQuietEnabled(Boolean(vc.quietHoursEnabled));
    setCharQuietStart(vc.quietHoursStart || '01:00');
    setCharQuietEnd(vc.quietHoursEnd || '07:30');
    setCharDailyLimit(vc.dailyMessageLimit ?? 0);
    setCharCustomRules(vc.customRules || '');
    setCharIsActive(vc.isActive);
    setCharModalOpen(true);
  };

  const handleSaveCharacter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (charName.trim().length < 2) {
      showToast('Character name must be at least 2 characters.', 'error');
      return;
    }
    if (charPersonality.trim().length < 5) {
      showToast('Describe the personality & behavior (at least 5 characters).', 'error');
      return;
    }
    const clampedLimit = Math.min(500, Math.max(0, Math.trunc(Number(charDailyLimit) || 0)));

    setSavingChar(true);
    try {
      if (editingChar) {
        const res = await adminApi.updateVirtualCharacter(editingChar.id, {
          fullName: charName.trim(),
          username: charUsername.trim() || undefined,
          bio: charBio.trim(),
          personality: charPersonality.trim(),
          ...(charApiKey.trim() ? { apiKey: charApiKey.trim() } : {}),
          isActive: charIsActive,
          autoEngage: charAutoEngage,
          realisticSchedule: charRealisticSchedule,
          timezoneOffsetMinutes: charTimezoneOffset,
          preferredLanguage: charLanguage,
          replyPace: charReplyPace,
          allowProactiveInitiative: charAllowProactive,
          quietHoursEnabled: charQuietEnabled,
          quietHoursStart: charQuietStart,
          quietHoursEnd: charQuietEnd,
          dailyMessageLimit: clampedLimit,
          customRules: charCustomRules.trim(),
        });
        setCharacters((prev) =>
          prev.map((c) => (c.id === editingChar.id ? res.data : c))
        );
        showToast(`Updated ${res.data.fullName}.`, 'success');
      } else {
        const res = await adminApi.createVirtualCharacter({
          fullName: charName.trim(),
          username: charUsername.trim() || undefined,
          bio: charBio.trim(),
          personality: charPersonality.trim(),
          apiKey: charApiKey.trim() || undefined,
          autoEngage: charAutoEngage,
          realisticSchedule: charRealisticSchedule,
          timezoneOffsetMinutes: charTimezoneOffset,
          preferredLanguage: charLanguage,
          replyPace: charReplyPace,
          allowProactiveInitiative: charAllowProactive,
          quietHoursEnabled: charQuietEnabled,
          quietHoursStart: charQuietStart,
          quietHoursEnd: charQuietEnd,
          dailyMessageLimit: clampedLimit,
          customRules: charCustomRules.trim(),
        });
        setCharacters((prev) => [res.data, ...prev]);
        showToast(`Created ${res.data.fullName} (@${res.data.username}).`, 'success');
      }
      setCharModalOpen(false);
      await Promise.all([loadAll(), loadUsers(searchQuery.trim(), userTypeFilter)]);
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setSavingChar(false);
    }
  };

  const handleBlockUserForCharacter = async (targetUserId: string) => {
    if (!blocklistChar) return;
    setBlockBusyUserId(targetUserId);
    try {
      const res = await adminApi.blockVirtualCharacterUser(blocklistChar.id, targetUserId);
      setCharacters((prev) =>
        prev.map((c) => (c.id === blocklistChar.id ? res.data : c))
      );
      setBlocklistChar(res.data);
      showToast(res.message, 'info');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBlockBusyUserId(null);
    }
  };

  const handleUnblockUserForCharacter = async (targetUserId: string) => {
    if (!blocklistChar) return;
    setBlockBusyUserId(targetUserId);
    try {
      const res = await adminApi.unblockVirtualCharacterUser(blocklistChar.id, targetUserId);
      setCharacters((prev) =>
        prev.map((c) => (c.id === blocklistChar.id ? res.data : c))
      );
      setBlocklistChar(res.data);
      showToast(res.message, 'success');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBlockBusyUserId(null);
    }
  };

  const handleEnterCharacterAccount = async (vc: VirtualCharacter) => {
    setBusyId(vc.id);
    try {
      const res = await adminApi.enterVirtualCharacterAccount(vc.id);
      if (res.data?.token) {
        setStoredAuthToken(res.data.token);
      }
      setAuthenticatedUser(res.data.user);
      showToast(`Entered ${vc.fullName}'s account`, 'info');
      navigate('/chats', { replace: true });
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleEnterUserAccount = async (target: { id: string; fullName: string }) => {
    setBusyId(target.id);
    try {
      const res = await adminApi.enterUserAccount(target.id);
      if (res.data?.token) {
        setStoredAuthToken(res.data.token);
      }
      setInspectSpace(null);
      setAuthenticatedUser(res.data.user);
      showToast(`Entered ${target.fullName}'s account`, 'info');
      navigate('/chats', { replace: true });
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleInspectorEnterMember = (member: AdminSpaceMember['user']) => {
    void handleEnterUserAccount({ id: member.id, fullName: member.fullName });
  };

  const handleToggleCharacterActive = async (vc: VirtualCharacter) => {
    setBusyId(vc.id);
    try {
      const res = await adminApi.updateVirtualCharacter(vc.id, {
        isActive: !vc.isActive,
      });
      setCharacters((prev) => prev.map((c) => (c.id === vc.id ? res.data : c)));
      showToast(
        res.data.isActive
          ? `${vc.fullName} is now active.`
          : `${vc.fullName} paused.`,
        'info'
      );
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteCharacter = async () => {
    if (!confirmDeleteCharacter) return;
    const target = confirmDeleteCharacter;
    setBusyId(target.id);
    try {
      await adminApi.deleteVirtualCharacter(target.id);
      setCharacters((prev) => prev.filter((c) => c.id !== target.id));
      setConfirmDeleteCharacter(null);
      await Promise.all([loadAll(), loadUsers(searchQuery.trim(), userTypeFilter)]);
      showToast(`Deleted ${target.fullName}.`, 'success');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openConnectModal = (vc: VirtualCharacter) => {
    setConnectChar(vc);
    setConnectMode('user');
    const candidateUsers = regularUsers.filter((u) => u.id !== vc.id);
    setTargetUserId(candidateUsers[0]?.id || '');
    setCustomStarter('');
    setTargetCommunityId(communities[0]?.id || '');
  };

  const handleBuildConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connectChar) return;
    setConnecting(true);
    try {
      if (connectMode === 'user') {
        if (!targetUserId) {
          showToast('Select a user to connect with.', 'error');
          setConnecting(false);
          return;
        }
        const res = await adminApi.connectVirtualCharacterToUser(connectChar.id, {
          targetUserId,
          customStarter: customStarter.trim() || undefined,
        });
        showToast(res.message, 'success');
      } else {
        if (!targetCommunityId) {
          showToast('Select a community to join.', 'error');
          setConnecting(false);
          return;
        }
        const res = await adminApi.joinVirtualCharacterToCommunity(
          connectChar.id,
          targetCommunityId
        );
        showToast(res.message, 'success');
      }
      setConnectChar(null);
      await loadAll();
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setConnecting(false);
    }
  };

  const openInsightsModal = async (vc: VirtualCharacter) => {
    setInsightsChar(vc);
    setInsightsData(null);
    setInsightsLoading(true);
    try {
      const data = await adminApi.getVirtualCharacterInsights(vc.id);
      setInsightsData(data);
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setInsightsLoading(false);
    }
  };

  const handleRefreshDailyLife = async () => {
    if (!insightsChar) return;
    setRefreshingLife(true);
    try {
      const res = await adminApi.refreshVirtualCharacterLife(insightsChar.id);
      setInsightsData((prev) => ({
        lifeState: res.data.lifeState,
        memories: prev?.memories || [],
      }));
      showToast(res.message, 'success');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setRefreshingLife(false);
    }
  };

  const handleClearPeerMemory = async (peerUserId: string) => {
    if (!insightsChar) return;
    setClearingPeerId(peerUserId);
    try {
      const res = await adminApi.clearVirtualCharacterMemory(insightsChar.id, peerUserId);
      setInsightsData((prev) =>
        prev
          ? {
              ...prev,
              memories: prev.memories.filter((m) => m.peerUserId !== peerUserId),
            }
          : prev
      );
      showToast(res.message, 'info');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setClearingPeerId(null);
    }
  };

  const handleToggleRole = async (target: User) => {
    const nextRole = target.role === 'admin' ? 'user' : 'admin';
    setBusyId(target.id);
    try {
      const res = await adminApi.updateUser(target.id, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u.id === target.id ? res.data : u)));
      await loadAll();
      showToast(
        `${target.fullName} is now ${nextRole === 'admin' ? 'an Admin' : 'a regular User'}.`,
        'success'
      );
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVerified = async (target: User) => {
    const nextVerified = !target.isVerified;
    setBusyId(target.id);
    try {
      const res = await adminApi.updateUser(target.id, { isVerified: nextVerified });
      setUsers((prev) => prev.map((u) => (u.id === target.id ? res.data : u)));
      await loadAll();
      showToast(
        nextVerified
          ? `${target.fullName} verified.`
          : `${target.fullName} verification removed.`,
        'info'
      );
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!confirmDeleteUser) return;
    const target = confirmDeleteUser;
    setBusyId(target.id);
    try {
      await adminApi.deleteUser(target.id);
      setUsers((prev) => prev.filter((u) => u.id !== target.id));
      setConfirmDeleteUser(null);
      await loadAll();
      showToast(`Deleted ${target.fullName}.`, 'success');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteCommunity = async () => {
    if (!confirmDeleteCommunity) return;
    const target = confirmDeleteCommunity;
    const isGroup = target.type === 'group';
    setBusyId(target.id);
    try {
      if (isGroup) {
        await adminApi.deleteGroup(target.id);
        setGroups((prev) => prev.filter((g) => g.id !== target.id));
      } else {
        await adminApi.deleteCommunity(target.id);
        setCommunities((prev) => prev.filter((c) => c.id !== target.id));
      }
      if (inspectSpace?.id === target.id) {
        setInspectSpace(null);
      }
      setConfirmDeleteCommunity(null);
      await loadAll();
      showToast(
        `Deleted ${isGroup ? 'group' : 'community'} "${target.name}".`,
        'success'
      );
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const allSpaces: AdminCommunityItem[] = [
    ...communities.map((c) => ({ ...c, type: 'community' as const })),
    ...groups.map((g) => ({ ...g, type: 'group' as const })),
  ].sort((a, b) => {
    const aTime = new Date(a.lastMessage?.createdAt || a.createdAt).getTime();
    const bTime = new Date(b.lastMessage?.createdAt || b.createdAt).getTime();
    return bTime - aTime;
  });

  const normalizedSpaceQ = spaceSearchQuery.trim().toLowerCase();
  const visibleSpaces = allSpaces.filter((space) => {
    if (spaceFilter === 'communities' && space.type !== 'community') return false;
    if (spaceFilter === 'groups' && space.type !== 'group') return false;
    if (!normalizedSpaceQ) return true;
    return (
      space.name.toLowerCase().includes(normalizedSpaceQ) ||
      (space.description || '').toLowerCase().includes(normalizedSpaceQ) ||
      (space.owner?.username || '').toLowerCase().includes(normalizedSpaceQ) ||
      (space.owner?.fullName || '').toLowerCase().includes(normalizedSpaceQ)
    );
  });

  const connectableUsers = regularUsers.filter((u) => u.id !== connectChar?.id);

  return (
    <div className="flex-1 flex flex-col h-full bg-[#181818] overflow-hidden">
      <AppHeader
        title="Admin"
        showBack
        onBack={() => navigate('/profile')}
        rightSlot={
          <PrimaryButton onClick={openCreateCharacterModal} className="h-9 px-3 text-xs">
            <Plus className="w-4 h-4" />
            <span>New</span>
          </PrimaryButton>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
        <div className="max-w-4xl mx-auto space-y-5">
          {/* Stats */}
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-[#202020] border border-[#303030] px-4 py-3.5">
              <div className="flex items-center justify-between text-[#999999] text-xs">
                <span>Characters</span>
                <Sparkles className="w-3.5 h-3.5 text-[#22C55E]" />
              </div>
              <p className="text-2xl font-semibold tabular-nums text-[#FFFFFF] mt-1">
                {stats?.virtualCharacterCount ?? characters.length}
              </p>
            </div>

            <div className="rounded-xl bg-[#202020] border border-[#303030] px-4 py-3.5">
              <div className="flex items-center justify-between text-[#999999] text-xs">
                <span>Users</span>
                <Users className="w-3.5 h-3.5" />
              </div>
              <p className="text-2xl font-semibold tabular-nums text-[#FFFFFF] mt-1">
                {stats?.totalUsers ?? '—'}
              </p>
            </div>

            <div className="rounded-xl bg-[#202020] border border-[#303030] px-4 py-3.5">
              <div className="flex items-center justify-between text-[#999999] text-xs">
                <span>Spaces</span>
                <UserCheck className="w-3.5 h-3.5" />
              </div>
              <p className="text-2xl font-semibold tabular-nums text-[#FFFFFF] mt-1">
                {(stats?.totalCommunities ?? communities.length) +
                  (stats?.totalGroups ?? groups.length)}
              </p>
            </div>

            <div className="rounded-xl bg-[#202020] border border-[#303030] px-4 py-3.5">
              <div className="flex items-center justify-between text-[#999999] text-xs">
                <span>Messages</span>
                <MessageSquare className="w-3.5 h-3.5" />
              </div>
              <p className="text-2xl font-semibold tabular-nums text-[#FFFFFF] mt-1">
                {stats?.totalMessages ?? '—'}
              </p>
            </div>
          </section>

          {/* Tabs */}
          <div className="flex items-center gap-5 border-b border-[#303030]">
            {(
              [
                { id: 'characters', label: 'Characters', count: characters.length },
                { id: 'users', label: 'Users', count: users.length },
                {
                  id: 'communities',
                  label: 'Spaces',
                  count: communities.length + groups.length,
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`pb-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  tab === item.id
                    ? 'border-[#FFFFFF] text-[#FFFFFF]'
                    : 'border-transparent text-[#999999] hover:text-[#FFFFFF]'
                }`}
              >
                {item.label}{' '}
                <span className="text-xs text-[#999999] tabular-nums ml-1">
                  {item.count}
                </span>
              </button>
            ))}
          </div>

          {tab === 'characters' && (
            <section className="space-y-3">
              {loading && characters.length === 0 ? (
                <div className="py-12 text-center text-sm text-[#999999]">
                  Loading...
                </div>
              ) : characters.length === 0 ? (
                <div className="rounded-2xl bg-[#202020] border border-[#303030] py-12 px-4 text-center space-y-3">
                  <p className="text-sm text-[#999999]">No characters yet</p>
                  <PrimaryButton onClick={openCreateCharacterModal}>
                    <Plus className="w-4 h-4" />
                    <span>New Character</span>
                  </PrimaryButton>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {characters.map((vc) => (
                    <div
                      key={vc.id}
                      className="rounded-2xl bg-[#202020] border border-[#303030] p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <UserAvatar
                            src={vc.avatar}
                            name={vc.fullName}
                            size="md"
                            online={vc.isActive}
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-sm font-semibold text-[#FFFFFF] truncate">
                                {vc.fullName}
                              </h3>
                              {!vc.isActive && (
                                <span className="text-[11px] text-[#999999]">
                                  Paused
                                </span>
                              )}
                              {vc.isQuietHoursNow && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                                  <Moon className="w-3 h-3" />
                                  Quiet
                                </span>
                              )}
                              {(vc.blockedUserIds?.length || 0) > 0 && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-[#E5484D] tabular-nums">
                                  <Ban className="w-3 h-3" />
                                  {vc.blockedUserIds?.length}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#999999] truncate tabular-nums">
                              @{vc.username}
                              {vc.localTimeDisplay ? ` · ${vc.localTimeDisplay}` : ''}
                              {vc.localDayOfWeek ? ` ${vc.localDayOfWeek.slice(0, 3)}` : ''}
                              {` · ${vc.conversationCount} chats`}
                              {(vc.dailyMessageLimit || 0) > 0
                                ? ` · ${vc.messagesSentToday || 0}/${vc.dailyMessageLimit}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyId === vc.id}
                            onClick={() => void handleEnterCharacterAccount(vc)}
                            className="h-8 px-3 rounded-lg bg-[#FFFFFF] text-[#181818] text-xs font-semibold hover:bg-[#E8E8E8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <LogIn className="w-3.5 h-3.5" />
                            <span>Enter</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === vc.id}
                            onClick={() => openConnectModal(vc)}
                            className="h-8 px-3 rounded-lg bg-[#242424] border border-[#303030] text-xs font-medium text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>Connect</span>
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-[#999999] line-clamp-2 leading-relaxed">
                        {vc.personality}
                      </p>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#303030]/70 flex-wrap">
                        <button
                          type="button"
                          disabled={busyId === vc.id}
                          onClick={() => void handleToggleCharacterActive(vc)}
                          className="h-7 px-2.5 rounded-lg text-xs text-[#999999] hover:text-[#FFFFFF] hover:bg-[#242424] transition-colors cursor-pointer"
                        >
                          {vc.isActive ? 'Pause' : 'Activate'}
                        </button>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setBlocklistChar(vc);
                              setBlockSearchQuery('');
                            }}
                            title="Blocklist"
                            className="h-7 px-2.5 rounded-lg bg-[#242424] border border-[#303030] text-xs text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Ban className="w-3 h-3 text-[#E5484D]" />
                            <span>Block</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void openInsightsModal(vc)}
                            title="Mood & Memory"
                            className="h-7 px-2.5 rounded-lg bg-[#242424] border border-[#303030] text-xs text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Brain className="w-3 h-3" />
                            <span>Memory</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditCharacterModal(vc)}
                            title="Edit"
                            aria-label={`Edit ${vc.fullName}`}
                            className="h-7 w-7 rounded-lg bg-[#242424] border border-[#303030] text-[#FFFFFF] hover:bg-[#303030] flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCharacter(vc)}
                            aria-label={`Delete ${vc.fullName}`}
                            className="h-7 w-7 rounded-lg bg-[#242424] border border-[#303030] text-[#E5484D] hover:bg-[#E5484D]/15 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {tab === 'users' && (
            <section className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#999999] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search users..."
                    className="w-full h-10 rounded-xl bg-[#202020] border border-[#303030] pl-9 pr-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1 bg-[#202020] border border-[#303030] rounded-xl p-1 shrink-0 overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'users', label: 'Users' },
                      { id: 'admins', label: 'Admins' },
                      { id: 'characters', label: 'Characters' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setUserTypeFilter(opt.id)}
                      className={`h-8 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        userTypeFilter === opt.id
                          ? 'bg-[#FFFFFF] text-[#181818]'
                          : 'text-[#999999] hover:text-[#FFFFFF]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl bg-[#202020] border border-[#303030] divide-y divide-[#303030] overflow-hidden">
                {loading && users.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#999999]">
                    Loading...
                  </div>
                ) : users.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#999999]">
                    Empty
                  </div>
                ) : (
                  users.map((item) => {
                    const isSelf = item.id === currentUser.id;
                    const isAdmin = item.role === 'admin';
                    return (
                      <div
                        key={item.id}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <UserAvatar
                            src={item.avatar}
                            name={item.fullName}
                            size="md"
                            online={item.onlineStatus}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-medium text-[#FFFFFF] truncate">
                                {item.fullName}
                              </p>
                              {isAdmin && (
                                <span className="text-[11px] font-medium text-[#22C55E]">
                                  Admin
                                </span>
                              )}
                              {item.isVirtualCharacter && (
                                <span className="text-[11px] text-[#999999]">
                                  Character
                                </span>
                              )}
                              {isSelf && (
                                <span className="text-[11px] text-[#999999]">You</span>
                              )}
                            </div>
                            <p className="text-xs text-[#999999] truncate">
                              @{item.username}
                              {item.phone && !item.phone.startsWith('vc_')
                                ? ` · ${item.phone}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          {!isSelf && (
                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => void handleEnterUserAccount(item)}
                              className="h-8 px-3 rounded-lg bg-[#FFFFFF] text-[#181818] text-xs font-semibold hover:bg-[#E8E8E8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <LogIn className="w-3.5 h-3.5" />
                              <span>Enter</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isSelf || busyId === item.id}
                            onClick={() => void handleToggleVerified(item)}
                            className={`h-8 px-3 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              item.isVerified
                                ? 'bg-[#242424] border-[#303030] text-[#22C55E] hover:border-[#22C55E]/50'
                                : 'bg-[#242424] border-[#303030] text-[#999999] hover:text-[#FFFFFF]'
                            }`}
                          >
                            {item.isVerified ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Verified</span>
                              </>
                            ) : (
                              <>
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Verify</span>
                              </>
                            )}
                          </button>

                          {!item.isVirtualCharacter && (
                            <button
                              type="button"
                              disabled={isSelf || busyId === item.id}
                              onClick={() => void handleToggleRole(item)}
                              className="h-8 px-3 rounded-lg text-xs font-medium bg-[#242424] border border-[#303030] text-[#FFFFFF] hover:bg-[#303030] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              {isAdmin ? 'Demote' : 'Admin'}
                            </button>
                          )}

                          {!isSelf && (
                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => setConfirmDeleteUser(item)}
                              aria-label={`Delete ${item.fullName}`}
                              className="h-8 w-8 rounded-lg bg-[#242424] border border-[#303030] text-[#E5484D] hover:bg-[#E5484D]/15 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}

          {tab === 'communities' && (
            <section className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#999999] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={spaceSearchQuery}
                    onChange={(e) => setSpaceSearchQuery(e.target.value)}
                    placeholder="Search..."
                    className="w-full h-10 rounded-xl bg-[#202020] border border-[#303030] pl-9 pr-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1 bg-[#202020] border border-[#303030] rounded-xl p-1 shrink-0">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'communities', label: 'Communities' },
                      { id: 'groups', label: 'Groups' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSpaceFilter(opt.id)}
                      className={`h-8 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        spaceFilter === opt.id
                          ? 'bg-[#FFFFFF] text-[#181818]'
                          : 'text-[#999999] hover:text-[#FFFFFF]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl bg-[#202020] border border-[#303030] divide-y divide-[#303030] overflow-hidden">
                {loading && allSpaces.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#999999]">Loading...</div>
                ) : visibleSpaces.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#999999]">Empty</div>
                ) : (
                  visibleSpaces.map((comm) => {
                    const isGroup = comm.type === 'group';
                    return (
                      <div
                        key={`${comm.type}-${comm.id}`}
                        className="px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <UserAvatar
                            src={comm.image || ''}
                            name={comm.name}
                            size="md"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#FFFFFF] truncate">
                              {comm.name}
                            </p>
                            <p className="text-xs text-[#999999] truncate tabular-nums">
                              {isGroup ? 'Group' : 'Community'} · {comm.memberCount} members ·{' '}
                              {comm.messageCount ?? 0} msgs
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setInspectSpace(comm)}
                            className="h-8 px-3 rounded-lg bg-[#FFFFFF] text-[#181818] text-xs font-semibold hover:bg-[#E8E8E8] flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === comm.id}
                            onClick={() => setConfirmDeleteCommunity(comm)}
                            aria-label={`Delete ${comm.name}`}
                            className="h-8 w-8 rounded-lg bg-[#242424] border border-[#303030] text-[#E5484D] hover:bg-[#E5484D]/15 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Create / Edit Character Modal */}
      <Modal
        open={charModalOpen}
        onClose={() => setCharModalOpen(false)}
        title={editingChar ? `Edit ${editingChar.fullName}` : 'New Character'}
      >
        <form onSubmit={handleSaveCharacter} className="space-y-3.5 max-h-[75vh] overflow-y-auto pr-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[#999999] mb-1">Name</label>
              <input
                type="text"
                required
                value={charName}
                onChange={(e) => setCharName(e.target.value)}
                placeholder="Riya Hasan"
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#999999] mb-1">Username</label>
              <input
                type="text"
                value={charUsername}
                onChange={(e) => setCharUsername(e.target.value.toLowerCase())}
                placeholder="auto"
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[#999999] mb-1">Bio</label>
            <input
              type="text"
              maxLength={200}
              value={charBio}
              onChange={(e) => setCharBio(e.target.value)}
              placeholder="Dhaka · Music"
              className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#999999] mb-1">Personality</label>
            <textarea
              required
              rows={3}
              value={charPersonality}
              onChange={(e) => setCharPersonality(e.target.value)}
              placeholder="Tone, hobbies, style..."
              className="w-full rounded-lg bg-[#242424] border border-[#303030] p-2.5 text-sm text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none resize-none"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#999999] mb-1">
              API Key {editingChar?.hasApiKey ? `(${editingChar.apiKeyMasked})` : '(optional)'}
            </label>
            <div className="relative">
              <input
                type={showCharApiKey ? 'text' : 'password'}
                value={charApiKey}
                onChange={(e) => setCharApiKey(e.target.value)}
                placeholder="AIza..."
                autoComplete="off"
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] pl-3 pr-9 text-sm font-mono text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowCharApiKey((s) => !s)}
                aria-label={showCharApiKey ? 'Hide key' : 'Show key'}
                className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md flex items-center justify-center text-[#999999] hover:text-[#FFFFFF] cursor-pointer"
              >
                {showCharApiKey ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <div>
              <label className="block text-[11px] text-[#999999] mb-1">Timezone</label>
              <select
                value={charTimezoneOffset}
                onChange={(e) => setCharTimezoneOffset(Number(e.target.value))}
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-2 text-xs text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
              >
                {TIMEZONE_PRESETS.map((tz) => (
                  <option key={tz.value} value={tz.value}>
                    {tz.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#999999] mb-1">Language</label>
              <select
                value={charLanguage}
                onChange={(e) =>
                  setCharLanguage(e.target.value as VirtualCharacterLanguage)
                }
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-2 text-xs text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
              >
                <option value="auto">Auto</option>
                <option value="banglish">Banglish</option>
                <option value="bangla">Bangla</option>
                <option value="english">English</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#999999] mb-1">Pace</label>
              <select
                value={charReplyPace}
                onChange={(e) =>
                  setCharReplyPace(e.target.value as VirtualCharacterReplyPace)
                }
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-2 text-xs text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
              >
                <option value="instant">Instant</option>
                <option value="natural">Natural</option>
                <option value="slow">Slow</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#999999] mb-1">
                Daily Limit (0=∞)
              </label>
              <input
                type="number"
                min={0}
                max={500}
                value={charDailyLimit}
                onChange={(e) => setCharDailyLimit(Number(e.target.value) || 0)}
                className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] px-2.5 text-xs text-[#FFFFFF] tabular-nums focus:border-[#FFFFFF]/50 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[#999999] mb-1">Rules</label>
            <textarea
              rows={2}
              maxLength={600}
              value={charCustomRules}
              onChange={(e) => setCharCustomRules(e.target.value)}
              placeholder="Optional boundaries..."
              className="w-full rounded-lg bg-[#242424] border border-[#303030] p-2 text-xs text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none resize-none"
            />
          </div>

          <div className="divide-y divide-[#303030] rounded-xl bg-[#242424] border border-[#303030]">
            <label className="flex items-center justify-between px-3 py-2.5 cursor-pointer">
              <span className="text-xs text-[#FFFFFF]">Quiet hours</span>
              <input
                type="checkbox"
                checked={charQuietEnabled}
                onChange={(e) => setCharQuietEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#22C55E]"
              />
            </label>
            {charQuietEnabled && (
              <div className="grid grid-cols-2 gap-2 p-2.5 bg-[#181818]">
                <input
                  type="time"
                  value={charQuietStart}
                  onChange={(e) => setCharQuietStart(e.target.value)}
                  className="h-8 rounded-lg bg-[#242424] border border-[#303030] px-2 text-xs text-[#FFFFFF] focus:outline-none"
                />
                <input
                  type="time"
                  value={charQuietEnd}
                  onChange={(e) => setCharQuietEnd(e.target.value)}
                  className="h-8 rounded-lg bg-[#242424] border border-[#303030] px-2 text-xs text-[#FFFFFF] focus:outline-none"
                />
              </div>
            )}
            <label className="flex items-center justify-between px-3 py-2.5 cursor-pointer">
              <span className="text-xs text-[#FFFFFF]">Group auto-engage</span>
              <input
                type="checkbox"
                checked={charAutoEngage}
                onChange={(e) => setCharAutoEngage(e.target.checked)}
                className="w-4 h-4 accent-[#22C55E]"
              />
            </label>
            <label className="flex items-center justify-between px-3 py-2.5 cursor-pointer">
              <span className="text-xs text-[#FFFFFF]">Proactive check-ins</span>
              <input
                type="checkbox"
                checked={charAllowProactive}
                onChange={(e) => setCharAllowProactive(e.target.checked)}
                className="w-4 h-4 accent-[#22C55E]"
              />
            </label>
            <label className="flex items-center justify-between px-3 py-2.5 cursor-pointer">
              <span className="text-xs text-[#FFFFFF]">Daily schedule</span>
              <input
                type="checkbox"
                checked={charRealisticSchedule}
                onChange={(e) => setCharRealisticSchedule(e.target.checked)}
                className="w-4 h-4 accent-[#22C55E]"
              />
            </label>
            {editingChar && (
              <label className="flex items-center justify-between px-3 py-2.5 cursor-pointer">
                <span className="text-xs text-[#FFFFFF]">Active</span>
                <input
                  type="checkbox"
                  checked={charIsActive}
                  onChange={(e) => setCharIsActive(e.target.checked)}
                  className="w-4 h-4 accent-[#22C55E]"
                />
              </label>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <PrimaryButton
              type="button"
              variant="secondary"
              onClick={() => setCharModalOpen(false)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton type="submit" loading={savingChar}>
              {editingChar ? 'Save' : 'Create'}
            </PrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Connect Modal */}
      <Modal
        open={connectChar !== null}
        onClose={() => setConnectChar(null)}
        title={`Connect ${connectChar?.fullName || ''}`}
      >
        <form onSubmit={handleBuildConnection} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setConnectMode('user')}
              className={`h-9 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                connectMode === 'user'
                  ? 'bg-[#FFFFFF] text-[#181818] border-[#FFFFFF]'
                  : 'bg-[#242424] text-[#999999] border-[#303030]'
              }`}
            >
              User
            </button>
            <button
              type="button"
              onClick={() => setConnectMode('community')}
              className={`h-9 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                connectMode === 'community'
                  ? 'bg-[#FFFFFF] text-[#181818] border-[#FFFFFF]'
                  : 'bg-[#242424] text-[#999999] border-[#303030]'
              }`}
            >
              Community
            </button>
          </div>

          {connectMode === 'user' ? (
            <>
              <select
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                className="w-full h-10 rounded-lg bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
              >
                {connectableUsers.length === 0 ? (
                  <option value="">No users</option>
                ) : (
                  connectableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName} (@{u.username})
                    </option>
                  ))
                )}
              </select>
              <textarea
                rows={2}
                value={customStarter}
                onChange={(e) => setCustomStarter(e.target.value)}
                placeholder="Opening message (optional)"
                className="w-full rounded-lg bg-[#242424] border border-[#303030] p-2.5 text-sm text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none resize-none"
              />
            </>
          ) : (
            <select
              value={targetCommunityId}
              onChange={(e) => setTargetCommunityId(e.target.value)}
              className="w-full h-10 rounded-lg bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
            >
              {communities.length === 0 ? (
                <option value="">No communities</option>
              ) : (
                communities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.memberCount})
                  </option>
                ))
              )}
            </select>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <PrimaryButton
              type="button"
              variant="secondary"
              onClick={() => setConnectChar(null)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton type="submit" loading={connecting}>
              {connectMode === 'user' ? 'Send' : 'Join'}
            </PrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Memory Modal */}
      <Modal
        open={insightsChar !== null}
        onClose={() => setInsightsChar(null)}
        title={insightsChar?.fullName || 'Memory'}
      >
        {insightsLoading ? (
          <div className="py-8 text-center text-sm text-[#999999]">Loading...</div>
        ) : (
          <div className="space-y-4 max-h-[72vh] overflow-y-auto pr-1">
            <div className="rounded-xl bg-[#242424] border border-[#303030] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sun className="w-3.5 h-3.5 text-[#22C55E]" />
                  <span className="text-xs font-medium text-[#FFFFFF]">
                    {insightsData?.lifeState?.mood || 'Mood'}
                  </span>
                  {insightsData?.lifeState?.localDateKey && (
                    <span className="text-[11px] text-[#999999]">
                      {insightsData.lifeState.localDateKey}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={refreshingLife}
                  onClick={() => void handleRefreshDailyLife()}
                  aria-label="Refresh day"
                  className="h-7 px-2 rounded-lg bg-[#181818] border border-[#303030] text-[11px] text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${refreshingLife ? 'animate-spin' : ''}`}
                  />
                  <span>Refresh</span>
                </button>
              </div>

              {insightsData?.lifeState ? (
                <div className="space-y-2">
                  {insightsData.lifeState.currentActivity && (
                    <p className="text-xs text-[#FFFFFF]/90">
                      Now: {insightsData.lifeState.currentActivity}
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-[#999999]">
                    <div className="rounded-lg bg-[#181818] px-2.5 py-1.5">
                      <span className="text-[#FFFFFF]/80">AM: </span>
                      {insightsData.lifeState.dailyArc.morning}
                    </div>
                    <div className="rounded-lg bg-[#181818] px-2.5 py-1.5">
                      <span className="text-[#FFFFFF]/80">PM: </span>
                      {insightsData.lifeState.dailyArc.afternoon}
                    </div>
                    <div className="rounded-lg bg-[#181818] px-2.5 py-1.5">
                      <span className="text-[#FFFFFF]/80">Eve: </span>
                      {insightsData.lifeState.dailyArc.evening}
                    </div>
                    <div className="rounded-lg bg-[#181818] px-2.5 py-1.5">
                      <span className="text-[#FFFFFF]/80">Night: </span>
                      {insightsData.lifeState.dailyArc.lateNight}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#999999]">No daily state yet.</p>
              )}
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium text-[#999999]">
                Memories ({insightsData?.memories.length || 0})
              </p>

              {!insightsData?.memories.length ? (
                <div className="rounded-xl bg-[#242424] border border-[#303030] p-4 text-center text-xs text-[#999999]">
                  Empty
                </div>
              ) : (
                <div className="space-y-2">
                  {insightsData.memories.map((mem) => (
                    <div
                      key={mem.id}
                      className="rounded-xl bg-[#242424] border border-[#303030] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <UserAvatar
                            src={mem.peerAvatar || undefined}
                            name={mem.peerFullName}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-[#FFFFFF] truncate">
                              {mem.peerFullName}
                            </p>
                            <p className="text-[11px] text-[#999999] truncate">
                              @{mem.peerUsername || 'user'} · {mem.preferredLanguage}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={clearingPeerId === mem.peerUserId}
                          onClick={() => void handleClearPeerMemory(mem.peerUserId)}
                          className="h-7 px-2 rounded-lg text-[11px] text-[#E5484D] hover:bg-[#E5484D]/15 cursor-pointer disabled:opacity-50"
                        >
                          Clear
                        </button>
                      </div>

                      {mem.facts.length > 0 && (
                        <ul className="space-y-1 text-xs text-[#FFFFFF]/85">
                          {mem.facts.map((item, idx) => (
                            <li key={`${mem.id}-${idx}`} className="leading-snug">
                              · {item.fact}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Modals */}
      <Modal
        open={confirmDeleteCharacter !== null}
        onClose={() => setConfirmDeleteCharacter(null)}
        title="Delete Character"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999]">
            Delete{' '}
            <span className="text-[#FFFFFF]">{confirmDeleteCharacter?.fullName}</span>?
          </p>
          <div className="flex items-center justify-end gap-2">
            <PrimaryButton
              variant="secondary"
              onClick={() => setConfirmDeleteCharacter(null)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton
              loading={busyId === confirmDeleteCharacter?.id}
              onClick={() => void handleConfirmDeleteCharacter()}
              className="bg-[#E5484D] text-[#FFFFFF] hover:bg-[#d13b40]"
            >
              Delete
            </PrimaryButton>
          </div>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteUser !== null}
        onClose={() => setConfirmDeleteUser(null)}
        title="Delete User"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999]">
            Delete{' '}
            <span className="text-[#FFFFFF]">{confirmDeleteUser?.fullName}</span>?
          </p>
          <div className="flex items-center justify-end gap-2">
            <PrimaryButton
              variant="secondary"
              onClick={() => setConfirmDeleteUser(null)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton
              loading={busyId === confirmDeleteUser?.id}
              onClick={() => void handleConfirmDeleteUser()}
              className="bg-[#E5484D] text-[#FFFFFF] hover:bg-[#d13b40]"
            >
              Delete
            </PrimaryButton>
          </div>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteCommunity !== null}
        onClose={() => setConfirmDeleteCommunity(null)}
        title={confirmDeleteCommunity?.type === 'group' ? 'Delete Group' : 'Delete Community'}
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999]">
            Delete{' '}
            <span className="text-[#FFFFFF]">{confirmDeleteCommunity?.name}</span>?
          </p>
          <div className="flex items-center justify-end gap-2">
            <PrimaryButton
              variant="secondary"
              onClick={() => setConfirmDeleteCommunity(null)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton
              loading={busyId === confirmDeleteCommunity?.id}
              onClick={() => void handleConfirmDeleteCommunity()}
              className="bg-[#E5484D] text-[#FFFFFF] hover:bg-[#d13b40]"
            >
              Delete
            </PrimaryButton>
          </div>
        </div>
      </Modal>

      {/* Blocklist Modal */}
      <Modal
        open={blocklistChar !== null}
        onClose={() => setBlocklistChar(null)}
        title={`${blocklistChar?.fullName || ''} Blocklist`}
      >
        {blocklistChar && (() => {
          const blockedSet = new Set(blocklistChar.blockedUserIds || []);
          const q = blockSearchQuery.trim().toLowerCase();
          const candidatePool = regularUsers.filter((u) => u.id !== blocklistChar.id);
          const filteredUsers = q
            ? candidatePool.filter(
                (u) =>
                  u.fullName.toLowerCase().includes(q) ||
                  u.username.toLowerCase().includes(q) ||
                  (u.phone || '').toLowerCase().includes(q)
              )
            : candidatePool;
          const blockedList = filteredUsers.filter((u) => blockedSet.has(u.id));
          const allowedList = filteredUsers.filter((u) => !blockedSet.has(u.id));

          return (
            <div className="space-y-3 max-h-[70vh] flex flex-col">
              <div className="relative">
                <Search className="w-4 h-4 text-[#999999] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={blockSearchQuery}
                  onChange={(e) => setBlockSearchQuery(e.target.value)}
                  placeholder="Search users..."
                  className="w-full h-9 rounded-lg bg-[#242424] border border-[#303030] pl-9 pr-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/50 focus:border-[#FFFFFF]/50 focus:outline-none"
                />
              </div>

              <div className="overflow-y-auto space-y-3 pr-1">
                {blockedList.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] text-[#E5484D]">
                      Blocked ({blockedList.length})
                    </p>
                    <div className="rounded-xl bg-[#181818] border border-[#303030] divide-y divide-[#303030]">
                      {blockedList.map((u) => (
                        <div
                          key={u.id}
                          className="p-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <UserAvatar src={u.avatar} name={u.fullName} size="sm" />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-[#FFFFFF] truncate">
                                {u.fullName}
                              </p>
                              <p className="text-[11px] text-[#999999] truncate">
                                @{u.username}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={blockBusyUserId === u.id}
                            onClick={() => void handleUnblockUserForCharacter(u.id)}
                            className="h-7 px-2.5 rounded-lg bg-[#242424] border border-[#303030] text-[11px] text-[#22C55E] cursor-pointer disabled:opacity-50"
                          >
                            Unblock
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <p className="text-[11px] text-[#999999]">
                    Users ({allowedList.length})
                  </p>
                  {allowedList.length === 0 ? (
                    <div className="rounded-xl bg-[#181818] border border-[#303030] p-4 text-center text-xs text-[#999999]">
                      Empty
                    </div>
                  ) : (
                    <div className="rounded-xl bg-[#181818] border border-[#303030] divide-y divide-[#303030]">
                      {allowedList.slice(0, 50).map((u) => (
                        <div
                          key={u.id}
                          className="p-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <UserAvatar src={u.avatar} name={u.fullName} size="sm" />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-[#FFFFFF] truncate">
                                {u.fullName}
                              </p>
                              <p className="text-[11px] text-[#999999] truncate">
                                @{u.username}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={blockBusyUserId === u.id}
                            onClick={() => void handleBlockUserForCharacter(u.id)}
                            className="h-7 px-2.5 rounded-lg bg-[#E5484D]/15 border border-[#E5484D]/35 text-[11px] text-[#E5484D] hover:bg-[#E5484D]/25 cursor-pointer disabled:opacity-50"
                          >
                            Block
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>

      <AdminSpaceInspectorModal
        space={inspectSpace}
        currentUserId={currentUser.id}
        onClose={() => setInspectSpace(null)}
        onEnterAccount={handleInspectorEnterMember}
        busyUserId={busyId}
        onError={(msg) => showToast(msg, 'error')}
      />
    </div>
  );
}
