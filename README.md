# GX ONE Cashier – Upload Photo (vanilla)

Public upload page: plain HTML + CSS + JavaScript, no framework, no build step, no login.
Connects to the desktop (Close Shift "EDC File" field) through PeerJS (WebRTC, peer-to-peer).

## How it connects
1. Desktop creates a peer (random `peerId`) and shows a QR with `https://<this-domain>/?s=<peerId>`.
2. This page reads `?s=`, creates its own peer, and calls `peer.connect(<peerId>)`.
3. After the handshake via the PeerJS signaling server, photos go directly phone → desktop.

## Message protocol (same as the cashier receive hook)
- Sent (files are chunked, 12 KB each): `{ type:'photo-start', id, name, mimeType, size, total }` → `{ type:'photo-chunk', id, index, data:ArrayBuffer }`… → `{ type:'photo-end', id }`
- Legacy single message still accepted by the desktop: `{ type:'photo', name, mimeType, size, data:ArrayBuffer }`
- Received: `{ type:'ack', name, ok, message? }` · `{ type:'rejected', message }`
- Images only, no file size limit.

## Run locally
```
python3 -m http.server 5174
# open http://<your-ip>:5174/?s=<peerId>
```

## Deploy
Copy the whole folder to any static host over HTTPS (Nginx, Netlify, Vercel, Cloudflare Pages).
Send header `Referrer-Policy: no-referrer`. No SPA fallback needed.
`vendor/peerjs.min.js` is PeerJS 1.5.5 (served locally, no CDN).
Then set `VITE_PHONE_CAMERA_BASE_URL=https://<this-domain>` in the cashier build.
Across NAT/VPN a TURN server may be needed.
