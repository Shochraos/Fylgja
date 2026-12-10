import * as oauth from 'oauth4webapi';

export interface OidcProvider {
  readonly issuer: string;
  readonly server: oauth.AuthorizationServer;
}

export interface OidcClientConfig {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface AuthorizationParams {
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

export interface CallbackParams {
  readonly callbackUrl: URL;
  readonly redirectUri: string;
  readonly expectedState: string;
  readonly expectedNonce: string;
  readonly codeVerifier: string;
}

export interface OidcClaims {
  readonly issuer: string;
  readonly subject: string;
  readonly preferredUsername: unknown;
  readonly name: unknown;
}

export interface OidcClientOptions {
  readonly allowInsecureRequests?: boolean;
  readonly clock?: () => number;
}

interface CachedProvider {
  readonly provider: OidcProvider;
  readonly fetchedAt: number;
}

const discoveryCacheMs = 600_000;
const failureCacheMs = 30_000;
const requestTimeoutMs = 10_000;
const scope = 'openid profile';

export class OidcClient {
  readonly #insecure: boolean;
  readonly #clock: () => number;
  readonly #cache = new Map<string, CachedProvider>();
  readonly #failedAt = new Map<string, number>();
  readonly #pending = new Map<string, Promise<OidcProvider | 'oidcDiscoveryFailed'>>();

  constructor(options: OidcClientOptions = {}) {
    this.#insecure = options.allowInsecureRequests === true;
    this.#clock = options.clock ?? Date.now;
  }

  #requestOptions() {
    return { signal: () => AbortSignal.timeout(requestTimeoutMs), [oauth.allowInsecureRequests]: this.#insecure };
  }

  async discover(issuer: URL): Promise<OidcProvider | 'oidcDiscoveryFailed'> {
    const now = this.#clock();
    const cached = this.#cache.get(issuer.href);
    if (cached !== undefined && now - cached.fetchedAt < discoveryCacheMs) return cached.provider;
    const provider = await this.#fetchProvider(issuer);
    if (provider === 'oidcDiscoveryFailed') {
      this.#failedAt.set(issuer.href, this.#clock());
      return provider;
    }
    this.#failedAt.delete(issuer.href);
    this.#cache.set(issuer.href, { provider, fetchedAt: now });
    return provider;
  }

  discoverForFlow(issuer: URL): Promise<OidcProvider | 'oidcDiscoveryFailed'> {
    const failedAt = this.#failedAt.get(issuer.href);
    if (failedAt !== undefined && this.#clock() - failedAt < failureCacheMs) return Promise.resolve('oidcDiscoveryFailed');
    const pending = this.#pending.get(issuer.href);
    if (pending !== undefined) return pending;
    const started = this.discover(issuer).finally(() => this.#pending.delete(issuer.href));
    this.#pending.set(issuer.href, started);
    return started;
  }

  async #fetchProvider(issuer: URL): Promise<OidcProvider | 'oidcDiscoveryFailed'> {
    try {
      const response = await oauth.discoveryRequest(issuer, this.#requestOptions());
      const server = await oauth.processDiscoveryResponse(issuer, response);
      if (server.authorization_endpoint === undefined || server.token_endpoint === undefined) return 'oidcDiscoveryFailed';
      return { issuer: server.issuer, server };
    } catch {
      return 'oidcDiscoveryFailed';
    }
  }

  async authorizationUrl(provider: OidcProvider, client: OidcClientConfig, params: AuthorizationParams): Promise<URL> {
    const url = new URL(provider.server.authorization_endpoint ?? '');
    url.searchParams.set('client_id', client.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scope);
    url.searchParams.set('state', params.state);
    url.searchParams.set('nonce', params.nonce);
    url.searchParams.set('code_challenge', await oauth.calculatePKCECodeChallenge(params.codeVerifier));
    url.searchParams.set('code_challenge_method', 'S256');
    return url;
  }

  async completeCallback(provider: OidcProvider, client: OidcClientConfig, params: CallbackParams): Promise<OidcClaims | 'oidcRejected'> {
    const metadata: oauth.Client = { client_id: client.clientId };
    try {
      const callback = oauth.validateAuthResponse(provider.server, metadata, params.callbackUrl, params.expectedState);
      const response = await oauth.authorizationCodeGrantRequest(
        provider.server,
        metadata,
        oauth.ClientSecretPost(client.clientSecret),
        callback,
        params.redirectUri,
        params.codeVerifier,
        this.#requestOptions(),
      );
      const tokens = await oauth.processAuthorizationCodeResponse(provider.server, metadata, response, {
        expectedNonce: params.expectedNonce,
        requireIdToken: true,
      });
      const claims = oauth.getValidatedIdTokenClaims(tokens);
      if (claims === undefined) return 'oidcRejected';
      return { issuer: claims.iss, subject: claims.sub, preferredUsername: claims.preferred_username, name: claims.name };
    } catch {
      return 'oidcRejected';
    }
  }
}
