import type { ConfigLoadProblem } from './config-loader';

export function configProblemMessage(problem: ConfigLoadProblem): string {
  switch (problem.kind) {
    case 'configUnreadable':
      return 'Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.';
    case 'configUnwritable':
      return 'Could not create config.yaml. The app needs write access to its directory.';
    case 'configMissing':
      return 'config.yaml does not exist yet. Start the app once to create it.';
    case 'configSyntaxInvalid':
      return 'config.yaml is not valid YAML with settings at the top level.';
    case 'configKeyUnknown':
      return 'config.yaml contains a setting the app does not know. Remove it.';
    case 'configVersionUnsupported':
      return 'config.yaml has a version this app does not support.';
    case 'configValueInvalid':
      return `config.yaml: ${problem.path} is missing or has an invalid value.`;
  }
}
