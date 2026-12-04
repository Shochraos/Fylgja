export type AuthFailure =
  | 'usernameInvalid'
  | 'passwordInvalid'
  | 'displayNameInvalid'
  | 'usernameTaken'
  | 'setupClosed'
  | 'registrationClosed'
  | 'credentialsRejected'
  | 'accountDisabled'
  | 'tooManyAttempts'
  | 'currentPasswordRejected';
