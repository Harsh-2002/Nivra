import { dataDir, sqlite } from "./db";
import { masterKey, seal, unseal } from "./encryption";
import { HttpError } from "./http";

export const OIDC_PROVIDER_ID = "oidc";
export const OIDC_CALLBACK_PATH = "/api/auth/callback/oidc";
export const DEFAULT_OIDC_DISPLAY_NAME = "Pocket ID";
export const DEFAULT_OIDC_SCOPES = ["openid", "profile", "email"];

const CONTEXT = "oidc-configuration:1";
const DISCOVERY_TIMEOUT_MS = 8000;
const MAX_DISCOVERY_BYTES = 512 * 1024;
const scopePattern = /^[A-Za-z0-9._:/-]+$/;

export type StoredOidcConfiguration = {
  enabled: boolean;
  displayName: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string[];
};

export type OidcUpdateInput = {
  revision: number;
  enabled: boolean;
  displayName: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  clearClientSecret?: boolean;
  scopes?: string[];
};

export type OidcAccountSso = {
  configured: boolean;
  enabled: boolean;
  displayName: string;
  issuer: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string[];
  redirectUri: string;
  revision: number;
  linked: boolean;
};

function parseStored(value: unknown): StoredOidcConfiguration {
  if (!value || typeof value !== "object")
    throw new Error("Invalid OIDC configuration.");
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.enabled !== "boolean" ||
    typeof candidate.displayName !== "string" ||
    typeof candidate.issuer !== "string" ||
    typeof candidate.clientId !== "string" ||
    typeof candidate.clientSecret !== "string" ||
    !Array.isArray(candidate.scopes) ||
    !candidate.scopes.every((scope) => typeof scope === "string")
  )
    throw new Error("Invalid OIDC configuration.");
  return {
    enabled: candidate.enabled,
    displayName: candidate.displayName,
    issuer: candidate.issuer,
    clientId: candidate.clientId,
    clientSecret: candidate.clientSecret,
    scopes: candidate.scopes as string[],
  };
}

function readStored(): {
  revision: number;
  config: StoredOidcConfiguration;
} | null {
  const row = sqlite()
    .prepare(
      "SELECT revision, configuration FROM oidc_configuration WHERE id=1",
    )
    .get() as { revision: number; configuration: Buffer } | undefined;
  if (!row) return null;
  const raw = unseal(row.configuration, masterKey(dataDir), CONTEXT).toString();
  return {
    revision: row.revision,
    config: parseStored(JSON.parse(raw)),
  };
}

export function oidcConfiguration(): StoredOidcConfiguration | null {
  return readStored()?.config ?? null;
}

export function oidcConfigurationForAuth(): StoredOidcConfiguration | null {
  try {
    const config = oidcConfiguration();
    if (!config?.enabled || !config.issuer || !config.clientId) return null;
    return config;
  } catch (error) {
    console.error("Nivra could not read OIDC configuration:", error);
    return null;
  }
}

export function oidcLinked(): boolean {
  return !!sqlite()
    .prepare("SELECT 1 FROM account WHERE provider_id=? LIMIT 1")
    .get(OIDC_PROVIDER_ID);
}

export function oidcLoginStatus(): { available: boolean; label: string } {
  try {
    const config = oidcConfiguration();
    const label = config?.displayName || DEFAULT_OIDC_DISPLAY_NAME;
    if (!config?.enabled || !config.issuer || !config.clientId)
      return { available: false, label };
    return { available: oidcLinked(), label };
  } catch {
    return { available: false, label: DEFAULT_OIDC_DISPLAY_NAME };
  }
}

export function oidcRedirectUri(origin: string) {
  return new URL(OIDC_CALLBACK_PATH, origin).href;
}

export function publicOidcConfiguration(origin: string): OidcAccountSso {
  const stored = readStored();
  const config = stored?.config;
  return {
    configured: !!config,
    enabled: config?.enabled ?? false,
    displayName: config?.displayName ?? DEFAULT_OIDC_DISPLAY_NAME,
    issuer: config?.issuer ?? "",
    clientId: config?.clientId ?? "",
    hasClientSecret: !!config?.clientSecret,
    scopes: config?.scopes ?? [...DEFAULT_OIDC_SCOPES],
    redirectUri: oidcRedirectUri(origin),
    revision: stored?.revision ?? 0,
    linked: oidcLinked(),
  };
}

