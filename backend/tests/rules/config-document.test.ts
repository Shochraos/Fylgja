import { describe, expect, test } from 'bun:test';
import { type AppConfig, defaultAppConfig } from '../../src/config/app-config';
import {
  type ConfigDocumentProblem,
  type ConfigPath,
  parseConfigDocument,
  serializeConfigDocument,
} from '../../src/config/config-document';
import { configProblemMessage } from '../../src/config/config-messages';

const canonicalDefault = [
  'version: 1',
  'sync:',
  '  enabled: true',
  '  time: 06:00',
  'fints:',
  '  productId: null',
  'registration:',
  '  open: false',
  'oidc: null',
  '',
].join('\n');

const sealedSecret = Uint8Array.from({ length: 40 }, (_, index) => (index === 0 ? 1 : index * 7));

const fullConfig: AppConfig = {
  sync: { enabled: false, time: { hour: 23, minute: 5 } },
  productId: 'ABC_123-x',
  registrationOpen: true,
  oidc: {
    issuer: 'https://id.example.com/realms/home',
    clientId: 'finance-tracker',
    clientSecretCiphertext: sealedSecret,
    label: 'Home ID: sign in',
  },
};

const validOidc = {
  issuer: 'https://id.example.com/',
  clientId: 'finance',
  label: 'Home',
  clientSecret: Buffer.from(sealedSecret).toString('base64'),
};

function documentWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    version: 1,
    sync: { enabled: true, time: '06:00' },
    fints: { productId: null },
    registration: { open: false },
    oidc: validOidc,
    ...overrides,
  };
}

function parsed(document: unknown) {
  return parseConfigDocument(Bun.YAML.stringify(document, null, 2));
}

