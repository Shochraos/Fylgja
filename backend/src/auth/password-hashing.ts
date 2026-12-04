import { normalizePassword } from './password-policy';

const dummyHash = '$argon2id$v=19$m=65536,t=2,p=1$NN6YJLD/kK+xBmIO1ZUJf3UCMFxod6wHG6MKsL9EgmI$OFjb3an+t03b8x++EVMJlBjVgNL6FulmnQHQz3vJy4k';

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(normalizePassword(password), { algorithm: 'argon2id' });
}

async function verifiesAgainst(password: string, hash: string): Promise<boolean> {
  try {
    return await Bun.password.verify(normalizePassword(password), hash);
  } catch {
    return false;
  }
}

export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (hash === null) {
    await Bun.password.verify(normalizePassword(password), dummyHash);
    return false;
  }
  return verifiesAgainst(password, hash);
}
