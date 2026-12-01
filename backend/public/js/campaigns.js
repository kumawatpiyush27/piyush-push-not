/* Campaign wizard scheduling + campaign history rows.
 * Schedule rules match the server (/my-store/broadcast): at least 5 minutes
 * ahead, at most 60 days; a flash sale must end at least 5 minutes after it
 * is sent. The cron sends scheduled campaigns within 5 minutes of the time.
 */
(function () {
  'use strict';

  var MIN_LEAD_MS = 5 * 60e3;
  var MAX_AHEAD_MS = 60 * 864e5;
  var EXPIRY_MIN_MS = 5 * 60e3;

  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toLocalInput(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function tzName() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'; } catch (e) { return 'local time'; } }
  function fmt(d) {
    return new Date(d).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  // ------------------------------------------------------------ scheduling
  function showError(msg) {
    var e = $('step3Error');
    if (!e) return;
    e.textContent = msg || '';
    e.classList.toggle('hidden', !msg);
  }
  function updateHint() {
    var h = $('scheduleHint');
    var v = $('scheduleTime') && $('scheduleTime').value;
    if (!h) return;
    var d = v ? new Date(v) : null;
    h.textContent = d && !isNaN(d)
      ? 'Goes out ' + fmt(d) + ' (' + tzName() + '), within 5 minutes of this time.'
      : 'Times are in your time zone (' + tzName() + ').';
  }
  function updateSendLabel(mode) {
    var b = $('btnSend');
    if (!b || b.disabled) return;
    var reach = $('estReach') ? $('estReach').textContent : '';
    var who = reach && reach !== '…' ? reach + ' subscriber' + (reach === '1' ? '' : 's') : 'subscribers';
    var ic = window.RUI ? window.RUI.i('send', 15) : '';
    b.innerHTML = ic + (mode === 'later' ? 'Schedule for ' + who : 'Send to ' + who);
  }
  function onScheduleMode(mode) {
    var input = $('scheduleTime');
    if (input) {
      input.min = toLocalInput(new Date(Date.now() + MIN_LEAD_MS));
      input.max = toLocalInput(new Date(Date.now() + MAX_AHEAD_MS));
      if (mode === 'later' && !input.value) {
        var d = new Date(Date.now() + 60 * 60e3);
        d.setMinutes(0, 0, 0);
        d.setHours(d.getHours() + 1); // next full hour, at least an hour away
        input.value = toLocalInput(d);
      }
    }
    var exp = $('expiryTime');
    if (exp) exp.min = toLocalInput(new Date(Date.now() + MIN_LEAD_MS));
    updateHint();
    showError('');
    updateSendLabel(mode);
  }
  function scheduleError(mode, type) {
    var now = Date.now();
    var sendAt = now;
    if (mode === 'later') {
      var v = $('scheduleTime') && $('scheduleTime').value;
      if (!v) return 'Pick the date and time to send this campaign.';
      var t = new Date(v).getTime();
      if (isNaN(t)) return 'Pick a valid date and time.';
      if (t < now + MIN_LEAD_MS) return 'Pick a time at least 5 minutes from now.';
      if (t > now + MAX_AHEAD_MS) return 'You can schedule up to 60 days ahead.';
      sendAt = t;
    }
    if (type === 'flash') {
      var ev = $('expiryTime') && $('expiryTime').value;
      if (ev) {
        var et = new Date(ev).getTime();
        if (isNaN(et) || et < sendAt + EXPIRY_MIN_MS) return 'The offer must end at least 5 minutes after the campaign is sent.';
      }
    }
    return '';
  }
  // Returns the error text ('' when fine) and shows it under the schedule card.
  function validateStep3(mode, type) {
    var err = scheduleError(mode, type);
    showError(err);
    if (err && $('step3Error') && $('step3Error').scrollIntoView) $('step3Error').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return err;
  }
  function describeSchedule(mode) {
    if (mode !== 'later') return 'Immediately';
    var v = $('scheduleTime') && $('scheduleTime').value;
    return v ? fmt(new Date(v)) + ' (' + tzName() + ')' : '-';
  }
  function describeExpiry(type) {
    if (type !== 'flash') return '';
    var v = $('expiryTime') && $('expiryTime').value;
    return v ? fmt(new Date(v)) : 'No end time';
  }
  function resultMessage(data) {
    if (data.status === 'scheduled') return 'Campaign scheduled for ' + fmt(data.scheduled_at) + '. You can cancel it from Campaign History until then.';
    if (data.sent === 0 && data.lastError) return 'Sent to 0 subscribers. Reason: ' + data.lastError;
    return 'Sent to ' + Number(data.sent || 0).toLocaleString('en-IN') + ' subscribers.';
  }

  // --------------------------------------------------------------- history
  // [label, chip tone, tooltip]
  var STATUS = {
    sent: ['Sent ✓', 'ok', ''],
    sending: ['Sending', 'cv', 'Being sent right now.'],
    scheduled: ['Scheduled', 'data', ''],
    missed: ['Missed', 'bad', 'Not sent: the server was unavailable at the scheduled time. Create it again to send it.'],
    cancelled: ['Cancelled', 'mute', 'Cancelled before it was sent.'],
    expired: ['Offer ended', 'mute', 'Not sent because the offer had already ended.'],
  };
  function statusBadge(c) {
    var s = STATUS[c.status] || [c.status || 'Sent ✓', 'ok', ''];
    return '<span class="chip sm ' + s[1] + '"' + (s[2] ? ' title="' + esc(s[2]) + '"' : '') + '>' + esc(s[0]) + '</span>';
  }
  function isDelivered(c) { return c.status === 'sent' || !c.status; }
  // Same keys as SEGMENTS in backend/automations.js.
  var SEGMENT_NAMES = { all: 'All subscribers', active_7d: 'Active 7 days', active_30d: 'Active 30 days', new_7d: 'New this week', inactive_30d: 'Inactive 30+ days', cart_30d: 'Added to cart', buyers_30d: 'Bought recently', chrome: 'Chrome', safari: 'Safari / iPhone', firefox: 'Firefox', edge: 'Edge' };
  function segmentName(key) { return SEGMENT_NAMES[key] || (key ? key : 'All subscribers'); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function historyRow(c) {
    var U = window.RUI;
    var when = c.status === 'scheduled' && c.scheduled_at
      ? '<span title="Scheduled">' + esc(fmt(c.scheduled_at)) + '</span>'
      : esc(c.created_at ? new Date(c.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
    var flash = c.type === 'flash';
    var tile = U ? (flash ? U.tile('alarm', 'tp', 42) : U.tile('megaphone', 'tm', 42)) : '';
    var msg = String(c.message || '');
    var delivered = isDelivered(c), sent = Number(c.sent_count) || 0, tracked = c.clicks !== null && c.clicks !== undefined, clicks = Number(c.clicks) || 0;
    var action = c.status === 'scheduled' ? '<button class="link" type="button" data-cancel="' + esc(c.id) + '" style="font-size:12px;color:var(--pd);display:block;margin-top:4px">Cancel</button>' : '';
    return '<tr>' +
      '<td class="full"><div class="tt">' + tile + '<div><b>' + esc(c.title) + (flash ? ' <span class="chip data sm" style="margin-left:4px">⚡ Flash</span>' : '') + '</b><small title="' + esc(msg) + '">' + esc(msg) + '</small></div></div></td>' +
      '<td class="hm"><span class="chip sm">' + esc(segmentName(c.segment)) + '</span></td>' +
      '<td class="muted num" style="font-size:13px;white-space:nowrap">' + when + '</td>' +
      '<td class="r num serif">' + (delivered ? num(sent) : '—') + '</td>' +
      '<td class="r num hm">' + (delivered && tracked ? num(clicks) : '—') + '</td>' +
      '<td class="r num hm">' + (delivered && sent && tracked ? (Math.round((clicks / sent) * 1000) / 10) + '%' : '—') + '</td>' +
      '<td class="hm">' + statusBadge(c) + action + '</td>' +
      '</tr>';
  }
  function cancel(id, btn) {
    if (!window.confirm('Cancel this scheduled campaign? It will not be sent.')) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Cancelling…'; }
    fetch('/my-store/campaigns/' + encodeURIComponent(id) + '/cancel', { method: 'POST' })
      .then(function (r) { return r.json().catch(function () { return { success: false, error: 'Server error (' + r.status + ')' }; }); })
      .then(function (d) {
        if (!d.success) window.alert(d.error || 'Could not cancel. Please try again.');
        if (typeof window.loadCampaignHistory === 'function') window.loadCampaignHistory();
      })
      .catch(function () {
        window.alert('Could not reach the server. Please try again.');
        if (btn) { btn.disabled = false; btn.textContent = 'Cancel'; }
      });
  }

  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-cancel]') : null;
    if (b) cancel(b.getAttribute('data-cancel'), b);
  });
  document.addEventListener('input', function (e) {
    var id = e.target && e.target.id;
    if (id === 'scheduleTime') { updateHint(); showError(''); }
    if (id === 'expiryTime') showError('');
  });

  window.RetnerCampaigns = {
    onScheduleMode: onScheduleMode,
    validateStep3: validateStep3,
    updateSendLabel: updateSendLabel,
    describeSchedule: describeSchedule,
    describeExpiry: describeExpiry,
    resultMessage: resultMessage,
    statusBadge: statusBadge,
    historyRow: historyRow,
    isDelivered: isDelivered,
    segmentName: segmentName,
    showError: showError,
  };
})();
