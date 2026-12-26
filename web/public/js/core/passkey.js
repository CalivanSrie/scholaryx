// Browser side of "sign in with fingerprint or face" (passkeys / WebAuthn).
import { api } from './api.js';

const toBuffer = (b64url) => {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)).buffer;
};

const toB64url = (buffer) => {
  let s = '';
  for (const byte of new Uint8Array(buffer)) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** True when this browser can use passkeys at all. */
export function passkeySupported() {
  return typeof window.PublicKeyCredential === 'function' && Boolean(navigator.credentials);
}

/** A short name for this device, shown in "My account", e.g. "Windows · Chrome". */
function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android'
    : /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Mac OS X/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /\bScholaryxApp\//.test(ua) ? 'Scholaryx'
    : /Edg\//.test(ua) ? 'Edge'
    : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, browser].filter(Boolean).join(' · ') || 'Passkey';
}

/** Turns on fingerprint/face sign-in for the signed-in person on this device. proof: { password } or { code }. */
export async function addPasskey(proof = {}) {
  const { publicKey: o } = await api('/passkeys/register/options', { method: 'POST', body: proof });
  const credential = await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: toBuffer(o.challenge),
      user: { ...o.user, id: toBuffer(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((c) => ({ ...c, id: toBuffer(c.id) })),
    },
  });
  const r = credential.response;
  return api('/passkeys/register/verify', {
    method: 'POST',
    body: {
      id: credential.id,
      clientDataJSON: toB64url(r.clientDataJSON),
      attestationObject: toB64url(r.attestationObject),
      transports: typeof r.getTransports === 'function' ? r.getTransports() : [],
      label: deviceLabel(),
    },
  });
}

const OFFER_MS = 4 * 60 * 1000;
let offer = null;

const signInOptions = async (background) => {
  const { publicKey: o } = await api('/auth/passkey/options', { method: 'POST', body: {}, redirectOn401: false, background });
  return { ...o, challenge: toBuffer(o.challenge) };
};

export function stopPasskeyOffer() {
  if (!offer) return;
  const mine = offer;
  offer = null;
  mine.abort();
}

const canOffer = async () => {
  if (/^[\d.]+$|:/.test(globalThis.location ? location.hostname : '')) return false;
  if (!passkeySupported() || typeof PublicKeyCredential.isConditionalMediationAvailable !== 'function') return false;
  return PublicKeyCredential.isConditionalMediationAvailable().catch(() => false);
};

export async function offerPasskey({ onDone, onError, keepMs = OFFER_MS }) {
  if (offer || !await canOffer()) return false;
  const session = new AbortController();
  offer = session;
  while (offer === session) {
    const round = new AbortController();
    const stop = () => round.abort();
    session.signal.addEventListener('abort', stop, { once: true });
    let renewed = false;
    let timer = 0;
    let credential = null;
    try {
      const publicKey = await signInOptions(true);
      if (offer !== session) return true;
      timer = setTimeout(() => {
        renewed = true;
        round.abort();
      }, keepMs);
      credential = await navigator.credentials.get({ publicKey, mediation: 'conditional', signal: round.signal });
    } catch {
      if (renewed && offer === session) continue;
      if (offer === session) offer = null;
      return true;
    } finally {
      clearTimeout(timer);
      session.signal.removeEventListener('abort', stop);
    }
    if (offer === session) offer = null;
    if (!credential) return true;
    try {
      await verifySignIn(credential);
      onDone();
    } catch (err) {
      onError(err);
    }
    return true;
  }
  return true;
}

/** Signs in with a passkey. The device asks for fingerprint, face or PIN. */
export async function signInWithPasskey() {
  stopPasskeyOffer();
  const publicKey = await signInOptions(false);
  return verifySignIn(await navigator.credentials.get({ publicKey }));
}

function verifySignIn(credential) {
  const r = credential.response;
  return api('/auth/passkey/verify', {
    method: 'POST',
    redirectOn401: false,
    body: {
      id: credential.id,
      clientDataJSON: toB64url(r.clientDataJSON),
      authenticatorData: toB64url(r.authenticatorData),
      signature: toB64url(r.signature),
      userHandle: r.userHandle ? toB64url(r.userHandle) : null,
    },
  });
}

/** Maps browser and server errors to a message key in /i18n. */
export function passkeyErrorKey(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return 'passkey.cancelled';
  if (name === 'InvalidStateError') return 'passkey.exists';
  if (name === 'SecurityError') return 'passkey.needsName';
  if (name === 'NotSupportedError') return 'passkey.unsupported';
  const code = err && err.code;
  return {
    passkey_unknown: 'passkey.notSetUp',
    passkey_needs_name: 'passkey.needsName',
    passkey_exists: 'passkey.exists',
    too_many_passkeys: 'passkey.tooMany',
    passkey_off: 'login.biometricOff',
    too_many_attempts: 'login.error.locked',
    account_disabled: 'login.error.disabled',
    offline: 'common.offline',
  }[code] || 'passkey.failed';
}