function isLoopback(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function normalizeIssuer(raw: string) {
  const input = raw.trim();
  if (!input) return "";
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new HttpError(400, "Enter a valid issuer URL.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new HttpError(
      400,
      "Use an issuer URL without credentials, query parameters, or fragments.",
    );
  if (url.protocol === "http:" && !isLoopback(url.hostname))
    throw new HttpError(
      400,
      "OIDC issuers must use HTTPS outside localhost development.",
    );
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${pathname}`;
}

function normalizeScopes(scopes: string[] | undefined) {
  const values = scopes ?? [...DEFAULT_OIDC_SCOPES];
  if (!values.length)
    throw new HttpError(400, "Enter at least one OIDC scope.");
  if (values.length > 20)
    throw new HttpError(400, "Use at most 20 OIDC scopes.");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const scope = raw.trim();
    if (!scope || scope.length > 128 || !scopePattern.test(scope))
      throw new HttpError(
        400,
        "Scopes must be space-separated names containing letters, digits, or . _ : / -.",
      );
    if (!seen.has(scope)) {
      seen.add(scope);
      out.push(scope);
    }
  }
  if (!out.includes("openid"))
    throw new HttpError(400, "OIDC scopes must include openid.");
  return out;
}

function validateEndpoint(value: unknown, label: string) {
  if (typeof value !== "string")
    throw new HttpError(400, `OIDC discovery did not provide ${label}.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, `OIDC discovery provided an invalid ${label}.`);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new HttpError(400, `OIDC discovery provided an invalid ${label}.`);
  if (url.protocol === "http:" && !isLoopback(url.hostname))
    throw new HttpError(400, `OIDC discovery must use HTTPS for ${label}.`);
  return url;
}

async function validateDiscovery(issuer: string) {
  const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
  let response: Response;
  try {
    response = await fetch(discoveryUrl, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(
      400,
      "Could not reach the OIDC discovery document. Check the issuer URL and network access.",
    );
  }
  const declared = Number(response.headers.get("content-length") || 0);
  if (!response.ok || declared > MAX_DISCOVERY_BYTES)
    throw new HttpError(
      400,
      "The issuer URL did not provide a usable OIDC discovery document.",
    );
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new HttpError(400, "Could not read the OIDC discovery document.");
  }
  if (Buffer.byteLength(text) > MAX_DISCOVERY_BYTES)
    throw new HttpError(400, "The OIDC discovery document is too large.");
  let document: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error();
    document = parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(
      400,
      "The issuer URL did not return valid OIDC discovery JSON.",
    );
  }
  if (document.issuer !== issuer)
    throw new HttpError(
      400,
      "The discovery document issuer does not match the issuer URL.",
    );
  validateEndpoint(document.authorization_endpoint, "authorization_endpoint");
  validateEndpoint(document.token_endpoint, "token_endpoint");
  validateEndpoint(document.jwks_uri, "jwks_uri");
  if (document.userinfo_endpoint !== undefined)
    validateEndpoint(document.userinfo_endpoint, "userinfo_endpoint");
  if (document.end_session_endpoint !== undefined)
    validateEndpoint(document.end_session_endpoint, "end_session_endpoint");
  if (
    !Array.isArray(document.id_token_signing_alg_values_supported) ||
    !document.id_token_signing_alg_values_supported.length ||
    !document.id_token_signing_alg_values_supported.every(
      (algorithm) => typeof algorithm === "string" && algorithm,
    )
  )
    throw new HttpError(
      400,
      "The OIDC provider must advertise signed ID token algorithms.",
    );
}

function clearAuthState(database: ReturnType<typeof sqlite>) {
  database
    .prepare("DELETE FROM verification WHERE identifier LIKE 'auth-state:%'")
    .run();
}

