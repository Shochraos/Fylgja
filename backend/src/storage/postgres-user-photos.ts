import { eq } from 'drizzle-orm';
import { type PhotoContentType, photoContentTypes } from '../profile/photo-format';
import type { Database } from './database';
import { requireReadCommitted } from './read-committed';
import { userPhotos } from './schema';

export interface StoredPhoto {
  readonly contentType: PhotoContentType;
  readonly bytes: Uint8Array;
}

const readCommitted = { isolationLevel: 'read committed' } as const;

function photoOf(contentType: string, bytes: Uint8Array): StoredPhoto | undefined {
  const known = photoContentTypes.find((type) => type === contentType);
  return known === undefined ? undefined : { contentType: known, bytes: Uint8Array.from(bytes) };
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

  replace(userId: string, photo: StoredPhoto, now: Date): Promise<void> {
    const { contentType, bytes } = photo;
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await tx
        .insert(userPhotos)
        .values({ userId: userId.toLowerCase(), contentType, bytes, updatedAt: now })
        .onConflictDoUpdate({ target: userPhotos.userId, set: { contentType, bytes, updatedAt: now } });
    }, readCommitted);
  }

  remove(userId: string): Promise<void> {
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      await tx.delete(userPhotos).where(eq(userPhotos.userId, userId.toLowerCase()));
    }, readCommitted);
  }
}
