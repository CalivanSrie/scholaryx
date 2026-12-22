'use strict';

/**
 * A short, human label for the device that signed in ("Chrome · Windows", "Safari · iPhone"), shown on the
 * account page next to each signed-in session. Only this label is kept, not the full browser string.
 */
function deviceLabel(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return '';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
      : /Line\//.test(ua) ? 'LINE'
        : /OPR\/|Opera/.test(ua) ? 'Opera'
          : /Firefox\//.test(ua) ? 'Firefox'
            : /Chrome\/|CriOS/.test(ua) ? 'Chrome'
              : /Safari\//.test(ua) ? 'Safari'
                : /Scholaryx|Capacitor/i.test(ua) ? 'Scholaryx app'
                  : '';
  const system = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
      : /Android/.test(ua) ? 'Android'
        : /Windows/.test(ua) ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
            : /CrOS/.test(ua) ? 'ChromeOS'
              : /Linux/.test(ua) ? 'Linux'
                : '';
  return [browser, system].filter(Boolean).join(' · ') || 'Browser';
}

module.exports = { deviceLabel };
