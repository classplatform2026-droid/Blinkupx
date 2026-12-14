import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { env } from './env.ts';
import { ensureDemoUsers } from './seed.ts';

let memoryServer: MongoMemoryServer | null = null;
let connectionPromise: Promise<typeof mongoose> | null = null;
let activeDbMode: 'configured' | 'local-fallback' | 'offline' = env.mongodbUri
  ? 'configured'
  : 'local-fallback';

export function getActiveDbMode() {
  return activeDbMode;
}

async function startLocalMongo(): Promise<string> {
  const dbPath = path.resolve(process.cwd(), '.data', 'mongodb');
  fs.mkdirSync(dbPath, { recursive: true });
  try {
    memoryServer = await MongoMemoryServer.create({
      instance: {
        dbPath,
        storageEngine: 'wiredTiger',
      },
    });
  } catch {
    memoryServer = await MongoMemoryServer.create();
  }
  return memoryServer.getUri();
}

export async function connectDatabase(): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }
  if (connectionPromise) {
    return connectionPromise;
  }

  connectionPromise = (async () => {
    mongoose.set('strictQuery', true);

    if (env.mongodbUri) {
      try {
        console.log('[DB] Connecting to configured MONGODB_URI');
        const conn = await mongoose.connect(env.mongodbUri, {
          autoIndex: true,
          serverSelectionTimeoutMS: 3500,
          connectTimeoutMS: 3500,
        });
        activeDbMode = 'configured';
        console.log('[DB] MongoDB connected');
        await ensureDemoUsers();
        console.log('[DB] Demo users verified in database');
        return conn;
      } catch (err) {
        console.warn(
          '[DB] Configured MONGODB_URI unreachable — falling back to local mongodb-memory-server:',
          err instanceof Error ? err.message : err
        );
        await mongoose.disconnect().catch(() => {});
      }
    }

    try {
      const localUri = await startLocalMongo();
      console.log('[DB] Using local MongoDB instance via mongodb-memory-server');
      const conn = await mongoose.connect(localUri, {
        autoIndex: true,
      });
      activeDbMode = 'local-fallback';
      console.log('[DB] MongoDB connected');
      await ensureDemoUsers();
      console.log('[DB] Demo users verified in database');
      return conn;
    } catch (localErr) {
      activeDbMode = 'offline';
      mongoose.set('bufferCommands', false);
      console.warn(
        '[DB] MongoDB unavailable — running in degraded offline mode:',
        localErr instanceof Error ? localErr.message : localErr
      );
      return mongoose;
    }
  })();

  try {
    return await connectionPromise;
  } catch (error) {
    connectionPromise = null;
    throw error;
  }
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}