function withoutKey(record: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

describe('canonical form', () => {
  test('serializes the default to the pinned text', () => {
    expect(serializeConfigDocument(defaultAppConfig)).toBe(canonicalDefault);
  });

  test('parses the default text back to the default', () => {
    expect(parseConfigDocument(canonicalDefault)).toEqual(defaultAppConfig);
  });

  test('round-trips a full OIDC config', () => {
    const text = serializeConfigDocument(fullConfig);
    expect(parseConfigDocument(text)).toEqual(fullConfig);
    expect(text.indexOf('version')).toBeLessThan(text.indexOf('sync'));
    expect(text.indexOf('issuer')).toBeLessThan(text.indexOf('clientId'));
    expect(text.indexOf('label')).toBeLessThan(text.indexOf('clientSecret'));
  });

  test('re-serializing parsed text is stable', () => {
    const text = serializeConfigDocument(fullConfig);
    const again = parseConfigDocument(text);
    expect('kind' in again).toBe(false);
    expect(serializeConfigDocument(again as AppConfig)).toBe(text);
  });

  test('accepts the quoted time of the spec example and hand-edit comments', () => {
    const text = canonicalDefault.replace('time: 06:00', 'time: "06:00"').concat('# note\n');
    expect(parseConfigDocument(text)).toEqual(defaultAppConfig);
  });

  test('accepts anchors and aliases', () => {
    const text = canonicalDefault.replace('fints:\n  productId: null', 'fints: &f\n  productId: null');
    expect(parseConfigDocument(text)).toEqual(defaultAppConfig);
  });
});

describe('syntax', () => {
  test('refuses text that is not YAML', () => {
    expect(parseConfigDocument('sync: [')).toEqual({ kind: 'configSyntaxInvalid' });
  });

  test('refuses a top level that is not a mapping', () => {
    for (const text of ['- 1\n- 2', 'scalar', 'null', '', '42', '---\nversion: 1\n---\nversion: 1']) {
      expect(parseConfigDocument(text)).toEqual({ kind: 'configSyntaxInvalid' });
    }
  });
});

describe('unknown keys', () => {
  test('refuses an unknown key at the top level and in every section', () => {
    const documents = [
      documentWith({ leakedsecretkey: 1 }),
      documentWith({ sync: { enabled: true, time: '06:00', leakedsecretkey: 1 } }),
      documentWith({ fints: { productId: null, leakedsecretkey: 1 } }),
      documentWith({ registration: { open: false, leakedsecretkey: 1 } }),
      documentWith({ oidc: { ...validOidc, leakedsecretkey: 1 } }),
    ];
    for (const document of documents) {
      const problem = parsed(document);
      expect(problem).toEqual({ kind: 'configKeyUnknown' });
      expect(JSON.stringify(problem)).not.toContain('leakedsecretkey');
      expect(configProblemMessage(problem as ConfigDocumentProblem)).not.toContain('leakedsecretkey');
    }
  });
});

describe('version', () => {
  test('refuses a version other than 1', () => {
    expect(parsed(documentWith({ version: 2 }))).toEqual({ kind: 'configVersionUnsupported' });
    expect(parsed(documentWith({ version: '1' }))).toEqual({ kind: 'configVersionUnsupported' });
  });

  test('reports a missing version', () => {
    expect(parsed(withoutKey(documentWith({}), 'version'))).toEqual({ kind: 'configValueInvalid', path: 'version' });
  });
});

describe('invalid values', () => {
  const longLabel = 'x'.repeat(101);
  const shortSecret = Buffer.from(new Uint8Array(28).fill(1)).toString('base64');
  const cases: [Record<string, unknown>, ConfigPath][] = [
    [{ sync: { enabled: true, time: '6:00' } }, 'sync.time'],
    [{ sync: { enabled: true, time: '24:00' } }, 'sync.time'],
    [{ sync: { enabled: true, time: 600 } }, 'sync.time'],
    [{ sync: { enabled: 'yes', time: '06:00' } }, 'sync.enabled'],
    [{ sync: 'daily' }, 'sync'],
    [{ fints: { productId: 'bad!' } }, 'fints.productId'],
    [{ fints: null }, 'fints'],
    [{ registration: { open: 1 } }, 'registration.open'],
    [{ registration: [] }, 'registration'],
    [{ oidc: { ...validOidc, issuer: 'ftp://x' } }, 'oidc.issuer'],
    [{ oidc: { ...validOidc, issuer: 'https://user:pass@id.example.com/' } }, 'oidc.issuer'],
    [{ oidc: { ...validOidc, issuer: 'https://id.example.com/?a=b' } }, 'oidc.issuer'],
    [{ oidc: { ...validOidc, clientId: '' } }, 'oidc.clientId'],
    [{ oidc: { ...validOidc, label: longLabel } }, 'oidc.label'],
    [{ oidc: { ...validOidc, clientSecret: 'not base64!' } }, 'oidc.clientSecret'],
    [{ oidc: { ...validOidc, clientSecret: shortSecret } }, 'oidc.clientSecret'],
    [{ oidc: 'none' }, 'oidc'],
  ];

  for (const [overrides, path] of cases) {
    test(`names ${path} for ${JSON.stringify(overrides).slice(0, 60)}`, () => {
      expect(parsed(documentWith(overrides))).toEqual({ kind: 'configValueInvalid', path });
    });
  }
});

describe('missing keys', () => {
  const full = documentWith({});
  const topLevel: ConfigPath[] = ['sync', 'fints', 'registration', 'oidc'];
  for (const key of topLevel) {
    test(`names ${key} when it is missing`, () => {
      expect(parsed(withoutKey(full, key))).toEqual({ kind: 'configValueInvalid', path: key });
    });
  }

  const nested: ConfigPath[] = [
    'sync.enabled',
    'sync.time',
    'fints.productId',
    'registration.open',
    'oidc.issuer',
    'oidc.clientId',
    'oidc.label',
    'oidc.clientSecret',
  ];
  for (const path of nested) {
    test(`names ${path} when it is missing`, () => {
      const [section = '', key = ''] = path.split('.');
      const document = documentWith({ [section]: withoutKey(full[section] as Record<string, unknown>, key) });
      expect(parsed(document)).toEqual({ kind: 'configValueInvalid', path });
    });
  }
});
