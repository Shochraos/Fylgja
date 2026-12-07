export type AccessRole = 'owner' | 'viewer';

export interface AccessStore {
  accountRole(userId: string, accountId: string): Promise<AccessRole | undefined>;
  depotRole(userId: string, depotId: string): Promise<AccessRole | undefined>;
  manualAccountRole(userId: string, accountId: string): Promise<AccessRole | undefined>;
  manualBankRole(userId: string, bankId: string): Promise<AccessRole | undefined>;
}

export function canRead(role: AccessRole | undefined): role is AccessRole {
  return role === 'owner' || role === 'viewer';
}
