import crypto from 'node:crypto';
import { normalizeComparePath } from './environment.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function extractHostname(hostHeader = '') {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return { hostname: '', port: '' };
  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']');
    if (closeIdx < 0) return { hostname: raw, port: '' };
    const hostname = raw.slice(0, closeIdx + 1);
    const rest = raw.slice(closeIdx + 1);
    const port = rest.startsWith(':') ? rest.slice(1) : '';
    return { hostname, port };
  }
  const colonIdx = raw.lastIndexOf(':');
  if (colonIdx > 0 && !raw.includes('::')) {
    return { hostname: raw.slice(0, colonIdx), port: raw.slice(colonIdx + 1) };
  }
  return { hostname: raw, port: '' };
}

function isLoopbackHostname(hostname = '') {
  const clean = String(hostname || '').trim().toLowerCase();
  return LOOPBACK_HOSTS.has(clean);
}

/**
 * Enforces that the local server only binds to loopback interfaces (`127.0.0.1`, `localhost`, or `::1`).
 */
export function assertLoopbackHost(host = '127.0.0.1') {
  const clean = String(host || '').trim().toLowerCase();
  if (!isLoopbackHostname(clean)) {
    throw new Error(
      `Refusing to bind to "${host}". For your security, Antigravity Manager only binds to loopback addresses (127.0.0.1, localhost, or ::1).`
    );
  }
  return clean;
}

/**
 * Verifies a request carries the runtime Antigravity sidecar UI token via header or query string.
 */
export function matchesSidecarToken(req, sidecarToken = '') {
  const expected = typeof sidecarToken === 'string' ? sidecarToken.trim() : '';
  if (!expected) return false;
  const headers = req?.headers || {};
  const rawHeader = headers['x-sidecar-token'];
  let provided = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!provided && req?.url) {
    try {
      const parsedUrl = new URL(String(req.url), 'http://127.0.0.1');
      provided = parsedUrl.searchParams.get('token') || '';
    } catch {
      provided = '';
    }
  }
  const cleanProvided = typeof provided === 'string' ? provided.trim() : '';
  if (!cleanProvided) return false;
  const a = Buffer.from(cleanProvided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Blocks cross-origin or DNS-rebinding mutating HTTP requests (POST/PUT/DELETE/PATCH).
 */
export function validateMutatingRequestOrigin(req, boundPort, { sidecarToken = '' } = {}) {
  const headers = req?.headers || {};
  const tokenAuthenticated = matchesSidecarToken(req, sidecarToken);

  const hostHeader = headers.host;
  if (hostHeader) {
    const { hostname, port } = extractHostname(hostHeader);
    if (!isLoopbackHostname(hostname)) {
      return {
        ok: false,
        status: 403,
        error: 'Blocked request: Host header is not a local loopback address.',
      };
    }
    if (!tokenAuthenticated && boundPort && port && String(port) !== String(boundPort)) {
      return {
        ok: false,
        status: 403,
        error: 'Blocked request: Host port does not match this local server.',
      };
    }
  }

  if (tokenAuthenticated) {
    return { ok: true };
  }

  const originHeader = headers.origin;
  if (typeof originHeader === 'string' && /^vscode-webview:\/\/[a-z0-9._-]+$/i.test(originHeader.trim())) {
    return { ok: true };
  }

  const secFetchSite = String(headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return {
      ok: false,
      status: 403,
      error: 'Blocked cross-site browser request for your security.',
    };
  }
  if (originHeader !== undefined) {
    const rawOrigin = String(originHeader || '').trim();
    if (!rawOrigin || rawOrigin.toLowerCase() === 'null') {
      return {
        ok: false,
        status: 403,
        error: 'Blocked cross-origin request with null Origin.',
      };
    }
    let parsed;
    try {
      parsed = new URL(rawOrigin);
    } catch {
      return {
        ok: false,
        status: 403,
        error: 'Blocked request with invalid Origin header.',
      };
    }
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !isLoopbackHostname(parsed.hostname)
    ) {
      return {
        ok: false,
        status: 403,
        error: 'Blocked cross-origin request from an external site.',
      };
    }
    if (boundPort && parsed.port && String(parsed.port) !== String(boundPort)) {
      return {
        ok: false,
        status: 403,
        error: 'Blocked request from a different local port.',
      };
    }
    return { ok: true };
  }

  const refererHeader = headers.referer;
  if (refererHeader) {
    let parsed;
    try {
      parsed = new URL(String(refererHeader));
    } catch {
      return {
        ok: false,
        status: 403,
        error: 'Blocked request with invalid Referer header.',
      };
    }
    if (!isLoopbackHostname(parsed.hostname)) {
      return {
        ok: false,
        status: 403,
        error: 'Blocked cross-origin Referer header.',
      };
    }
    if (boundPort && parsed.port && String(parsed.port) !== String(boundPort)) {
      return {
        ok: false,
        status: 403,
        error: 'Blocked Referer from a different local port.',
      };
    }
  }

  return { ok: true };
}

/**
 * Issues short-lived single-use preview tokens binding `/api/quick-install/run` to `/api/quick-install/preview`.
 */
export class QuickInstallPreviewStore {
  constructor({ ttlMs = 5 * 60 * 1000 } = {}) {
    this.ttlMs = ttlMs;
    this.tokens = new Map();
  }

  _prune(nowMs = Date.now()) {
    for (const [token, entry] of this.tokens.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.tokens.delete(token);
      }
    }
  }

  _normalize({ input, targetScope, projectDir }) {
    return {
      input: String(input || '').trim(),
      targetScope: targetScope === 'project' ? 'project' : 'global',
      projectDir: normalizeComparePath(String(projectDir || '')),
    };
  }

  issue({ input, targetScope = 'global', projectDir = '' }, nowMs = Date.now()) {
    this._prune(nowMs);
    const token = crypto.randomBytes(24).toString('hex');
    const payload = this._normalize({ input, targetScope, projectDir });
    this.tokens.set(token, {
      ...payload,
      expiresAt: nowMs + this.ttlMs,
    });
    return token;
  }

  consume(token, { input, targetScope = 'global', projectDir = '' }, nowMs = Date.now()) {
    this._prune(nowMs);
    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
      return {
        ok: false,
        error: 'Please preview this command first before running Quick-Install.',
      };
    }
    const entry = this.tokens.get(cleanToken);
    if (!entry) {
      return {
        ok: false,
        error: 'This Quick-Install preview expired or was already used. Please preview again.',
      };
    }
    this.tokens.delete(cleanToken);
    if (entry.expiresAt <= nowMs) {
      return {
        ok: false,
        error: 'This Quick-Install preview expired. Please preview again.',
      };
    }
    const normalized = this._normalize({ input, targetScope, projectDir });
    if (
      entry.input !== normalized.input ||
      entry.targetScope !== normalized.targetScope ||
      entry.projectDir !== normalized.projectDir
    ) {
      return {
        ok: false,
        error: 'The Quick-Install command or target changed since preview. Please preview again.',
      };
    }
    return { ok: true };
  }
}
