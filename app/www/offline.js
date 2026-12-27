// This page is a file inside the app (capacitor.config.json → server.errorPath), not a page of the server.
// When the very first start failed there is nothing to go back to, and reloading only shows this page again,
// so "Try again" opens the server's address (www/server-address.js, written from server.url by npm run sync).
(function () {
  var agent = navigator.userAgent || '';
  if (Number((/Chrome\/(\d+)/.exec(agent) || [])[1]) < window.SCX_MIN_WEBVIEW) {
    var chromeIsTheWebView = Number((/Android (\d+)/.exec(agent) || [])[1]) < 10;
    if (chromeIsTheWebView) document.getElementById('update').href = 'market://details?id=com.android.chrome';
    document.getElementById('away').hidden = true;
    document.getElementById('old').hidden = false;
    return;
  }

  var address = window.SCX_SERVER_URL;
  var server = typeof address === 'string' && /^https?:\/\//i.test(address) ? address : '';

  function retry() {
    if (server) location.replace(server); // replace: the back button must not return to this page
    else if (history.length > 1) history.back();
    else location.reload();
  }

  window.scxReason = function (text, now, choose) {
    var line = document.getElementById('reason');
    line.textContent = text;
    line.hidden = !text;
    if (/^https?:\/\//i.test(now || '')) server = now;
    if (choose) document.getElementById('change').hidden = false;
  };

  document.getElementById('change').addEventListener('click', function () {
    window.Capacitor.nativePromise('ScxServer', 'change', {});
  });

  document.getElementById('retry').addEventListener('click', retry);
  // Back on the network: try at once.
  window.addEventListener('online', retry);

  // Ask the server quietly every 15 seconds and open it once it answers, so nobody has to keep pressing the
  // button. Opening it blindly would flash this page again on every failure. (An https app page may not ask
  // an http test server; there only the button and "back online" try again.)
  if (typeof fetch === 'function') {
    setInterval(function () {
      if (!server || navigator.onLine === false) return;
      fetch(server, { mode: 'no-cors', cache: 'no-store' }).then(retry, function () {});
    }, 15000);
  }
})();
