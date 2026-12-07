import { eq } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import { type PhotoContentType, photoContentTypes } from '../profile/photo-format';
import type { Database } from './database';
import { hasPostgresError } from './postgres-errors';
import { requireReadCommitted } from './read-committed';
import { userPhotos } from './schema';

export interface StoredPhoto {
  readonly contentType: PhotoContentType;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface PhotoUpload {
  readonly contentType: PhotoContentType;
  readonly bytes: Uint8Array;
}

const readCommitted = { isolationLevel: 'read committed' } as const;
const missingUser = { sqlState: '23503', constraint: 'user_photos_user_id_users_id_fk' } as const;

function photoOf(contentType: string, bytes: Uint8Array): StoredPhoto {
  const known = photoContentTypes.find((type) => type === contentType);
  requireValid(known !== undefined, 'stateUnreadable');
  return { contentType: known, bytes: Uint8Array.from(bytes) };
}

export class PostgresUserPhotos {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async read(userId: string): Promise<StoredPhoto | undefined> {
    const [row] = await this.#db
      .select({ contentType: userPhotos.contentType, bytes: userPhotos.bytes })
      .from(userPhotos)
      .where(eq(userPhotos.userId, userId.toLowerCase()));
    return row === undefined ? undefined : photoOf(row.contentType, row.bytes);
  }

  async exists(userId: string): Promise<boolean> {
    const [row] = await this.#db.select({ userId: userPhotos.userId }).from(userPhotos).where(eq(userPhotos.userId, userId.toLowerCase()));
    return row !== undefined;
  }

  async replace(userId: string, photo: PhotoUpload, now: Date): Promise<'saved' | 'userMissing'> {
    const { contentType, bytes } = photo;
    try {
      return await this.#db.transaction(async (tx) => {
        await requireReadCommitted(tx);
        await tx
          .insert(userPhotos)
          .values({ userId: userId.toLowerCase(), contentType, bytes, updatedAt: now })
          .onConflictDoUpdate({ target: userPhotos.userId, set: { contentType, bytes, updatedAt: now } });
        return 'saved' as const;
      }, readCommitted);
    } catch (error) {
      if (hasPostgresError(error, missingUser)) return 'userMissing';
      throw error;
    }
  }

  remove(userId: string): Promise<void> {
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await tx.delete(userPhotos).where(eq(userPhotos.userId, userId.toLowerCase()));
    }, readCommitted);
  }
}
