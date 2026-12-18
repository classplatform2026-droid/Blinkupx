import { Router } from 'express';
import {
  connectVirtualCharacterToUser,
  createVirtualCharacter,
  deleteAdminCommunity,
  deleteAdminUser,
  deleteVirtualCharacter,
  deleteVirtualCharacterMemory,
  enterUserAccount,
  enterVirtualCharacterAccount,
  getAdminOverview,
  getVirtualCharacterInsights,
  joinVirtualCharacterToCommunity,
  listAdminCommunities,
  listAdminUsers,
  listVirtualCharacters,
  refreshVirtualCharacterLife,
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
router.delete('/communities/:id', asyncHandler(deleteAdminCommunity));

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

export default router;
