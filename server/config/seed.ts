import bcrypt from 'bcryptjs';
import { env } from './env.ts';
import { User } from '../models/User.ts';

interface DemoUserSeed {
  fullName: string;
  username: string;
  phone: string;
  email: string;
  password: string;
  bio: string;
  role: 'user' | 'admin';
}

const DEMO_USERS: DemoUserSeed[] = [
  {
    fullName: 'Aarav Rahman',
    username: 'aarav_demo',
    phone: '01700000001',
    email: 'aarav.demo@blinkupz.app',
    password: 'Demo@1234',
    bio: 'Product designer & BlinkUpZ demo account.',
    role: 'user',
  },
  {
    fullName: 'Nadia Karim',
    username: 'nadia_demo',
    phone: '01800000002',
    email: 'nadia.demo@blinkupz.app',
    password: 'Demo@1234',
    bio: 'Full-stack developer & BlinkUpZ demo account.',
    role: 'user',
  },
];

// Precomputed bcrypt hash for the requested bootstrap admin account when ADMIN_PASSWORD env var is unset
const DEFAULT_BOOTSTRAP_ADMIN_HASH =
  '$2b$12$/MzBdmKZfPmNQu/ehoHqROHK9RuFxqc8MmnyECh2DHTPN912oS8ua';

let seeded = false;

async function ensureBootstrapAdmin(): Promise<void> {
  const phone = env.admin.phone;
  const email = env.admin.email;
  const username = env.admin.username;
  const fullName = env.admin.fullName || 'Saad';
  const passwordHash = env.admin.password
    ? await bcrypt.hash(env.admin.password, 12)
    : DEFAULT_BOOTSTRAP_ADMIN_HASH;

  const existing = await User.findOne({
    $or: [{ phone }, { username }, { email }],
  }).select('+passwordHash');

  if (!existing) {
    await User.create({
      fullName,
      username,
      phone,
      email,
      passwordHash,
      bio: 'BlinkUpZ Administrator',
      role: 'admin',
      isVerified: true,
      onlineStatus: false,
      lastSeen: new Date(),
    });
    return;
  }

  let changed = false;
  if (existing.role !== 'admin') {
    existing.role = 'admin';
    changed = true;
  }
  if (!existing.isVerified) {
    existing.isVerified = true;
    changed = true;
  }
  if (env.admin.password) {
    existing.passwordHash = passwordHash;
    changed = true;
  }
  if (changed) {
    await existing.save();
  }
}

export async function ensureDemoUsers(): Promise<void> {
  if (seeded) return;

  await ensureBootstrapAdmin();

  for (const entry of DEMO_USERS) {
    const existing = await User.findOne({
      $or: [
        { username: entry.username },
        { phone: entry.phone },
        { email: entry.email },
      ],
    }).select('_id');

    if (!existing) {
      const passwordHash = await bcrypt.hash(entry.password, 12);
      await User.create({
        fullName: entry.fullName,
        username: entry.username,
        phone: entry.phone,
        email: entry.email,
        passwordHash,
        bio: entry.bio,
        role: entry.role,
        isVerified: true,
        onlineStatus: false,
        lastSeen: new Date(),
      });
    }
  }

  seeded = true;
}
