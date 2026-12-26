/* Epochline — UI wiring. Reads core.js (EpochCore), renders results. No network. */
(function () {
  'use strict';
  var C = window.EpochCore;
  var $ = function (id) { return document.getElementById(id); };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg || 'Copied';
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, 1200);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied'); }, function () { fallback(text); });
    } else { fallback(text); }
    function fallback(t) {
      try {
        var ta = document.createElement('textarea');
        ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy');
        document.body.removeChild(ta); toast('Copied');
      } catch (e) { toast('Copy failed'); }
    }
  }

  function addRow(container, key, value, strong, copyVal) {
    var row = el('div', 'res');
    row.appendChild(el('span', 'k', key));
    var v = el('span', 'v' + (strong ? ' strong' : ''), value);
    row.appendChild(v);
    if (copyVal !== undefined && copyVal !== null) {
      var b = el('button', 'copy', 'Copy');
      b.type = 'button';
      b.addEventListener('click', function () { copyText(String(copyVal)); });
      row.appendChild(b);
    } else {
      row.appendChild(el('span', '', ''));
    }
    container.appendChild(row);
    return v;
  }

  function renderTimestamp() {
    var raw = $('ts-input').value.trim();
    var unitSel = $('ts-unit').value;
    var input = $('ts-input');
    var errBox = $('ts-err');
    var box = $('ts-results');
    errBox.textContent = '';
    input.classList.remove('invalid');
    box.hidden = true;
    box.innerHTML = '';

    if (raw === '') { return; }
    var num = Number(raw);
    if (!isFinite(num)) {
      errBox.textContent = 'Not a number. Enter digits only (optional leading minus).';
      input.classList.add('invalid');
      return;
    }
    var unit = unitSel === 'auto' ? C.detectUnit(num) : unitSel;
    if (!unit) { errBox.textContent = 'Could not determine units.'; return; }
    var ms = C.toEpochMs(num, unit);
    if (!isFinite(ms)) { errBox.textContent = 'Out of range.'; return; }

    var ud = C.utcParts(ms);
    if (ud.year < 1 || ud.year > 9999) {
      errBox.textContent = 'That timestamp is outside the supported range (years 1–9999).';
      input.classList.add('invalid');
      return;
    }

    box.hidden = false;
    addRow(box, 'ISO 8601 (UTC)', C.epochToISO(ms), true, C.epochToISO(ms));
    addRow(box, 'UTC', C.fmtParts(ud), false);
    addRow(box, 'Your local time', C.fmtParts(C.localParts(ms)), false);
    addRow(box, 'Day of week', ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][ud.weekday], false);

    // Selected IANA zone
    var tz = $('tz-select') ? $('tz-select').value : '';
    if (tz) {
      try {
        var z = C.formatInZone(ms, tz, { weekday: true });
        var off = C.formatOffset(C.zoneOffsetMinutes(ms, tz));
        addRow(box, tz + ' (' + off + ')', z.combined, false);
      } catch (e) { /* zone unsupported */ }
    }

    addRow(box, 'Unix seconds', String(Math.floor(ms / 1000)), false, String(Math.floor(ms / 1000)));
    addRow(box, 'Unix milliseconds', String(ms), false, String(ms));
    addRow(box, 'Relative', C.relativeTime(ms), false);
    if (unit === 's') {
      addRow(box, 'Detected unit', 'seconds', false);
    } else {
      addRow(box, 'Detected unit', 'milliseconds', false);
    }
  }

  function renderDateTime() {
    var raw = $('dt-input').value.trim();
    var errBox = $('dt-err');
    var box = $('dt-results');
    var input = $('dt-input');
    errBox.textContent = '';
    input.classList.remove('invalid');
    box.hidden = true;
    box.innerHTML = '';
    if (raw === '') return;

    var p = C.parseDateTime(raw);
    if (!p.ok) {
      errBox.textContent = 'Could not parse "' + raw + '" — ' + p.error + '.';
      input.classList.add('invalid');
      return;
    }
    var ms = p.ms;
    var iso = C.epochToISO(ms);
    box.hidden = false;
    addRow(box, 'Unix seconds', String(Math.floor(ms / 1000)), true, String(Math.floor(ms / 1000)));
    addRow(box, 'Unix milliseconds', String(ms), false, String(ms));
    addRow(box, 'ISO 8601', iso, false, iso);
    addRow(box, 'UTC', C.fmtParts(C.utcParts(ms)), false);
    addRow(box, 'Your local time', C.fmtParts(C.localParts(ms)), false);
    addRow(box, 'Relative', C.relativeTime(ms), false);
  }

  // Live "right now" cards
  var NOW_ZONES = [
    { label: 'UTC', tz: 'UTC' },
    { label: 'Your local', tz: null },
    { label: 'New York', tz: 'America/New_York' },
    { label: 'Tokyo', tz: 'Asia/Tokyo' }
  ];
  var nowCards = [];
  function buildNowCards() {
    var grid = $('nowgrid');
    grid.innerHTML = '';
    nowCards = NOW_ZONES.map(function (z) {
      var card = el('div', 'nowcard');
      card.appendChild(el('div', 'z', z.label + (z.tz ? ' · ' + z.tz : '')));
      var t = el('div', 't', '—');
      var e = el('div', 'e', '—');
      card.appendChild(t); card.appendChild(e);
      grid.appendChild(card);
      return { tz: z.tz, t: t, e: e };
    });
  }
  function tickNow() {
    var ms = Date.now();
    var sec = Math.floor(ms / 1000);
    nowCards.forEach(function (c) {
      try {
        if (c.tz) {
          c.t.textContent = C.formatInZone(ms, c.tz).combined;
        } else {
          c.t.textContent = C.fmtParts(C.localParts(ms));
        }
      } catch (err) { c.t.textContent = C.fmtParts(C.utcParts(ms)); }
      c.e.textContent = 'epoch ' + sec;
    });
  }

  function fillZoneSelect() {
    var sel = $('tz-select');
    if (!sel) return;
    var zones = [];
    try {
      if (typeof Intl.supportedValuesOf === 'function') zones = Intl.supportedValuesOf('timeZone');
    } catch (e) { zones = []; }
    if (!zones.length) zones = ['UTC', 'America/New_York', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney'];
    // common ones first
    var pref = ['UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Tokyo', 'Asia/Shanghai', 'Australia/Sydney'];
    var ordered = pref.filter(function (z) { return zones.indexOf(z) >= 0; })
      .concat(zones.filter(function (z) { return pref.indexOf(z) < 0; }));
    ordered.forEach(function (z) {
      var o = document.createElement('option');
      o.value = z; o.textContent = z;
      sel.appendChild(o);
    });
    sel.value = 'UTC';
  }

  function init() {
    fillZoneSelect();
    buildNowCards();
    tickNow();
    setInterval(tickNow, 1000);

    $('ts-input').addEventListener('input', renderTimestamp);
    $('ts-unit').addEventListener('change', renderTimestamp);
    var tzSel = $('tz-select');
    if (tzSel) tzSel.addEventListener('change', renderTimestamp);
    $('dt-input').addEventListener('input', renderDateTime);
    $('dt-now').addEventListener('click', function () {
      var d = new Date();
      $('dt-input').value = C.fmtParts(C.utcParts(d.getTime()));
      renderDateTime();
    });
    $('ts-chips').addEventListener('click', function (ev) {
      var chip = ev.target.closest('.chip');
      if (!chip) return;
      var v = chip.getAttribute('data-ts');
      if (v === 'now') v = String(Math.floor(Date.now() / 1000));
      $('ts-input').value = v;
      renderTimestamp();
    });

    renderTimestamp();
    renderDateTime();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else { init(); }
})();
