/** Who put a booking into its category: the user, a payee the user had sorted before, or the model. */
export const assignmentSources = ['user', 'payee', 'model'] as const;
export type AssignmentSource = (typeof assignmentSources)[number];
export type AutomaticSource = Exclude<AssignmentSource, 'user'>;

/** What the model could do in a user's last run. */
export const sortingModels = ['notEnough', 'learning', 'suggests', 'sets', 'unavailable'] as const;
export type SortingModel = (typeof sortingModels)[number];

/** How many payees a user has to sort before the model runs. */
export const neededPayees = 20;
