import { Router } from 'express';
import {
  blockVirtualCharacterUser,
  connectVirtualCharacterToUser,
  createVirtualCharacter,
  deleteAdminCommunity,
  deleteAdminGroup,
  deleteAdminUser,
  deleteVirtualCharacter,
  deleteVirtualCharacterMemory,
  enterUserAccount,
  enterVirtualCharacterAccount,
  getAdminCommunityDetail,
  getAdminGroupDetail,
  getAdminOverview,
  getVirtualCharacterInsights,
  joinVirtualCharacterToCommunity,
  listAdminCommunities,
  listAdminConversationMessages,
  listAdminGroups,
  listAdminUsers,
  listVirtualCharacters,
  refreshVirtualCharacterLife,
  unblockVirtualCharacterUser,
  updateAdminUser,
  updateVirtualCharacter,
} from '../controllers/adminController.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';
import { asyncHandler } from '../utils/errors.ts';

const router = Router();

router.use(requireAuth, requireAdmin);

router.get('/overview', asyncHandler(getAdminOverview));
router.get('/users', asyncHandler(listAdminUsers));
router.post('/users/:id/enter', asyncHandler(enterUserAccount));
router.patch('/users/:id', asyncHandler(updateAdminUser));
router.delete('/users/:id', asyncHandler(deleteAdminUser));
router.get('/communities', asyncHandler(listAdminCommunities));
router.get('/communities/:id', asyncHandler(getAdminCommunityDetail));
router.delete('/communities/:id', asyncHandler(deleteAdminCommunity));
router.get('/groups', asyncHandler(listAdminGroups));
router.get('/groups/:id', asyncHandler(getAdminGroupDetail));
router.delete('/groups/:id', asyncHandler(deleteAdminGroup));
router.get('/conversations/:id/messages', asyncHandler(listAdminConversationMessages));

router.get('/virtual-characters', asyncHandler(listVirtualCharacters));
router.post('/virtual-characters', asyncHandler(createVirtualCharacter));
router.patch('/virtual-characters/:id', asyncHandler(updateVirtualCharacter));
router.delete('/virtual-characters/:id', asyncHandler(deleteVirtualCharacter));
router.get(
  '/virtual-characters/:id/insights',
  asyncHandler(getVirtualCharacterInsights)
);
router.post(
  '/virtual-characters/:id/life-refresh',
  asyncHandler(refreshVirtualCharacterLife)
);
router.delete(
  '/virtual-characters/:id/memories/:peerUserId',
  asyncHandler(deleteVirtualCharacterMemory)
);
router.post(
  '/virtual-characters/:id/connect-user',
  asyncHandler(connectVirtualCharacterToUser)
);
router.post(
  '/virtual-characters/:id/join-community',
  asyncHandler(joinVirtualCharacterToCommunity)
);
router.post(
  '/virtual-characters/:id/enter',
  asyncHandler(enterVirtualCharacterAccount)
);
router.post(
  '/virtual-characters/:id/block-user',
  asyncHandler(blockVirtualCharacterUser)
);
router.delete(
  '/virtual-characters/:id/block-user/:userId',
  asyncHandler(unblockVirtualCharacterUser)
);

export default router;
