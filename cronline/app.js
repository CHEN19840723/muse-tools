/* Cronline UI — wires the engine (core.js) to the DOM. No network, no storage. */
(function () {
  'use strict'
  const C = window.Cronline
  const $ = id => document.getElementById(id)

  const EXAMPLES = [
    '*/15 9-17 * * 1-5',
    '0 9 * * 1-5',
    '@daily',
    '0 0 1 * *',
    '30 2 * * 0',
    '0 0 29 2 *',
    '*/5 * * * *',
    '15,45 10,14 * * *',
    '0 0 13 * 5',
    '@weekly',
    '5/20 * * * *',
    '30 0 0 * * *'
  ]

  // ---------- helpers ----------
  function el (tag, attrs, children) {
    const node = document.createElement(tag)
    if (attrs) for (const k in attrs) {
      if (k === 'class') node.className = attrs[k]
      else if (k === 'text') node.textContent = attrs[k]
      else if (k === 'html') node.innerHTML = attrs[k]
      else node.setAttribute(k, attrs[k])
    }
    if (children != null) {
      (Array.isArray(children) ? children : [children]).forEach(c => {
        if (c == null) return
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
      })
    }
    return node
  }

  function status (node, kind, badgeText, msg, reason) {
    node.className = 'status ' + kind
    node.innerHTML = ''
    node.appendChild(el('span', { class: 'badge', text: badgeText }))
    if (msg) node.appendChild(document.createTextNode(msg + ' '))
    if (reason) node.appendChild(el('span', { class: 'reason', text: reason }))
  }
  const clearStatus = node => { node.className = 'status'; node.innerHTML = '' }

  // Fixed-offset zone metadata: label like "UTC+09:00".
  const ZONE_LABELS = {}
  Array.from($('zone-select').options).forEach(o => { ZONE_LABELS[o.value] = o.textContent })

  function padz (n) { return String(n).padStart(2, '0') }

  // Format a real UTC instant as wall-clock string in the chosen offset.
  function fmtWall (utcDate, offsetMinutes) {
    const shifted = new Date(utcDate.getTime() + offsetMinutes * 60000)
    const y = shifted.getUTCFullYear()
    const mo = padz(shifted.getUTCMonth() + 1)
    const d = padz(shifted.getUTCDate())
    const h = padz(shifted.getUTCHours())
    const mi = padz(shifted.getUTCMinutes())
    const wk = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][shifted.getUTCDay()]
    return `${y}-${mo}-${d} ${wk} ${h}:${mi}`
  }

  // Relative time between two instants, e.g. "in 15 min", "in 3 h 20 min".
  function relative (fromMs, toMs) {
    let s = Math.round((toMs - fromMs) / 1000)
    if (s < 0) s = 0
    if (s < 60) return `in ${s}s`
    const m = Math.floor(s / 60), rs = s % 60
    if (m < 60) return rs ? `in ${m} min ${rs}s` : `in ${m} min`
    const h = Math.floor(m / 60), rm = m % 60
    if (h < 24) return rm ? `in ${h} h ${rm} min` : `in ${h} h`
    const d = Math.floor(h / 24), rh = h % 24
    return rh ? `in ${d} d ${rh} h` : `in ${d} d`
  }

  // ---------- render ----------
  function renderChips () {
    const wrap = $('cron-chips')
    wrap.innerHTML = ''
    EXAMPLES.forEach(ex => {
      const btn = el('button', { type: 'button', class: 'chip', text: ex })
      btn.addEventListener('click', () => { $('cron-input').value = ex; update() })
      wrap.appendChild(btn)
    })
  }

  function renderFields (rows) {
    const wrap = $('cron-fields')
    wrap.innerHTML = ''
    rows.forEach(r => {
      wrap.appendChild(el('div', { class: 'field' + (r.star ? ' star' : '') }, [
        el('div', { class: 'f-label', text: r.label }),
        el('div', { class: 'f-raw', text: r.raw }),
        el('div', { class: 'f-count', text: r.count + (r.count === 1 ? ' value' : ' values') })
      ]))
    })
  }

  function renderNext (cron, now, offsetMinutes) {
    const wrap = $('cron-next')
    wrap.innerHTML = ''
    const COUNT = 10
    let runs
    try {
      runs = C.schedule(cron, now, COUNT, offsetMinutes === 0 ? { mode: 'utc' } : { mode: 'offset', minutes: offsetMinutes })
    } catch (e) {
      wrap.hidden = true
      return
    }
    if (!runs.length) {
      wrap.appendChild(el('h2', { text: 'Next runs' }))
      wrap.appendChild(el('div', { class: 'hint', text: 'No run found in the search window — the expression may reference a date that never occurs.' }))
      wrap.hidden = false
      return
    }

    // ---- in-app self-check: every listed run must genuinely fire and be ascending ----
    const shift = offsetMinutes * 60000
    let verified = true
    let prevMs = now.getTime()
    for (const d of runs) {
      const wall = new Date(d.getTime() + shift) // back to wall clock for matching
      if (!C.matchesAt(cron, wall)) { verified = false; break }
      if (d.getTime() <= prevMs) { verified = false; break }
      prevMs = d.getTime()
    }

    const head = el('h2', {}, [
      document.createTextNode(`Next ${runs.length} run${runs.length > 1 ? 's' : ''} · ${ZONE_LABELS[String(offsetMinutes)] || 'UTC'} `),
      el('span', { class: 'verify ' + (verified ? 'good' : 'bad'), text: verified ? '· ✓ self-checked' : '· ✗ self-check failed' })
    ])
    wrap.appendChild(head)
    const list = el('ul', { class: 'next-list' })
    runs.forEach((d, i) => {
      list.appendChild(el('li', { class: i === 0 ? 'first' : '' }, [
        el('span', { class: 'n-idx', text: String(i + 1) }),
        el('span', { class: 'n-when', text: fmtWall(d, offsetMinutes) }),
        el('span', { class: 'n-rel', text: relative(now.getTime(), d.getTime()) })
      ]))
    })
    wrap.appendChild(list)
    wrap.hidden = false
  }

  // ---------- main update ----------
  function update () {
    const raw = $('cron-input').value
    const offsetMinutes = parseInt($('zone-select').value, 10) || 0
    const statusNode = $('cron-status')
    const descNode = $('cron-desc')
    const fieldsNode = $('cron-fields')
    const nextNode = $('cron-next')

    let cron
    try {
      cron = C.compile(raw)
    } catch (e) {
      if (raw.trim() === '') {
        clearStatus(statusNode)
      } else {
        status(statusNode, 'error', 'INVALID', e.message)
      }
      descNode.hidden = true; fieldsNode.hidden = true; nextNode.hidden = true
      return
    }

    status(statusNode, 'ok', 'VALID', 'Parsed OK.')

    // description card
    descNode.innerHTML = ''
    descNode.appendChild(el('div', { class: 'desc-label', text: 'Plain English' }))
    const textNode = el('div', { class: 'desc-text' })
    if (cron.macro) {
      textNode.appendChild(el('span', { class: 'desc-macro', text: cron.macro + '  ' }))
    }
    textNode.appendChild(document.createTextNode(C.describe(cron).replace(/^@[a-z]+\s+/, '')))
    descNode.appendChild(textNode)
    const norm = el('div', { class: 'desc-norm' })
    norm.appendChild(document.createTextNode('Normalised: '))
    norm.appendChild(el('code', { text: cron.normalized }))
    if (cron.hasSeconds) {
      norm.appendChild(document.createTextNode('  · seconds field present'))
    }
    descNode.appendChild(norm)
    descNode.hidden = false

    // field breakdown
    renderFields(C.resolvedFields(cron))
    fieldsNode.hidden = false

    // next runs
    renderNext(cron, new Date(), offsetMinutes)
  }

  // ---------- boot ----------
  renderChips()
  $('cron-input').addEventListener('input', update)
  $('zone-select').addEventListener('change', update)
  update()

  // expose for the browser test harness
  window.__cronlineUpdate = update
})()
