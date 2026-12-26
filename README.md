# Muse Tools

A small collection of fast, dependency-free web utilities that run **entirely in your browser** — no sign-up, no server, no uploads, and no network calls. Every byte stays on your device.

**Live site:** https://chen19840723.github.io/muse-tools/

## Tools

| Tool | What it does | Live |
| --- | --- | --- |
| **Cronline** | Understand any cron expression in plain English and see exactly when it fires next — computed and self-verified locally. | https://chen19840723.github.io/muse-tools/cronline/ |
| **Subline** | Subnet & CIDR calculator for IPv4 and IPv6: network, mask, host range, binary, plus self-checked split / VLSM / summarise. | https://chen19840723.github.io/muse-tools/subline/ |
| **JWTKit** | Decode and inspect JSON Web Tokens locally — header, payload and expiry at a glance; HMAC/RSA/ECDSA verification in-page. | https://chen19840723.github.io/muse-tools/jwtkit/ |
| **Epochline** | Convert Unix timestamps to human dates and back — seconds or milliseconds auto-detected, UTC / local / any IANA time zone, plus relative time and a live clock. | https://chen19840723.github.io/muse-tools/epochline/ |

## Privacy & design

- **Offline-first / zero outbound.** All tools are pure static files (`index.html` + `style.css` + `core.js` + `app.js`) with no external dependencies. The Content-Security-Policy shipped in each `_headers` sets `connect-src 'none'`, so the pages cannot phone home.
- **Self-checked results.** Where a tool computes a derived value (cron next-run, subnet split/VLSM, JWT signature), it re-verifies the result before reporting success instead of returning numbers that merely look right.
- **Nothing to install.** Open the pages in any modern browser. Works offline once loaded.

## Repository layout

The site is served from the **`gh-pages`** branch via GitHub Pages:

```
index.html            # hub / landing page
cronline/             # Cronline tool
subline/              # Subline tool
jwtkit/               # JWTKit tool
epochline/            # Epochline tool
sitemap.xml           # sitemap for search engines
robots.txt            # crawler policy
```

## License

MIT
