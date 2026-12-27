'use strict';

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const DEFAULTS = { primary: '#1F8FE5', primaryStrong: '#1470C0', accent: '#5EC2FF', navy: '#0B1640', navySoft: '#17306B', violet: '#33287F' };
const INFO_BG = '#EAF4FE';
const TEXT_AA = 4.5;
const UI_AA = 3;

const full = (hex) => (hex.length === 4 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1)).toUpperCase();
const rgb = (hex) => [0, 2, 4].map((i) => parseInt(full(hex).slice(i, i + 2), 16));

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

function contrastOnWhite(hex) {
  return contrast(hex, '#FFFFFF');
}

function mix(a, b, share) {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((c, i) => Math.round(c + (y[i] - c) * share).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function buttonTop(primary, primaryStrong) {
  for (let step = 100; step > 0; step -= 1) {
    const top = mix(primaryStrong, primary, step / 100);
    if (contrastOnWhite(top) >= TEXT_AA) return top;
  }
  return `#${full(primaryStrong)}`;
}

const NEEDS = {
  primary: (v) => [[contrastOnWhite(v), UI_AA, 'white']],
  primaryStrong: (v) => [[contrastOnWhite(v), TEXT_AA, 'white'], [contrast(v, INFO_BG), TEXT_AA, INFO_BG]],
  navy: (v) => [[contrastOnWhite(v), TEXT_AA, 'white']],
  navySoft: (v) => [[contrastOnWhite(v), TEXT_AA, 'white']],
  violet: (v) => [[contrastOnWhite(v), TEXT_AA, 'white']],
  accent: (v, used) => [[contrast(v, used.navy), TEXT_AA, used.navy]],
};

function checkBrandColors(colors = {}) {
  const used = { ...DEFAULTS };
  const errors = [];
  const order = ['primary', 'primaryStrong', 'navy', 'navySoft', 'violet', 'accent'];
  for (const key of order) {
    const value = colors[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !HEX.test(value)) {
      errors.push({ key, value, reason: 'not_hex' });
      continue;
    }
    const low = NEEDS[key](value, used).find(([ratio, min]) => ratio < min);
    if (low) {
      errors.push({ key, value, reason: 'low_contrast', ratio: Math.floor(low[0] * 100) / 100, min: low[1], against: low[2] });
      continue;
    }
    used[key] = value;
  }
  return { used, errors };
}

const COLOR_VARS = {
  primary: '--brand-primary',
  primaryStrong: '--brand-primary-strong',
  accent: '--brand-accent',
  navy: '--brand-navy',
  navySoft: '--brand-navy-soft',
  violet: '--brand-violet',
};

function brandColorError(e) {
  if (e.reason === 'not_hex') return `[branding] colors.${e.key} refused: not a hex color. The default is used.`;
  return `[branding] colors.${e.key} ${e.value} refused: contrast ${e.ratio}:1 against ${e.against} is below ${e.min}:1 (WCAG 2.2 AA). The default is used.`;
}

/** Builds /brand.css from config/branding.json. Only valid hex colors get through. */
function buildBrandCss(branding) {
  const colors = branding.colors || {};
  const { used, errors } = checkBrandColors(colors);
  errors.forEach((e) => console.error(brandColorError(e)));
  const lines = [];
  for (const [key, cssVar] of Object.entries(COLOR_VARS)) {
    if (colors[key] === used[key]) lines.push(`  ${cssVar}: ${used[key]};`);
  }
  if (colors.primary === used.primary || colors.primaryStrong === used.primaryStrong) {
    lines.push(`  --brand-primary-btn: ${buttonTop(used.primary, used.primaryStrong)};`);
  }
  return `/* Generated from config/branding.json */\n:root {\n${lines.join('\n')}\n}\n`;
}

/** Branding and sign-in options the browser is allowed to see. */
function publicBranding(branding, { passkey = false, sso = false, ssoApp = '', passwordReset = false, turnstile = '', features = null } = {}) {
  // Only a path on this server: "/x.svg" yes, "//other.site/x.svg" or "https://…" no.
  const logo = typeof branding.logo === 'string' && /^\/(?!\/)[\w\-./]+$/.test(branding.logo) ? branding.logo : '/assets/logo.svg';
  return {
    appName: branding.appName || 'Scholaryx',
    wordmark: branding.wordmark || { lead: branding.appName || 'Scholaryx', tail: '' },
    institution: branding.institution || {},
    logo,
    locale: branding.locale || 'en',
    supportEmail: branding.supportEmail || '',
    auth: {
      passkey: Boolean(passkey),
      sso: Boolean(sso),
      ...(ssoApp ? { ssoApp } : {}),
      passwordReset: Boolean(passwordReset), // "forgot password" by email is set up
      turnstile: typeof turnstile === 'string' ? turnstile : '', // the bot check's site key (public), empty when off
    },
    ...(Array.isArray(features) ? { features: [...features] } : {}),
  };
}

module.exports = { buildBrandCss, publicBranding, contrastOnWhite, contrast, checkBrandColors, buttonTop, BRAND_DEFAULTS: DEFAULTS };
