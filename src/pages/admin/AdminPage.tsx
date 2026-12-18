import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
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
  User,
  VirtualCharacter,
  VirtualCharacterInsights,
} from '../../types';

export function AdminPage() {
  const navigate = useNavigate();
  const { user: currentUser, setAuthenticatedUser } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'characters' | 'users' | 'communities'>('characters');
  const [stats, setStats] = useState<AdminOverviewStats | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [regularUsers, setRegularUsers] = useState<User[]>([]);
  const [communities, setCommunities] = useState<AdminCommunityItem[]>([]);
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
  const [charIsActive, setCharIsActive] = useState(true);
  const [savingChar, setSavingChar] = useState(false);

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
    const [overview, commList, charList, nonCharUsers] = await Promise.all([
      adminApi.getOverview(),
      adminApi.listCommunities(),
      adminApi.listVirtualCharacters(),
      adminApi.listUsers('', 'users'),
    ]);
    setStats(overview.stats);
    setCommunities(commList);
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

  const handleEnterUserAccount = async (target: User) => {
    setBusyId(target.id);
    try {
      const res = await adminApi.enterUserAccount(target.id);
      if (res.data?.token) {
        setStoredAuthToken(res.data.token);
      }
      setAuthenticatedUser(res.data.user);
      showToast(`Entered ${target.fullName}'s account`, 'info');
      navigate('/chats', { replace: true });
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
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
    setBusyId(target.id);
    try {
      await adminApi.deleteCommunity(target.id);
      setCommunities((prev) => prev.filter((c) => c.id !== target.id));
      setConfirmDeleteCommunity(null);
      await loadAll();
      showToast(`Deleted community "${target.name}".`, 'success');
    } catch (err) {
      showToast(extractApiError(err).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const connectableUsers = regularUsers.filter((u) => u.id !== connectChar?.id);

  return (
    <div className="flex-1 flex flex-col h-full bg-[#181818] overflow-hidden">
      <AppHeader
        title="Admin Panel"
        subtitle="Virtual characters, user roles, and communities"
        showBack
        onBack={() => navigate('/profile')}
        rightSlot={
          <PrimaryButton onClick={openCreateCharacterModal} className="h-9 px-3 text-xs">
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">New Character</span>
          </PrimaryButton>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-4xl mx-auto space-y-6">
          {/* Stats Grid */}
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-2xl bg-[#202020] border border-[#303030] p-4">
              <div className="flex items-center justify-between text-[#999999] text-xs mb-2">
                <span>Virtual Characters</span>
                <Sparkles className="w-4 h-4 text-[#22C55E]" />
              </div>
              <p className="text-2xl font-bold tabular-nums text-[#FFFFFF]">
                {stats?.virtualCharacterCount ?? characters.length}
              </p>
              <p className="text-[11px] text-[#999999] mt-1 tabular-nums">
                {characters.filter((c) => c.isActive).length} active personas
              </p>
            </div>

            <div className="rounded-2xl bg-[#202020] border border-[#303030] p-4">
              <div className="flex items-center justify-between text-[#999999] text-xs mb-2">
                <span>Total Users</span>
                <Users className="w-4 h-4" />
              </div>
              <p className="text-2xl font-bold tabular-nums text-[#FFFFFF]">
                {stats?.totalUsers ?? '—'}
              </p>
              <p className="text-[11px] text-[#999999] mt-1 tabular-nums">
                {stats?.verifiedUsers ?? 0} verified · {stats?.onlineUsers ?? 0} online
              </p>
            </div>

            <div className="rounded-2xl bg-[#202020] border border-[#303030] p-4">
              <div className="flex items-center justify-between text-[#999999] text-xs mb-2">
                <span>Communities</span>
                <UserCheck className="w-4 h-4" />
              </div>
              <p className="text-2xl font-bold tabular-nums text-[#FFFFFF]">
                {stats?.totalCommunities ?? '—'}
              </p>
              <p className="text-[11px] text-[#999999] mt-1 tabular-nums">
                {stats?.totalConversations ?? 0} chats
              </p>
            </div>

            <div className="rounded-2xl bg-[#202020] border border-[#303030] p-4">
              <div className="flex items-center justify-between text-[#999999] text-xs mb-2">
                <span>Messages</span>
                <MessageSquare className="w-4 h-4" />
              </div>
              <p className="text-2xl font-bold tabular-nums text-[#FFFFFF]">
                {stats?.totalMessages ?? '—'}
              </p>
              <p className="text-[11px] text-[#999999] mt-1">
                {stats?.adminCount ?? 1} admin(s)
              </p>
            </div>
          </section>

          {/* Tabs */}
          <div className="flex items-center gap-2 border-b border-[#303030] pb-3 flex-wrap">
            <button
              type="button"
              onClick={() => setTab('characters')}
              className={`px-4 h-9 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                tab === 'characters'
                  ? 'bg-[#FFFFFF] text-[#181818]'
                  : 'bg-[#202020] text-[#999999] hover:text-[#FFFFFF] border border-[#303030]'
              }`}
            >
              Virtual Characters ({characters.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('users')}
              className={`px-4 h-9 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                tab === 'users'
                  ? 'bg-[#FFFFFF] text-[#181818]'
                  : 'bg-[#202020] text-[#999999] hover:text-[#FFFFFF] border border-[#303030]'
              }`}
            >
              All Users ({users.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('communities')}
              className={`px-4 h-9 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                tab === 'communities'
                  ? 'bg-[#FFFFFF] text-[#181818]'
                  : 'bg-[#202020] text-[#999999] hover:text-[#FFFFFF] border border-[#303030]'
              }`}
            >
              Communities ({communities.length})
            </button>
          </div>

          {tab === 'characters' && (
            <section className="space-y-4">
              <div className="rounded-2xl bg-[#202020] border border-[#303030] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#FFFFFF]">
                    Virtual Character Accounts
                  </h2>
                  <p className="text-xs text-[#999999] mt-0.5">
                    Human-like member accounts that engage users, build connections, and never break character.
                  </p>
                </div>
                <PrimaryButton onClick={openCreateCharacterModal} className="shrink-0">
                  <Plus className="w-4 h-4" />
                  <span>Create Character</span>
                </PrimaryButton>
              </div>

              {loading && characters.length === 0 ? (
                <div className="rounded-2xl bg-[#202020] border border-[#303030] p-8 text-center text-sm text-[#999999]">
                  Loading virtual characters...
                </div>
              ) : characters.length === 0 ? (
                <div className="rounded-2xl bg-[#202020] border border-[#303030] p-8 text-center space-y-3">
                  <p className="text-sm font-medium text-[#FFFFFF]">
                    No virtual characters created yet
                  </p>
                  <p className="text-xs text-[#999999] max-w-md mx-auto">
                    Create a virtual character with a name, personality &amp; behavior, and API key to start engaging users naturally.
                  </p>
                  <div className="pt-1">
                    <PrimaryButton onClick={openCreateCharacterModal}>
                      <Plus className="w-4 h-4" />
                      <span>Create First Character</span>
                    </PrimaryButton>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {characters.map((vc) => (
                    <div
                      key={vc.id}
                      className="rounded-2xl bg-[#202020] border border-[#303030] p-4 sm:p-5 space-y-4"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                        <div className="flex items-start gap-3.5 min-w-0">
                          <UserAvatar
                            src={vc.avatar}
                            name={vc.fullName}
                            size="lg"
                            online={vc.isActive}
                          />
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-base font-semibold text-[#FFFFFF] truncate">
                                {vc.fullName}
                              </h3>
                              <span
                                className={`px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                                  vc.isActive
                                    ? 'bg-[#22C55E]/15 border-[#22C55E]/40 text-[#22C55E]'
                                    : 'bg-[#242424] border-[#303030] text-[#999999]'
                                }`}
                              >
                                {vc.isActive ? 'Active' : 'Paused'}
                              </span>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#242424] border border-[#303030] text-[11px] text-[#999999]">
                                <KeyRound className="w-3 h-3" />
                                {vc.hasApiKey
                                  ? `Key ${vc.apiKeyMasked}`
                                  : 'Server Default Key'}
                              </span>
                            </div>
                            <p className="text-xs text-[#999999]">
                              @{vc.username} · {vc.conversationCount} chat
                              {vc.conversationCount === 1 ? '' : 's'}
                              {vc.autoEngage ? ' · Group auto-engage on' : ''}
                              {vc.realisticSchedule ? ' · Daily busy/sleep schedule' : ''}
                            </p>
                            {vc.bio && (
                              <p className="text-xs text-[#FFFFFF]/80">{vc.bio}</p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 flex-wrap">
                          <button
                            type="button"
                            disabled={busyId === vc.id}
                            onClick={() => void handleEnterCharacterAccount(vc)}
                            className="h-9 px-3 rounded-xl bg-[#FFFFFF] text-[#181818] text-xs font-semibold hover:bg-[#E8E8E8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <LogIn className="w-3.5 h-3.5" />
                            <span>Enter Account</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === vc.id}
                            onClick={() => openConnectModal(vc)}
                            className="h-9 px-3 rounded-xl bg-[#242424] border border-[#303030] text-xs font-medium text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>Connect</span>
                          </button>
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#181818] border border-[#303030] p-3">
                        <p className="text-[11px] font-medium text-[#999999] uppercase tracking-wider mb-1">
                          Personality &amp; Behavior
                        </p>
                        <p className="text-xs text-[#FFFFFF]/90 whitespace-pre-wrap leading-relaxed">
                          {vc.personality}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                        <button
                          type="button"
                          disabled={busyId === vc.id}
                          onClick={() => void handleToggleCharacterActive(vc)}
                          className="h-8 px-3 rounded-lg bg-[#242424] border border-[#303030] text-xs text-[#999999] hover:text-[#FFFFFF] transition-colors cursor-pointer"
                        >
                          {vc.isActive ? 'Pause Replies' : 'Activate Replies'}
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openInsightsModal(vc)}
                            className="h-8 px-3 rounded-lg bg-[#242424] border border-[#303030] text-xs font-medium text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Brain className="w-3.5 h-3.5" />
                            <span>Mood &amp; Memory</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditCharacterModal(vc)}
                            className="h-8 px-3 rounded-lg bg-[#242424] border border-[#303030] text-xs font-medium text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCharacter(vc)}
                            aria-label={`Delete ${vc.fullName}`}
                            className="h-8 w-8 rounded-lg bg-[#242424] border border-[#303030] text-[#E5484D] hover:bg-[#E5484D]/15 flex items-center justify-center transition-colors cursor-pointer"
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
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#999999] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by name, username, phone, or email..."
                    className="w-full h-11 rounded-xl bg-[#202020] border border-[#303030] pl-10 pr-4 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1.5 bg-[#202020] border border-[#303030] rounded-xl p-1 shrink-0 overflow-x-auto">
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
                      className={`h-9 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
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
                    Loading users...
                  </div>
                ) : users.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#999999]">
                    No users found.
                  </div>
                ) : (
                  users.map((item) => {
                    const isSelf = item.id === currentUser.id;
                    const isAdmin = item.role === 'admin';
                    return (
                      <div
                        key={item.id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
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
                              <p className="text-sm font-semibold text-[#FFFFFF] truncate">
                                {item.fullName}
                              </p>
                              {isAdmin && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#22C55E]/15 border border-[#22C55E]/40 text-[11px] font-semibold text-[#22C55E]">
                                  <ShieldCheck className="w-3 h-3" />
                                  Admin
                                </span>
                              )}
                              {item.isVirtualCharacter && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#242424] border border-[#303030] text-[11px] text-[#999999]">
                                  <Sparkles className="w-3 h-3" />
                                  Character
                                </span>
                              )}
                              {isSelf && (
                                <span className="text-[11px] text-[#999999]">(You)</span>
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

                        <div className="flex items-center gap-2 shrink-0 flex-wrap">
                          {!isSelf && (
                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => void handleEnterUserAccount(item)}
                              className="h-8 px-3 rounded-lg bg-[#FFFFFF] text-[#181818] text-xs font-semibold hover:bg-[#E8E8E8] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <LogIn className="w-3.5 h-3.5" />
                              <span>Enter Account</span>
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
                                <span>Unverified</span>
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
                              {isAdmin ? 'Demote to User' : 'Make Admin'}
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
            <section className="rounded-2xl bg-[#202020] border border-[#303030] divide-y divide-[#303030] overflow-hidden">
              {communities.length === 0 ? (
                <div className="p-8 text-center text-sm text-[#999999]">
                  No communities created yet.
                </div>
              ) : (
                communities.map((comm) => (
                  <div
                    key={comm.id}
                    className="p-4 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-[#FFFFFF] truncate">
                          {comm.name}
                        </p>
                        <span className="px-2 py-0.5 rounded-md bg-[#242424] border border-[#303030] text-[11px] text-[#999999] capitalize">
                          {comm.privacy}
                        </span>
                      </div>
                      <p className="text-xs text-[#999999] mt-0.5 truncate">
                        {comm.memberCount} members
                        {comm.owner ? ` · Owner: @${comm.owner.username}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === comm.id}
                      onClick={() => setConfirmDeleteCommunity(comm)}
                      className="h-8 px-3 rounded-lg bg-[#242424] border border-[#303030] text-xs font-medium text-[#E5484D] hover:bg-[#E5484D]/15 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                ))
              )}
            </section>
          )}
        </div>
      </div>

      {/* Create / Edit Virtual Character Modal */}
      <Modal
        open={charModalOpen}
        onClose={() => setCharModalOpen(false)}
        title={editingChar ? `Edit ${editingChar.fullName}` : 'Create Virtual Character'}
      >
        <form onSubmit={handleSaveCharacter} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#999999] mb-1.5">
                Name *
              </label>
              <input
                type="text"
                required
                value={charName}
                onChange={(e) => setCharName(e.target.value)}
                placeholder="e.g. Riya Hasan"
                className="w-full h-10 rounded-xl bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#999999] mb-1.5">
                Username (optional)
              </label>
              <input
                type="text"
                value={charUsername}
                onChange={(e) => setCharUsername(e.target.value.toLowerCase())}
                placeholder="auto-generated if blank"
                className="w-full h-10 rounded-xl bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#999999] mb-1.5">
              Bio (visible on profile)
            </label>
            <input
              type="text"
              maxLength={200}
              value={charBio}
              onChange={(e) => setCharBio(e.target.value)}
              placeholder="Coffee lover, music addict, Dhaka"
              className="w-full h-10 rounded-xl bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#999999] mb-1.5">
              Personality &amp; Behavior *
            </label>
            <textarea
              required
              rows={4}
              value={charPersonality}
              onChange={(e) => setCharPersonality(e.target.value)}
              placeholder="Describe how this person talks, their hobbies, mood, language style (e.g. Banglish/English), and how they build friendships..."
              className="w-full rounded-xl bg-[#242424] border border-[#303030] p-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none resize-none"
            />
            <p className="text-[11px] text-[#999999] mt-1">
              They will always talk like a real person and never admit to being AI.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#999999] mb-1.5">
              Gemini API Key{' '}
              {editingChar?.hasApiKey
                ? `(Saved: ${editingChar.apiKeyMasked} — leave blank to keep)`
                : '(Optional if server key is set)'}
            </label>
            <div className="relative">
              <input
                type={showCharApiKey ? 'text' : 'password'}
                value={charApiKey}
                onChange={(e) => setCharApiKey(e.target.value)}
                placeholder={
                  editingChar?.hasApiKey
                    ? 'Enter new API key to replace...'
                    : 'AIza...'
                }
                autoComplete="off"
                className="w-full h-10 rounded-xl bg-[#242424] border border-[#303030] pl-3 pr-10 text-sm font-mono text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowCharApiKey((s) => !s)}
                aria-label={showCharApiKey ? 'Hide API key' : 'Show API key'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#999999] hover:text-[#FFFFFF] cursor-pointer"
              >
                {showCharApiKey ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between rounded-xl bg-[#242424] border border-[#303030] px-3.5 py-2.5 cursor-pointer">
            <div>
              <p className="text-xs font-medium text-[#FFFFFF]">
                Auto-engage in groups &amp; communities
              </p>
              <p className="text-[11px] text-[#999999]">
                Naturally join conversations even without direct @mentions
              </p>
            </div>
            <input
              type="checkbox"
              checked={charAutoEngage}
              onChange={(e) => setCharAutoEngage(e.target.checked)}
              className="w-4 h-4 accent-[#22C55E]"
            />
          </label>

          <label className="flex items-center justify-between rounded-xl bg-[#242424] border border-[#303030] px-3.5 py-2.5 cursor-pointer">
            <div>
              <p className="text-xs font-medium text-[#FFFFFF]">
                Daily busy &amp; sleep schedule
              </p>
              <p className="text-[11px] text-[#999999]">
                Step away during work or late-night sleep hours when not in an active chat
              </p>
            </div>
            <input
              type="checkbox"
              checked={charRealisticSchedule}
              onChange={(e) => setCharRealisticSchedule(e.target.checked)}
              className="w-4 h-4 accent-[#22C55E]"
            />
          </label>

          {editingChar && (
            <label className="flex items-center justify-between rounded-xl bg-[#242424] border border-[#303030] px-3.5 py-2.5 cursor-pointer">
              <div>
                <p className="text-xs font-medium text-[#FFFFFF]">Account Active</p>
                <p className="text-[11px] text-[#999999]">
                  Enable automatic human-like replies
                </p>
              </div>
              <input
                type="checkbox"
                checked={charIsActive}
                onChange={(e) => setCharIsActive(e.target.checked)}
                className="w-4 h-4 accent-[#22C55E]"
              />
            </label>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <PrimaryButton
              type="button"
              variant="secondary"
              onClick={() => setCharModalOpen(false)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton type="submit" loading={savingChar}>
              {editingChar ? 'Save Changes' : 'Create Character'}
            </PrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Build New Connection Modal */}
      <Modal
        open={connectChar !== null}
        onClose={() => setConnectChar(null)}
        title={`Connect ${connectChar?.fullName || ''}`}
      >
        <form onSubmit={handleBuildConnection} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setConnectMode('user')}
              className={`h-9 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                connectMode === 'user'
                  ? 'bg-[#FFFFFF] text-[#181818] border-[#FFFFFF]'
                  : 'bg-[#242424] text-[#999999] border-[#303030]'
              }`}
            >
              Message a User
            </button>
            <button
              type="button"
              onClick={() => setConnectMode('community')}
              className={`h-9 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                connectMode === 'community'
                  ? 'bg-[#FFFFFF] text-[#181818] border-[#FFFFFF]'
                  : 'bg-[#242424] text-[#999999] border-[#303030]'
              }`}
            >
              Join a Community
            </button>
          </div>

          {connectMode === 'user' ? (
            <>
              <div>
                <label className="block text-xs font-medium text-[#999999] mb-1.5">
                  Select User
                </label>
                <select
                  value={targetUserId}
                  onChange={(e) => setTargetUserId(e.target.value)}
                  className="w-full h-10 rounded-xl bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
                >
                  {connectableUsers.length === 0 ? (
                    <option value="">No users available</option>
                  ) : (
                    connectableUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName} (@{u.username})
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#999999] mb-1.5">
                  Opening Message (optional — auto-generated in character if blank)
                </label>
                <textarea
                  rows={3}
                  value={customStarter}
                  onChange={(e) => setCustomStarter(e.target.value)}
                  placeholder="Leave blank to let them say hi naturally in their own personality..."
                  className="w-full rounded-xl bg-[#242424] border border-[#303030] p-3 text-sm text-[#FFFFFF] placeholder:text-[#999999]/60 focus:border-[#FFFFFF]/50 focus:outline-none resize-none"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block text-xs font-medium text-[#999999] mb-1.5">
                Select Community
              </label>
              <select
                value={targetCommunityId}
                onChange={(e) => setTargetCommunityId(e.target.value)}
                className="w-full h-10 rounded-xl bg-[#242424] border border-[#303030] px-3 text-sm text-[#FFFFFF] focus:border-[#FFFFFF]/50 focus:outline-none"
              >
                {communities.length === 0 ? (
                  <option value="">No communities available</option>
                ) : (
                  communities.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.memberCount} members)
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <PrimaryButton
              type="button"
              variant="secondary"
              onClick={() => setConnectChar(null)}
            >
              Cancel
            </PrimaryButton>
            <PrimaryButton type="submit" loading={connecting}>
              {connectMode === 'user' ? 'Send Greeting' : 'Join Community'}
            </PrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Mood & Memory Insights Modal */}
      <Modal
        open={insightsChar !== null}
        onClose={() => setInsightsChar(null)}
        title={`${insightsChar?.fullName || 'Character'} — Mood & Memory`}
      >
        {insightsLoading ? (
          <div className="py-10 text-center text-sm text-[#999999]">
            Loading daily mood and memories...
          </div>
        ) : (
          <div className="space-y-5 max-h-[72vh] overflow-y-auto pr-1">
            {/* Consistent Daily Mood & Mini-Life Arc */}
            <div className="rounded-xl bg-[#242424] border border-[#303030] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sun className="w-4 h-4 text-[#22C55E]" />
                  <span className="text-xs font-semibold text-[#FFFFFF] uppercase tracking-wider">
                    Today&apos;s Mood &amp; Mini-Life
                  </span>
                </div>
                <button
                  type="button"
                  disabled={refreshingLife}
                  onClick={() => void handleRefreshDailyLife()}
                  className="h-7 px-2.5 rounded-lg bg-[#181818] border border-[#303030] text-[11px] font-medium text-[#FFFFFF] hover:bg-[#303030] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${refreshingLife ? 'animate-spin' : ''}`}
                  />
                  <span>{refreshingLife ? 'Refreshing...' : 'Refresh Day'}</span>
                </button>
              </div>

              {insightsData?.lifeState ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md bg-[#22C55E]/15 border border-[#22C55E]/40 text-xs font-semibold text-[#22C55E] capitalize">
                      {insightsData.lifeState.mood}
                    </span>
                    <span className="text-xs text-[#999999]">
                      {insightsData.lifeState.localDateKey}
                    </span>
                  </div>
                  {insightsData.lifeState.moodReason && (
                    <p className="text-xs text-[#FFFFFF]/90 leading-relaxed">
                      {insightsData.lifeState.moodReason}
                    </p>
                  )}
                  <div className="rounded-lg bg-[#181818] border border-[#303030] p-2.5">
                    <p className="text-[11px] font-medium text-[#999999] mb-0.5 capitalize">
                      Right now ({insightsData.lifeState.lastUpdatedBlock.replace('_', ' ')}
                      {insightsData.lifeState.currentActivityType
                        ? ` · ${insightsData.lifeState.currentActivityType}`
                        : ''}
                      {insightsData.lifeState.currentAvailability
                        ? ` · ${insightsData.lifeState.currentAvailability.replace('_', ' ')}`
                        : ''}
                      )
                    </p>
                    <p className="text-xs text-[#FFFFFF]">
                      {insightsData.lifeState.currentActivity}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded-lg bg-[#181818] border border-[#303030] p-2">
                      <span className="text-[#999999] font-medium">Morning: </span>
                      <span className="text-[#FFFFFF]/85">
                        {insightsData.lifeState.dailyArc.morning}
                      </span>
                    </div>
                    <div className="rounded-lg bg-[#181818] border border-[#303030] p-2">
                      <span className="text-[#999999] font-medium">Afternoon: </span>
                      <span className="text-[#FFFFFF]/85">
                        {insightsData.lifeState.dailyArc.afternoon}
                      </span>
                    </div>
                    <div className="rounded-lg bg-[#181818] border border-[#303030] p-2">
                      <span className="text-[#999999] font-medium">Evening: </span>
                      <span className="text-[#FFFFFF]/85">
                        {insightsData.lifeState.dailyArc.evening}
                      </span>
                    </div>
                    <div className="rounded-lg bg-[#181818] border border-[#303030] p-2">
                      <span className="text-[#999999] font-medium">Late Night: </span>
                      <span className="text-[#FFFFFF]/85">
                        {insightsData.lifeState.dailyArc.lateNight}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#999999]">
                  No daily state generated yet. Click Refresh Day to generate one.
                </p>
              )}
            </div>

            {/* Personal Mini-Memories */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <Brain className="w-4 h-4 text-[#FFFFFF]" />
                <span className="text-xs font-semibold text-[#FFFFFF] uppercase tracking-wider">
                  Personal Mini-Memories ({insightsData?.memories.length || 0})
                </span>
              </div>

              {!insightsData?.memories.length ? (
                <div className="rounded-xl bg-[#242424] border border-[#303030] p-4 text-center text-xs text-[#999999]">
                  No personal memories saved yet. As users chat with{' '}
                  {insightsChar?.fullName}, details like language style, nicknames, and life
                  updates appear here automatically.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {insightsData.memories.map((mem) => (
                    <div
                      key={mem.id}
                      className="rounded-xl bg-[#242424] border border-[#303030] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <UserAvatar
                            src={mem.peerAvatar || undefined}
                            name={mem.peerFullName}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#FFFFFF] truncate">
                              {mem.peerFullName}{' '}
                              {mem.nickname ? `(${mem.nickname})` : ''}
                            </p>
                            <p className="text-[11px] text-[#999999] truncate">
                              @{mem.peerUsername || 'user'} · {mem.preferredLanguage} ·{' '}
                              {mem.interactionCount} chats
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={clearingPeerId === mem.peerUserId}
                          onClick={() => void handleClearPeerMemory(mem.peerUserId)}
                          className="h-7 px-2.5 rounded-lg bg-[#181818] border border-[#303030] text-[11px] text-[#E5484D] hover:bg-[#E5484D]/15 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {clearingPeerId === mem.peerUserId ? 'Clearing...' : 'Clear'}
                        </button>
                      </div>

                      {mem.vibeNote && (
                        <p className="text-[11px] text-[#FFFFFF]/80 italic">
                          Vibe: {mem.vibeNote}
                        </p>
                      )}

                      {mem.facts.length > 0 && (
                        <ul className="space-y-1 pt-0.5">
                          {mem.facts.map((item, idx) => (
                            <li
                              key={`${mem.id}-${idx}`}
                              className="text-xs text-[#FFFFFF]/90 flex items-start gap-2"
                            >
                              <span className="px-1.5 py-0.5 rounded bg-[#181818] border border-[#303030] text-[10px] text-[#999999] shrink-0 uppercase">
                                {item.category}
                              </span>
                              <span className="leading-snug">{item.fact}</span>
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
        title="Delete Virtual Character"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999] leading-relaxed">
            Delete{' '}
            <span className="text-[#FFFFFF] font-medium">
              {confirmDeleteCharacter?.fullName}
            </span>{' '}
            (@{confirmDeleteCharacter?.username})?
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
              Delete Character
            </PrimaryButton>
          </div>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteUser !== null}
        onClose={() => setConfirmDeleteUser(null)}
        title="Delete User Account"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999] leading-relaxed">
            Delete{' '}
            <span className="text-[#FFFFFF] font-medium">
              {confirmDeleteUser?.fullName}
            </span>{' '}
            (@{confirmDeleteUser?.username})? This removes their account permanently.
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
              Delete User
            </PrimaryButton>
          </div>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteCommunity !== null}
        onClose={() => setConfirmDeleteCommunity(null)}
        title="Delete Community"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#999999] leading-relaxed">
            Delete community{' '}
            <span className="text-[#FFFFFF] font-medium">
              {confirmDeleteCommunity?.name}
            </span>
            ? All its messages and membership records will be removed.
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
              Delete Community
            </PrimaryButton>
          </div>
        </div>
      </Modal>
    </div>
  );
}
