'use strict';

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function withDemoBanner(html, dict) {
  if (typeof html !== 'string' || html.includes('class="demo-banner"')) return html;
  const text = (dict && dict['sitemode.banner']) || 'Demo site: sample data, shared by everyone. Do not enter real personal data. It is reset every night and when the system restarts.';
  const link = '<link rel="stylesheet" href="/css/components/demo-banner.css">';
  const bar = `<div class="demo-banner" role="note"><p class="demo-banner__text">${esc(text)}</p></div>`;
  let out = html.includes('</head>') ? html.replace('</head>', `${link}\n</head>`) : html;
  out = out.replace(/<html(\s|>)/, '<html data-site-mode="demo"$1');
  return /<body[^>]*>/.test(out) ? out.replace(/<body[^>]*>/, (tag) => `${tag}\n${bar}`) : out;
}

module.exports = { withDemoBanner };
