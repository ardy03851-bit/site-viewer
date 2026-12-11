(function () {
  'use strict';

  // Replaced with a proxy URL when hosted; empty means same origin.
  var RAW_API = '__PORT_3000__';
  var API = RAW_API.indexOf('__PORT_') === 0 ? '' : RAW_API.replace(/\/+$/, '');

  var form = document.getElementById('loadForm');
  var input = document.getElementById('urlInput');
  var loadBtn = document.getElementById('loadBtn');
  var statusEl = document.getElementById('status');
  var progress = document.getElementById('progress');
  var progressFill = document.getElementById('progressFill');
  var frame = document.getElementById('frame');
  var placeholder = document.getElementById('placeholder');
  var reloadBtn = document.getElementById('reloadBtn');
  var fullBtn = document.getElementById('fullBtn');
  var exitBtn = document.getElementById('exitBtn');

  var polling = null;
  var busy = false;
  var currentJob = null;

  function setStatus(text, opts) {
    opts = opts || {};
    statusEl.textContent = text;
    statusEl.classList.toggle('error', !!opts.error);
  }

  function setBusy(next) {
    busy = next;
    loadBtn.disabled = next;
    loadBtn.textContent = next ? 'Loading' : 'Load';
    progress.hidden = !next;
    if (next) {
      progress.classList.add('indeterminate');
      progressFill.style.width = '0%';
    } else {
      progress.classList.remove('indeterminate');
    }
  }

  function setProgress(done, total) {
    if (!progress.hidden) {
      progress.classList.remove('indeterminate');
      var pct = total > 0 ? Math.min(94, Math.round((done / total) * 100)) : 5;
      progressFill.style.width = Math.max(4, pct) + '%';
    }
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return (bytes || 0) + ' B';
    var units = ['KB', 'MB', 'GB'];
    var value = bytes / 1024;
    var i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value /= 1024;
      i += 1;
    }
    return (value >= 10 ? Math.round(value) : value.toFixed(1)) + ' ' + units[i];
  }

  function hostOf(url) {
    try {
      var value = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : 'https://' + url;
      return new URL(value).host.replace(/^www\./, '');
    } catch (e) {
      return url;
    }
  }

  function plural(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  function stopPolling() {
    if (polling) {
      clearTimeout(polling);
      polling = null;
    }
  }

  function showPreview(job) {
    currentJob = job;
    stopPolling();
    setBusy(false);
    progress.hidden = true;
    frame.hidden = false;
    placeholder.hidden = true;
    reloadBtn.hidden = false;
    fullBtn.hidden = false;
    var stats = job.stats || {};
    // A preview rebuilt on another server has no crawl figures to report, so
    // say it is ready instead of showing zeroes.
    var summary =
      stats.pagesDone || stats.files
        ? 'Ready \u00b7 ' +
          plural(stats.pagesDone || 1, 'page') +
          ' \u00b7 ' +
          plural(stats.files || 0, 'file') +
          ' \u00b7 ' +
          formatBytes(stats.bytes || 0)
        : 'Ready';
    setStatus(summary);
    frame.src = API + job.preview;
  }

  function fail(message) {
    stopPolling();
    setBusy(false);
    progress.hidden = true;
    setStatus(message, { error: true });
    if (!currentJob) {
      placeholder.hidden = false;
      frame.hidden = true;
      reloadBtn.hidden = true;
      fullBtn.hidden = true;
    }
  }

  function renderProgress(job) {
    var stats = job.stats || {};
    var done = (stats.pagesDone || 0) + (stats.assetsDone || 0);
    var total = Math.max(1, (stats.pagesQueued || 1) + (stats.assetsQueued || 0));
    setProgress(done, total);

    var host = hostOf(job.url);
    if (job.status === 'queued') {
      setStatus('Preparing ' + host + '\u2026');
    } else {
      setStatus(
        'Loading ' + host + ' \u2014 ' + plural(stats.pagesDone || 0, 'page') + ', ' + plural(stats.files || 0, 'file'),
      );
    }
  }

  function poll(jobId) {
    stopPolling();
    polling = setTimeout(function () {
      fetch(API + '/api/jobs/' + encodeURIComponent(jobId), { headers: { accept: 'application/json' } })
        .then(function (res) {
          if (!res.ok) throw new Error('unavailable');
          return res.json();
        })
        .then(function (data) {
          var job = data.job;
          if (job.status === 'ready') {
            showPreview(job);
          } else if (job.status === 'error') {
            fail(job.error || 'That site could not be loaded.');
          } else {
            renderProgress(job);
            poll(jobId);
          }
        })
        .catch(function () {
          fail('Lost connection while loading the site. Please try again.');
        });
    }, 850);
  }

  function start(rawUrl) {
    var value = String(rawUrl || '').trim();
    if (!value) {
      input.focus();
      setStatus('Enter a website address first.', { error: true });
      return;
    }
    if (busy) return;

    stopPolling();
    setBusy(true);
    frame.hidden = true;
    placeholder.hidden = true;
    reloadBtn.hidden = true;
    fullBtn.hidden = true;
    currentJob = null;
    setStatus('Starting ' + hostOf(value) + '\u2026');

    fetch(API + '/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ url: value }),
    })
      .then(function (res) {
        return res.json().then(function (body) {
          return { ok: res.ok, body: body };
        });
      })
      .then(function (result) {
        if (!result.ok) throw new Error((result.body && result.body.error) || 'That site could not be loaded.');
        var job = result.body.job;
        renderProgress(job);
        poll(job.id);
      })
      .catch(function (error) {
        fail(error.message || 'That site could not be loaded.');
      });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    input.blur();
    start(input.value);
  });

  Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (chip) {
    chip.addEventListener('click', function () {
      input.value = chip.getAttribute('data-url');
      start(input.value);
    });
  });

  reloadBtn.addEventListener('click', function () {
    if (frame.hidden) return;
    try {
      frame.contentWindow.location.reload();
    } catch (e) {
      frame.src = frame.src;
    }
  });

  function syncFullscreenClass() {
    var active = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (!active && document.body.classList.contains('immersive')) {
      document.body.classList.remove('immersive');
      exitBtn.hidden = true;
      fullBtn.textContent = 'Full screen';
    }
  }

  function enterImmersive() {
    document.body.classList.add('immersive');
    exitBtn.hidden = false;
    fullBtn.textContent = 'Exit';
    // Fullscreen the whole document so the exit control stays on screen.
    var stage = document.documentElement;
    var request = stage.requestFullscreen || stage.webkitRequestFullscreen;
    if (request) {
      try {
        var maybe = request.call(stage);
        if (maybe && typeof maybe.catch === 'function') maybe.catch(function () {});
      } catch (e) {
        /* iPad Safari uses the CSS fallback instead */
      }
    }
  }

  function exitImmersive() {
    document.body.classList.remove('immersive');
    exitBtn.hidden = true;
    fullBtn.textContent = 'Full screen';
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
      document.webkitExitFullscreen();
    }
  }

  fullBtn.addEventListener('click', function () {
    if (document.body.classList.contains('immersive')) exitImmersive();
    else enterImmersive();
  });

  exitBtn.addEventListener('click', exitImmersive);

  document.addEventListener('fullscreenchange', syncFullscreenClass);
  document.addEventListener('webkitfullscreenchange', syncFullscreenClass);

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && document.body.classList.contains('immersive')) {
      exitImmersive();
    }
  });

  window.addEventListener('orientationchange', function () {
    // Keep layout sane when rotating on iPad: dvh recalculates automatically.
  });
})();
