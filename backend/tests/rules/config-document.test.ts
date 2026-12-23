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
  'fints:',
  '  productId: null',
  'registration:',
  '  open: false',
  'forecast:',
  '  model: true',
  'oidc: null',
  '',
].join('\n');

const sealedSecret = Uint8Array.from({ length: 40 }, (_, index) => (index === 0 ? 1 : index * 7));

const fullConfig: AppConfig = {
  productId: 'ABC_123-x',
  registrationOpen: true,
  forecastModel: false,
  oidc: {
    issuer: 'https://id.example.com/realms/home',
    clientId: 'fylgja',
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
    fints: { productId: null },
    registration: { open: false },
    forecast: { model: false },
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
  test('serializes the default to the pinned text and parses it back', () => {
    expect(serializeConfigDocument(defaultAppConfig)).toBe(canonicalDefault);
    expect(parseConfigDocument(canonicalDefault)).toEqual(defaultAppConfig);
  });

  test('round-trips a full OIDC config in key order and re-serializes it unchanged', () => {
    const text = serializeConfigDocument(fullConfig);
    const again = parseConfigDocument(text);
    expect(again).toEqual(fullConfig);
    expect(text.indexOf('version')).toBeLessThan(text.indexOf('fints'));
    expect(text.indexOf('issuer')).toBeLessThan(text.indexOf('clientId'));
    expect(text.indexOf('label')).toBeLessThan(text.indexOf('clientSecret'));
    expect('kind' in again).toBe(false);
    expect(serializeConfigDocument(again as AppConfig)).toBe(text);
  });

  test('accepts hand-edited YAML: comments, anchors and aliases', () => {
    const commented = canonicalDefault.concat('# note\n');
    expect(parseConfigDocument(commented)).toEqual(defaultAppConfig);
    const anchored = canonicalDefault.replace('fints:\n  productId: null', 'fints: &f\n  productId: null');
    expect(parseConfigDocument(anchored)).toEqual(defaultAppConfig);
  });
});

describe('files of release 1.1', () => {
  test('a file without the forecast section loads with the model on and is saved with the section', () => {
    const before = canonicalDefault.replace('forecast:\n  model: true\n', '');
    expect(before).not.toBe(canonicalDefault);
    const loaded = parseConfigDocument(before);
    expect(loaded).toEqual(defaultAppConfig);
    expect(serializeConfigDocument(loaded as AppConfig)).toBe(canonicalDefault);
  });
});

describe('syntax', () => {
  test('refuses text that is not YAML or whose top level is not one mapping', () => {
    expect(parseConfigDocument('fints: [')).toEqual({ kind: 'configSyntaxInvalid' });
    for (const text of ['- 1\n- 2', 'scalar', 'null', '', '42', '---\nversion: 1\n---\nversion: 1']) {
      expect(parseConfigDocument(text)).toEqual({ kind: 'configSyntaxInvalid' });
    }
  });
});

describe('unknown keys', () => {
  test('refuses an unknown key at the top level and in every section', () => {
    const documents = [
      documentWith({ leakedsecretkey: 1 }),
      documentWith({ fints: { productId: null, leakedsecretkey: 1 } }),
      documentWith({ registration: { open: false, leakedsecretkey: 1 } }),
      documentWith({ forecast: { model: true, leakedsecretkey: 1 } }),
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
    [{ fints: { productId: 'bad!' } }, 'fints.productId'],
    [{ fints: null }, 'fints'],
    [{ registration: { open: 1 } }, 'registration.open'],
    [{ registration: [] }, 'registration'],
    [{ forecast: {} }, 'forecast.model'],
    [{ forecast: { model: 'yes' } }, 'forecast.model'],
    [{ forecast: null }, 'forecast'],
    [{ oidc: { ...validOidc, issuer: 'ftp://x' } }, 'oidc.issuer'],
    [{ oidc: { ...validOidc, issuer: 'https://user:pass@id.example.com/' } }, 'oidc.issuer'],
    [{ oidc: { ...validOidc, issuer: 'https://id.example.com/?a=b' } }, 'oidc.issuer'],
    [{ oidc: { ...validOidc, clientId: '' } }, 'oidc.clientId'],
    [{ oidc: { ...validOidc, label: longLabel } }, 'oidc.label'],
    [{ oidc: { ...validOidc, clientSecret: 'not base64!' } }, 'oidc.clientSecret'],
    [{ oidc: { ...validOidc, clientSecret: shortSecret } }, 'oidc.clientSecret'],
    [{ oidc: 'none' }, 'oidc'],
  ];

  test('names the path of every invalid value', () => {
    for (const [overrides, path] of cases) {
      expect({ overrides, problem: parsed(documentWith(overrides)) }).toEqual({ overrides, problem: { kind: 'configValueInvalid', path } });
    }
  });
});

describe('missing keys', () => {
  const full = documentWith({});
  const topLevel: ConfigPath[] = ['fints', 'registration', 'oidc'];
  const nested: ConfigPath[] = ['fints.productId', 'registration.open', 'oidc.issuer', 'oidc.clientId', 'oidc.label', 'oidc.clientSecret'];

  test('names every missing section and nested key by its path', () => {
    for (const key of topLevel) {
      expect(parsed(withoutKey(full, key))).toEqual({ kind: 'configValueInvalid', path: key });
    }
    for (const path of nested) {
      const [section = '', key = ''] = path.split('.');
      const document = documentWith({ [section]: withoutKey(full[section] as Record<string, unknown>, key) });
      expect(parsed(document)).toEqual({ kind: 'configValueInvalid', path });
    }
  });
});
