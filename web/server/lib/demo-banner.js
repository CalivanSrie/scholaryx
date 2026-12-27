'use strict';

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function withDemoBanner(html, dict, { viewOnly = false } = {}) {
  if (typeof html !== 'string' || html.includes('class="demo-banner"')) return html;
  const word = (key, lookOnly) => dict && ((viewOnly && dict[lookOnly]) || dict[key]);
  const text = word('sitemode.banner', 'sitemode.bannerViewOnly') || 'Demo site: sample data, shared by everyone. Do not enter real personal data. What you type or attach is saved as a sample, and is deleted every night and when the system restarts. Use this site at your own risk.';
  const link = '<link rel="stylesheet" href="/css/components/demo-banner.css">';
  const short = word('sitemode.bannerShort', 'sitemode.bannerShortViewOnly') || 'Demo: do not enter real data. Tap to read';
  const bar = `<div class="demo-banner" role="note" tabindex="0"><p class="demo-banner__text">${esc(text)}</p><p class="demo-banner__short">${esc(short)}</p></div>`;
  let out = html.includes('</head>') ? html.replace('</head>', `${link}\n</head>`) : html;
  out = out.replace(/<html(\s|>)/, '<html data-site-mode="demo"$1');
  return /<body[^>]*>/.test(out) ? out.replace(/<body[^>]*>/, (tag) => `${tag}\n${bar}`) : out;
}

module.exports = { withDemoBanner };
