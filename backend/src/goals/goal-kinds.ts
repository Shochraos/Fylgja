/** What counts towards a goal: one account's balance, tagged bookings on one account, or tagged payments that leave any account. */
export const goalKinds = ['balance', 'account', 'elsewhere'] as const;
export type GoalKind = (typeof goalKinds)[number];

/** Who tagged a booking to a goal: the user, the rule or the model. */
export const tagSources = ['user', 'rule', 'model'] as const;
export type TagSource = (typeof tagSources)[number];
export type AutomaticTagSource = Exclude<TagSource, 'user'>;

export const goalStatuses = ['unavailable', 'reached', 'overdue', 'behind', 'onTrack', 'open'] as const;
export type GoalStatus = (typeof goalStatuses)[number];

/** Whether the user has tagged enough bookings to a goal for more to be tagged automatically. */
export const automaticTagStates = ['notEnoughTags', 'active'] as const;
export type AutomaticTagState = (typeof automaticTagStates)[number];

export const maxGoalsPerUser = 50;

export const maxTaggedBookings = 500;

export const maxGoalAmount = 10n ** 12n;

export const latestTargetDay = '2099-12-31';
