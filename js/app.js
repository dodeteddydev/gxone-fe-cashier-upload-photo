(function () {
   'use strict'

   // No file size limit
   var CONNECT_TIMEOUT = 15000
   var ACK_TIMEOUT = 60000

   // Session id comes from the QR link: https://<this-domain>/?s=<peerId>
   var peerId = new URLSearchParams(window.location.search).get('s') || ''

   var $ = function (id) { return document.getElementById(id) }
   var el = {
      pill: $('pill'), pillText: $('pillText'),
      connecting: $('connecting'), ended: $('ended'), endedTitle: $('endedTitle'),
      app: $('app'), drop: $('drop'), dropTitle: $('dropTitle'),
      inCamera: $('inCamera'), inFiles: $('inFiles'),
      btnCamera: $('btnCamera'), btnFiles: $('btnFiles'),
      auto: $('auto'), alert: $('alert'),
      summary: $('summary'), sumLeft: $('sumLeft'), sumRight: $('sumRight'),
      bar: $('bar'), barFill: $('barFill'), grid: $('grid'),
      sendbar: $('sendbar'), doneMsg: $('doneMsg'), send: $('send'),
      preview: $('preview'), previewImg: $('previewImg'),
      previewClose: $('previewClose'), retry: $('retry'),
   }

   var STATUS_TEXT = {
      connecting: 'Connecting to computer…',
      connected: 'Connected to computer',
      expired: 'Session not found or expired',
      disconnected: 'Disconnected from computer',
   }

   var status = 'connecting'
   var files = [] // { id, file, url, status: ready|sending|sent|failed, message }
   var isSending = false
   var conn = null
   var peer = null
   var acks = {}
   var seq = 0

   function show(node, on) { node.classList.toggle('hidden', !on) }

   function setStatus(next, message) {
      status = next
      render()
      if (message) showAlert(message)
   }

   function showAlert(text) {
      el.alert.textContent = text
      show(el.alert, !!text)
   }

   // ---------- connection ----------
   function connect() {
      if (!peerId) { setStatus('expired'); return }
      if (typeof Peer === 'undefined') { setStatus('expired', 'PeerJS failed to load'); return }

      peer = new Peer()
      var timer = setTimeout(function () {
         if (!conn || !conn.open) setStatus('expired')
      }, CONNECT_TIMEOUT)

      peer.on('open', function () {
         conn = peer.connect(peerId, { reliable: true })
         conn.on('open', function () { clearTimeout(timer); setStatus('connected') })
         conn.on('data', function (msg) {
            if (!msg) return
            if (msg.type === 'rejected') { setStatus('expired', msg.message) }
            else if (msg.type === 'ack' && acks[msg.name]) { acks[msg.name](msg) }
         })
         conn.on('close', function () { setStatus('disconnected') })
         conn.on('error', function () { setStatus('disconnected') })
      })
      peer.on('error', function (err) {
         if (err && err.type === 'peer-unavailable') { clearTimeout(timer); setStatus('expired') }
      })
   }

   // ---------- files ----------
   function addFiles(list) {
      showAlert('')
      var errors = []
      Array.prototype.forEach.call(list, function (file) {
         if (!file.type || file.type.indexOf('image/') !== 0) {
            errors.push(file.name + ' is not an image')
         } else {
            files.push({ id: 'f' + (++seq), file: file, url: URL.createObjectURL(file), status: 'ready', message: '' })
         }
      })
      if (errors.length) showAlert(errors.join(', '))
      render()
      if (el.auto.checked) send(true)
   }

   function removeFile(id) {
      files = files.filter(function (f) {
         if (f.id === id) URL.revokeObjectURL(f.url)
         return f.id !== id
      })
      render()
   }

   // Large files are sent in small chunks (below the PeerJS MTU) instead of one big
   // message, so PeerJS never has to split/reassemble them and memory stays low.
   var CHUNK_SIZE = 12 * 1024
   var MAX_BUFFERED = 1024 * 1024

   function waitDrain() {
      var dc = conn && conn.dataChannel
      if (!dc || dc.bufferedAmount < MAX_BUFFERED) return Promise.resolve()
      return new Promise(function (resolve) { setTimeout(resolve, 20) }).then(waitDrain)
   }

   function sendChunked(file, key) {
      var total = Math.ceil(file.size / CHUNK_SIZE)
      var tid = key + '-' + Date.now()

      conn.send({ type: 'photo-start', id: tid, name: key, mimeType: file.type, size: file.size, total: total })

      function next(index) {
         if (index >= total) {
            conn.send({ type: 'photo-end', id: tid })
            return Promise.resolve()
         }
         if (!conn || !conn.open) return Promise.reject(new Error('Disconnected'))
         var from = index * CHUNK_SIZE
         return file.slice(from, Math.min(from + CHUNK_SIZE, file.size)).arrayBuffer().then(function (buf) {
            conn.send({ type: 'photo-chunk', id: tid, index: index, data: buf })
            return waitDrain()
         }).then(function () { return next(index + 1) })
      }
      return next(0)
   }

   function sendOne(item) {
      if (!conn || !conn.open) {
         item.status = 'failed'; item.message = 'Not connected'; render()
         return Promise.resolve()
      }
      item.status = 'sending'; item.message = ''; render()

      var key = item.id + '-' + item.file.name
      // The ack timeout only starts after the whole file has been sent
      var t = null
      var ack = new Promise(function (resolve) {
         acks[key] = function (m) { clearTimeout(t); resolve(m) }
         item.startAckTimer = function () {
            t = setTimeout(function () {
               resolve({ type: 'ack', name: key, ok: false, message: 'Timeout' })
            }, ACK_TIMEOUT)
         }
      })

      return sendChunked(item.file, key).then(function () {
         item.startAckTimer()
         return ack
      }).catch(function (err) {
         clearTimeout(t)
         return { ok: false, message: (err && err.message) || 'Failed to send' }
      }).then(function (res) {
         delete acks[key]
         delete item.startAckTimer
         if (res.ok) { item.status = 'sent' }
         else { item.status = 'failed'; item.message = res.message || 'Failed' }
         render()
      })
   }

   function send(onlyReady) {
      if (isSending || status !== 'connected') return
      var queue = files.filter(function (f) {
         return f.status === 'ready' || (!onlyReady && f.status === 'failed')
      })
      if (!queue.length) return

      isSending = true
      render()
      queue.reduce(function (p, item) {
         return p.then(function () { return sendOne(item) })
      }, Promise.resolve()).then(function () {
         isSending = false
         render()
         if (navigator.vibrate) navigator.vibrate(60)
         if (el.auto.checked && files.some(function (f) { return f.status === 'ready' })) send(true)
      })
   }

   // ---------- render ----------
   function count(s) { return files.filter(function (f) { return f.status === s }).length }

   function render() {
      var connected = status === 'connected'
      var ended = status === 'expired' || status === 'disconnected'

      el.pill.className = 'pill ' + (connected ? 'ok' : ended ? 'err' : 'wait')
      el.pillText.textContent = STATUS_TEXT[status]
      show(el.connecting, status === 'connecting')
      show(el.ended, ended)
      el.endedTitle.textContent = STATUS_TEXT[status]
      show(el.app, connected)
      show(el.sendbar, connected)

      var total = files.length
      var ready = count('ready'), failed = count('failed'), sending = count('sending'), sent = count('sent')
      var pending = ready + failed

      el.dropTitle.textContent = total ? 'Add more files' : 'Add files to send'
      el.btnCamera.disabled = el.btnFiles.disabled = isSending

      show(el.summary, total > 0)
      el.sumLeft.textContent = total + ' file' + (total === 1 ? '' : 's')
      el.sumRight.textContent = sent + ' sent' + (failed ? ' · ' + failed + ' failed' : '')
      show(el.bar, isSending)
      el.barFill.style.width = total ? Math.round(((sent + sending / 2) / total) * 100) + '%' : '0'

      el.grid.textContent = ''
      files.forEach(function (f) {
         var item = document.createElement('div')
         item.className = 'item ' + (f.status === 'sent' ? 'sent' : f.status === 'failed' ? 'failed' : '')

         var img = document.createElement('img')
         img.src = f.url; img.alt = f.file.name
         img.onclick = function () { el.previewImg.src = f.url; show(el.preview, true) }
         item.appendChild(img)

         if (f.status === 'sending') {
            var ov = document.createElement('div'); ov.className = 'ov'
            var sp = document.createElement('span'); sp.className = 'spinner'
            ov.appendChild(sp); item.appendChild(ov)
         }
         if (f.status === 'sent') {
            var ck = document.createElement('span'); ck.className = 'check'; ck.textContent = '✓'
            item.appendChild(ck)
         }
         if (f.status === 'failed') {
            var er = document.createElement('span'); er.className = 'err'; er.textContent = f.message || 'Failed'
            item.appendChild(er)
         }
         if (f.status === 'ready' || f.status === 'failed') {
            var rm = document.createElement('button')
            rm.type = 'button'; rm.className = 'rm'; rm.textContent = '×'
            rm.setAttribute('aria-label', 'Remove')
            rm.onclick = function () { removeFile(f.id) }
            item.appendChild(rm)
         }
         el.grid.appendChild(item)
      })

      var allDone = sent > 0 && pending === 0 && !isSending
      show(el.doneMsg, allDone)
      el.doneMsg.textContent = '✓ ' + sent + ' file' + (sent === 1 ? '' : 's') + ' sent to your computer'

      el.send.disabled = !pending || isSending
      if (isSending) {
         el.send.textContent = 'Sending…'
      } else {
         el.send.textContent = pending
            ? 'Send ' + pending + ' file' + (pending === 1 ? '' : 's')
            : 'Add a file to send'
      }
   }

   // ---------- events ----------
   function onInput(e) {
      var list = Array.prototype.slice.call(e.target.files || [])
      e.target.value = ''
      if (list.length) addFiles(list)
   }
   el.inCamera.addEventListener('change', onInput)
   el.inFiles.addEventListener('change', onInput)
   el.btnCamera.addEventListener('click', function () { el.inCamera.click() })
   el.btnFiles.addEventListener('click', function () { el.inFiles.click() })
   el.send.addEventListener('click', function () { send(false) })
   el.auto.addEventListener('change', function () { if (el.auto.checked) send(true) })
   el.retry.addEventListener('click', function () { window.location.reload() })
   el.preview.addEventListener('click', function () { show(el.preview, false) })

   el.drop.addEventListener('dragover', function (e) { e.preventDefault(); if (!isSending) el.drop.classList.add('over') })
   el.drop.addEventListener('dragleave', function () { el.drop.classList.remove('over') })
   el.drop.addEventListener('drop', function (e) {
      e.preventDefault()
      el.drop.classList.remove('over')
      if (isSending) return
      var list = Array.prototype.slice.call(e.dataTransfer.files || [])
      if (list.length) addFiles(list)
   })

   window.addEventListener('pagehide', function () {
      if (conn) conn.close()
      if (peer) peer.destroy()
   })

   render()
   connect()
})()
