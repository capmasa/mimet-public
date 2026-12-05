# mimet Tracker (`v2/tracker.js`)

Auditable, zero-dependency browser telemetry script for [mimet](https://mimet.dev) (`<= 7 KB` gzipped, MIT licensed).

## Usage

Drop a single `defer` script tag into your `<head>`:

```html
<script
  defer
  src="https://mimet.dev/v2/tracker.js"
  data-v="2"
  data-content="public"
  data-key="pk_live_YOUR_PUBLIC_KEY"
></script>
```

### Script Attributes

| Attribute | Values | Default | Description |
| :--- | :--- | :--- | :--- |
| `data-key` | `pk_live_...` | Required | Project public write key from `https://mimet.dev/dashboard`. |
| `data-v` | `2` | `1` | Enables v2 block exposure, micro-behaviors, and Content Map support. |
| `data-content` | `public` \| `allowlist` \| `off` | `allowlist` | Controls Content Map copy extraction. Use `public` on public marketing pages; keep `allowlist` behind login. |
| `data-endpoint` | Origin URL | Script origin | Optional override for self-hosted ingest endpoints. |

### HTML Element Attributes

| Attribute | Description |
| :--- | :--- |
| `data-track-conversion="signup_cta"` | Marks a CTA click as a conversion event. |
| `data-mt-ignore` | Excludes an element and its subtree from block views, clicks, and Content Map extraction (e.g. floating widgets). |
| `data-mt-content="allow"` | Opts an element into Content Map extraction when `data-content="allowlist"` is active. |
| `data-mt-block="pricing"` | Assigns a stable block ID to a section. |

## Privacy & Security Guarantees

- **Zero form input capture:** Never reads `.value`, `.defaultValue`, `FormData`, or browser `validationMessage`.
- **No cookies or `localStorage`:** Uses an ephemeral per-tab session ID only.
- **Client-side PII masking:** Masks email addresses, 10+ digit numbers, postal codes, and token-like strings before transmission.
- **Browser auto-translate guard:** Skips Content Map and text extraction while browser auto-translation (`translated-ltr`/`translated-rtl` or mutated `<html lang>`) is active.
- **No CORS preflight:** Sends via `text/plain;charset=UTF-8` using `navigator.sendBeacon` / `fetch(..., { keepalive: true })`.

## License

MIT — Copyright (c) 2026 Powerhealth Inc.
