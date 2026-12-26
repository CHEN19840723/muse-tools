/* Subline UI — wires the engine (core.js) to the DOM. No network, no storage. */
(function () {
  'use strict'
  const S = window.Subline
  const $ = id => document.getElementById(id)

  // A tiny hyperscript helper. Returns a DOM element.
  function el(tag, attrs, children) {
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

  function status(node, kind, badgeText, msg, reason) {
    node.className = 'status ' + kind
    node.innerHTML = ''
    node.appendChild(el('span', { class: 'badge', text: badgeText }))
    if (msg) node.appendChild(document.createTextNode(msg + ' '))
    if (reason) node.appendChild(el('span', { class: 'reason', text: reason }))
  }
  const clearStatus = node => { node.className = 'status'; node.innerHTML = '' }

  const kv = (k, v, cls) => el('div', { class: 'kv' }, [
    el('span', { class: 'k', text: k }),
    el('span', { class: 'v' + (cls ? ' ' + cls : ''), text: v })
  ])

  function binaryBar(binary, prefix) {
    const wrapEl = el('div', { class: 'binary' })
    for (let i = 0; i < binary.length; i++) {
      const bit = binary[i]
      if (i === prefix) wrapEl.appendChild(el('span', { class: 'sep', text: '│' }))
      wrapEl.appendChild(el('span', { class: i < prefix ? 'net' : 'host', text: bit }))
      if ((i + 1) % 8 === 0 && i !== binary.length - 1) wrapEl.appendChild(document.createTextNode(' '))
    }
    return wrapEl
  }

  // Human-readable big counts: 4,294,967,296 (≈4.3 billion).
  function humanCount(str) {
    const big = BigInt(str)
    if (big < BigInt(1000000)) return str
    const units = [
      [BigInt('1000000000000000000000000000'), 'octillion'],
      [BigInt('1000000000000000000000000'), 'septillion'],
      [BigInt('1000000000000000000000'), 'sextillion'],
      [BigInt('1000000000000000000'), 'quintillion'],
      [BigInt('1000000000000000'), 'quadrillion'],
      [BigInt('1000000000000'), 'trillion'],
      [BigInt('1000000000'), 'billion'],
      [BigInt('1000000'), 'million']
    ]
    for (const [size, name] of units) {
      if (big >= size) {
        const whole = big / size
        const frac = (big % size) * BigInt(10) / size
        return str + ' (≈ ' + whole.toString() + (frac > BigInt(0) ? '.' + frac.toString() : '') + ' ' + name + ')'
      }
    }
    return str
  }

  // ============================================================ CALCULATE
  const CALC_EXAMPLES = [
    { label: '192.168.1.0/24', value: '192.168.1.0/24' },
    { label: '10.0.0.0/8', value: '10.0.0.0/8' },
    { label: '192.0.2.130/25', value: '192.0.2.130/25' },
    { label: '172.16.5.0/22', value: '172.16.5.0/22' },
    { label: '2001:db8::/48', value: '2001:db8::/48' },
    { label: '::1/128', value: '::1/128' },
    { label: 'fe80::/10', value: 'fe80::/10' }
  ]

  function renderCalc() {
    const input = $('calc-input').value
    const statusEl = $('calc-status')
    const out = $('calc-result')
    try {
      const r = S.calc(input)
      status(statusEl, r.ok ? 'ok' : 'error', r.ok ? '✓ valid' : '✗ failed', r.ok ? 'self-check passed · ' + r.type : 'block arithmetic failed', null)
      out.hidden = false
      out.innerHTML = ''
      out.appendChild(kv('Network', r.network, 'big'))
      out.appendChild(kv('Broadcast', r.broadcast))
      out.appendChild(kv('First usable', r.firstUsable))
      out.appendChild(kv('Last usable', r.lastUsable))
      out.appendChild(kv('Prefix', r.netmaskCidr + '  ·  ' + r.type.replace(/-/g, ' '), 'type'))
      out.appendChild(kv('Netmask', r.netmask))
      out.appendChild(kv('Wildcard', r.wildcard))
      out.appendChild(kv('Total addresses', humanCount(r.total)))
      out.appendChild(kv('Usable addresses', humanCount(r.usable)))
      if (r.inputIsNetwork === false) {
        out.appendChild(kv('Note', 'input was a host address — normalised to its network'))
      }
      if (r.binary) {
        const box = el('div', { class: 'kv' }, [el('span', { class: 'k', text: 'Binary (network │ host)' })])
        box.appendChild(binaryBar(r.binary, r.prefix))
        out.appendChild(box)
      }
    } catch (e) {
      out.hidden = true
      status(statusEl, 'error', '✗ invalid', e.message, e.reason)
    }
  }

  // ================================================================ SPLIT
  function renderSplit() {
    const input = $('split-input').value
    const count = $('split-count').value
    const statusEl = $('split-status')
    const out = $('split-result')
    try {
      const r = S.split(input, count)
      status(statusEl, r.ok ? 'ok' : 'error', r.ok ? '✓ n/a'.replace('n/a', 'self-check') : '✗ failed',
        r.ok ? r.count + ' × /' + r.newPrefix + ' from ' + r.parentNormalized : 'tiling self-check failed', null)
      out.hidden = false
      out.innerHTML = ''
      if (r.parentWasHost) {
        const w = el('div', { class: 'status warn' }, [el('span', { class: 'badge', text: '!' }), document.createTextNode('parent was a host address; split from its network ' + r.parentNormalized)])
        out.appendChild(w)
      }
      const table = el('table', null, [
        el('thead', null, el('tr', null, ['#', 'CIDR', 'First usable', 'Last usable', 'Usable'].map(h => el('th', { text: h }))))
      ])
      const tbody = el('tbody')
      r.children.forEach(c => {
        tbody.appendChild(el('tr', null, [
          el('td', { text: String(c.index) }),
          el('td', { class: 'cidr', text: c.cidr }),
          el('td', { text: c.firstUsable }),
          el('td', { text: c.lastUsable }),
          el('td', { text: c.usable })
        ]))
      })
      table.appendChild(tbody)
      out.appendChild(el('div', { class: 'tbl-wrap' }, table))
      out.appendChild(el('div', { class: 'status ok', text: '✓ self-check: children tile the parent exactly; child totals sum to parent total' }))
    } catch (e) {
      out.hidden = true
      status(statusEl, 'error', '✗ invalid', e.message, e.reason)
    }
  }

  // ================================================================= VLSM
  function parseHostList(text) {
    return text.split(/[\s,]+/).map(s => s.trim()).filter(s => s !== '').map(Number)
  }
  function renderVlsm() {
    const input = $('vlsm-input').value
    const hosts = parseHostList($('vlsm-hosts').value)
    const statusEl = $('vlsm-status')
    const out = $('vlsm-result')
    try {
      const r = S.vlsm(input, hosts)
      status(statusEl, r.ok ? 'ok' : 'warn', r.ok ? '✓ self-check' : '⚠ partial',
        r.ok ? r.allocations.length + ' subnets allocated · used ' + r.usedTotal + ' / ' + r.parentTotal + ' addresses' :
          'some requests did not fit; see failures', null)
      out.hidden = false
      out.innerHTML = ''
      const table = el('table', null, [
        el('thead', null, el('tr', null, ['#', 'CIDR', 'Hosts req.', 'Usable', 'Range'].map(h => el('th', { text: h }))))
      ])
      const tbody = el('tbody')
      r.allocations.forEach(a => {
        tbody.appendChild(el('tr', null, [
          el('td', { text: String(a.index) }),
          el('td', { class: 'cidr', text: a.cidr }),
          el('td', { text: String(a.hostsRequested) }),
          el('td', { text: a.usable }),
          el('td', { text: a.network + ' – ' + a.broadcast })
        ]))
      })
      table.appendChild(tbody)
      out.appendChild(el('div', { class: 'tbl-wrap' }, table))
      r.failures.forEach(f => {
        out.appendChild(el('div', { class: 'status error', text: '✗ no space for ' + f.hosts + ' hosts (needs /' + f.prefix + ')' }))
      })
      out.appendChild(kv('Free / leftover', r.freeTotal + ' addresses'))
      if (r.ok) out.appendChild(el('div', { class: 'status ok', text: '✓ self-check: no overlap · all inside parent · used + leftover == parent total' }))
    } catch (e) {
      out.hidden = true
      status(statusEl, 'error', '✗ invalid', e.message, e.reason)
    }
  }

  // ============================================================ SUMMARISE
  function renderSummarize() {
    const list = $('sum-input').value.split(/[\s,]+/).map(s => s.trim()).filter(Boolean)
    const statusEl = $('sum-status')
    const out = $('sum-result')
    try {
      const r = S.summarize(list)
      status(statusEl, r.ok ? 'ok' : 'error', r.ok ? '✓ valid' : '✗ failed',
        r.count + ' prefix' + (r.count === 1 ? '' : 'es') + ' from ' + list.length + ' input block' + (list.length === 1 ? '' : 's'), null)
      out.hidden = false
      out.innerHTML = ''
      r.output.forEach(c => out.appendChild(kv('Prefix', c, 'big')))
      if (r.ok) out.appendChild(el('div', { class: 'status ok', text: '✓ self-check: output covers the same address space as the input' }))
    } catch (e) {
      out.hidden = true
      status(statusEl, 'error', '✗ invalid', e.message, e.reason)
    }
  }

  // ================================================================ QUERY
  function renderQuery() {
    const statusEl = $('q-status')
    const out = $('q-result')
    try {
      const a = $('q-outer').value
      const b = $('q-inner').value
      const cont = S.contains(a, b)
      const over = S.overlaps(a, b)
      status(statusEl, 'ok', '✓ ok', 'relation computed', null)
      out.hidden = false
      out.innerHTML = ''
      out.appendChild(kv('A contains B', cont ? 'yes' : 'no', cont ? 'type' : ''))
      out.appendChild(kv('A overlaps B', over ? 'yes' : 'no', over ? 'type' : ''))
      out.appendChild(kv('B contains A', S.contains(b, a) ? 'yes' : 'no'))
    } catch (e) {
      out.hidden = true
      status(statusEl, 'error', '✗ invalid', e.message, e.reason)
    }
  }

  // ============================================================== CONVERT
  function renderConvert() {
    const kind = $('conv-kind').value
    const val = $('conv-input').value
    const statusEl = $('conv-status')
    const out = $('conv-result')
    try {
      const r = S.convertValue(kind, val)
      status(statusEl, 'ok', '✓ valid', 'converted', null)
      out.hidden = false
      out.innerHTML = ''
      const map = {
        v4: [['Family', r.family], ['Dotted', r.asDotted, 'big'], ['Integer', r.asNumber], ['Hex', r.asHex]],
        v6: [['Family', r.family], ['Compressed', r.asCompressed, 'big'], ['Full', r.asFull], ['Integer', r.asBigInt || r.asNumber || ''], ['Hex', r.asHex]]
      }
      const rows = kind === 'v6-int' ? [['Family', r.family], ['Compressed', r.asCompressed, 'big'], ['Full', r.asFull], ['Hex', r.asHex]] : map[r.family]
      rows.forEach(([k, v, cls]) => { if (v !== undefined && v !== '') out.appendChild(kv(k, String(v), cls)) })
    } catch (e) {
      out.hidden = true
      status(statusEl, 'error', '✗ invalid', e.message, e.reason)
    }
  }

  // ================================================================= TABS
  const RENDER = { calc: renderCalc, split: renderSplit, vlsm: renderVlsm, summarize: renderSummarize, query: renderQuery, convert: renderConvert }
  function showTab(name) {
    document.querySelectorAll('.tab').forEach(t => {
      const on = t.dataset.tab === name
      t.classList.toggle('active', on)
      t.setAttribute('aria-selected', on ? 'true' : 'false')
    })
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name))
    if (RENDER[name]) RENDER[name]()
  }

  // ============================================================ bootstrap
  function init() {
    // calc chips
    const chips = $('calc-chips')
    CALC_EXAMPLES.forEach(ex => {
      const c = el('button', { type: 'button', class: 'chip', text: ex.label })
      c.addEventListener('click', () => { $('calc-input').value = ex.value; renderCalc() })
      chips.appendChild(c)
    })

    document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)))
    $('calc-input').addEventListener('input', renderCalc)
    $('split-go').addEventListener('click', renderSplit)
    $('split-input').addEventListener('input', renderSplit)
    $('split-count').addEventListener('change', renderSplit)
    $('vlsm-go').addEventListener('click', renderVlsm)
    $('vlsm-input').addEventListener('input', renderVlsm)
    $('vlsm-hosts').addEventListener('input', renderVlsm)
    $('sum-go').addEventListener('click', renderSummarize)
    $('sum-input').addEventListener('input', renderSummarize)
    $('q-outer').addEventListener('input', renderQuery)
    $('q-inner').addEventListener('input', renderQuery)
    $('conv-kind').addEventListener('change', () => {
      const k = $('conv-kind').value
      $('conv-input').value = k === 'v4-int' ? '3232235777' : k === 'v6-int' ? '1' : k === 'v6-addr' ? '2001:db8::1' : '192.168.1.1'
      renderConvert()
    })
    $('conv-input').addEventListener('input', renderConvert)

    renderCalc()
    renderSplit()
    renderVlsm()
    renderSummarize()
    renderQuery()
    renderConvert()
    showTab('calc')
  }

  window.SublineUI = { _internal: { el, humanCount, binaryBar, showTab, RENDER } }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
