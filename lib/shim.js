'use strict';

/**
 * A small runtime shim added to every mirrored page.
 *
 * Static rewriting covers everything the markup asks for, but single page apps
 * fetch their data in JavaScript and often ask for absolute URLs such as
 * `https://site.example/api/feed`, or root-relative paths that would leave the
 * mirror. Both kinds of request are pointed back at this preview so the app's
 * own API calls keep working.
 */
function runtimeShimSource({ jobId, mainOrigin }) {
  const marker = `/preview/${jobId}`;
  return `(function () {
  'use strict';
  var MARKER = ${JSON.stringify(marker)};
  var MAIN = ${JSON.stringify(mainOrigin || '')};
  var at = location.pathname.indexOf(MARKER);
  if (at < 0) return;
  var PREFIX = location.pathname.slice(0, at + MARKER.length);
  var PASSTHROUGH = /^(data|blob|javascript|about|mailto|tel|sms|chrome|file|ftp|ws|wss):/i;

  function rewrite(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    if (PASSTHROUGH.test(raw)) return null;
    var url;
    try {
      url = new URL(raw, location.href);
    } catch (error) {
      return null;
    }
    if (url.origin === location.origin) {
      if (url.pathname.indexOf(PREFIX) === 0) return null;
      if (url.pathname.charAt(0) !== '/') return null;
      return PREFIX + url.pathname + url.search + url.hash;
    }
    if (MAIN && url.origin === MAIN) {
      return PREFIX + url.pathname + url.search + url.hash;
    }
    return null;
  }

  var nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          var mapped = rewrite(input);
          if (mapped) return nativeFetch.call(this, mapped, init);
        } else if (input && input.url && typeof window.Request === 'function' && input instanceof window.Request) {
          var target = rewrite(input.url);
          if (target) return nativeFetch.call(this, new window.Request(target, input), init);
        }
      } catch (error) {
        /* fall through to the original request */
      }
      return nativeFetch.apply(this, arguments);
    };
  }

  var xhr = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (xhr && typeof xhr.open === 'function') {
    var nativeOpen = xhr.open;
    xhr.open = function (method, url) {
      try {
        var mapped = rewrite(typeof url === 'string' ? url : String(url));
        if (mapped) arguments[1] = mapped;
      } catch (error) {
        /* ignore */
      }
      return nativeOpen.apply(this, arguments);
    };
  }

  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      try {
        var mapped = rewrite(typeof url === 'string' ? url : String(url));
        if (mapped) return nativeBeacon(mapped, data);
      } catch (error) {
        /* ignore */
      }
      return nativeBeacon(url, data);
    };
  }
})();`;
}

module.exports = { runtimeShimSource };