function unlinkAccount(database: ReturnType<typeof sqlite>) {
  database
    .prepare("DELETE FROM account WHERE provider_id=?")
    .run(OIDC_PROVIDER_ID);
}

export async function updateOidcConfiguration(
  input: OidcUpdateInput,
  origin: string,
): Promise<OidcAccountSso> {
  const current = readStored();
  if ((current?.revision ?? 0) !== input.revision)
    throw new HttpError(
      409,
      "Single sign-on settings changed elsewhere. Reload and try again.",
    );
  const displayName = input.displayName.trim();
  if (!displayName || displayName.length > 80 || /[\r\n\x00]/.test(displayName))
    throw new HttpError(400, "Enter a display name up to 80 characters.");
  const issuer = normalizeIssuer(input.issuer);
  const clientId = input.clientId.trim();
  if (clientId.length > 512 || /[\r\n\x00]/.test(clientId))
    throw new HttpError(400, "Enter a valid client ID.");
  const scopes = normalizeScopes(input.scopes ?? current?.config.scopes);
  if (input.clearClientSecret && input.clientSecret)
    throw new HttpError(
      400,
      "Cannot set and clear the client secret at the same time.",
    );
  let clientSecret = current?.config.clientSecret ?? "";
  if (input.clearClientSecret) clientSecret = "";
  else if (input.clientSecret) {
    if (
      input.clientSecret.length > 4096 ||
      /[\r\n\x00]/.test(input.clientSecret)
    )
      throw new HttpError(400, "The client secret is invalid.");
    clientSecret = input.clientSecret;
  }
  if (input.enabled) {
    if (!issuer)
      throw new HttpError(
        400,
        "Enter the OIDC issuer URL before enabling single sign-on.",
      );
    if (!clientId)
      throw new HttpError(
        400,
        "Enter the OIDC client ID before enabling single sign-on.",
      );
    await validateDiscovery(issuer);
  } else if (issuer) {
    normalizeIssuer(issuer);
  }
  const next: StoredOidcConfiguration = {
    enabled: input.enabled,
    displayName,
    issuer,
    clientId,
    clientSecret,
    scopes,
  };
  const sealed = seal(
    Buffer.from(JSON.stringify(next)),
    masterKey(dataDir),
    CONTEXT,
  );
  const database = sqlite();
  const now = Date.now();
  database
    .transaction(() => {
      const row = database
        .prepare("SELECT revision FROM oidc_configuration WHERE id=1")
        .get() as { revision: number } | undefined;
      if ((row?.revision ?? 0) !== input.revision)
        throw new HttpError(
          409,
          "Single sign-on settings changed elsewhere. Reload and try again.",
        );
      if (row)
        database
          .prepare(
            "UPDATE oidc_configuration SET revision=revision+1, configuration=?, updated_at=? WHERE id=1 AND revision=?",
          )
          .run(sealed, now, input.revision);
      else
        database
          .prepare(
            "INSERT INTO oidc_configuration(id,revision,configuration,updated_at) VALUES(1,1,?,?)",
          )
          .run(sealed, now);
      if (
        current &&
        (current.config.issuer !== issuer ||
          current.config.clientId !== clientId)
      ) {
        unlinkAccount(database);
        clearAuthState(database);
      }
    })
    .immediate();
  return publicOidcConfiguration(origin);
}

export function deleteOidcConfiguration() {
  const database = sqlite();
  database
    .transaction(() => {
      database.prepare("DELETE FROM oidc_configuration WHERE id=1").run();
      unlinkAccount(database);
      clearAuthState(database);
    })
    .immediate();
}

export function unlinkOidcAccount() {
  const database = sqlite();
  database
    .transaction(() => {
      unlinkAccount(database);
      clearAuthState(database);
    })
    .immediate();
}

export function clearOidcProviderTokens() {
  sqlite()
    .prepare(
      "UPDATE account SET access_token=NULL, refresh_token=NULL, id_token=NULL, access_token_expires_at=NULL, refresh_token_expires_at=NULL WHERE provider_id=?",
    )
    .run(OIDC_PROVIDER_ID);
}
