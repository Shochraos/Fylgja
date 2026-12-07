import { signedInFailures } from './session-guard';
import { writeFailures } from './write-guards';

export const manualItemFailures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

export const manualBalanceFailures = [...manualItemFailures, 'dayInvalid', 'amountInvalid', 'manualLimitReached'] as const;
