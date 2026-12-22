/** What counts towards a goal: one account's balance, tagged bookings on one account, or tagged payments that leave any account. */
export const goalKinds = ['balance', 'account', 'elsewhere'] as const;
export type GoalKind = (typeof goalKinds)[number];

export const tagSources = ['user', 'rule'] as const;
export type TagSource = (typeof tagSources)[number];

export const goalStatuses = ['unavailable', 'reached', 'overdue', 'behind', 'onTrack', 'open'] as const;
export type GoalStatus = (typeof goalStatuses)[number];

export const goalRuleStates = ['notEnoughTags', 'active'] as const;
export type GoalRuleState = (typeof goalRuleStates)[number];

export const maxGoalsPerUser = 50;

export const maxTaggedBookings = 500;

export const maxGoalAmount = 10n ** 12n;

export const latestTargetDay = '2099-12-31';
