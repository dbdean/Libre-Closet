---
name: libre-closet-e2e
description: Run end-to-end Playwright Chromium tests against an isolated Libre-Closet Docker container without touching production /data.
---

# Libre-Closet E2E Testing (Docker + Playwright)

Use this procedure to verify UI and HTMX flows end-to-end against the built `homeassistant-libre-closet:latest` image.

## 1. Start an ephemeral container
Run on an unused port (e.g. `3002`) with `AUTH_ENABLED=false` and a temporary `/data` directory:
```bash
docker rm -f lc-e2e 2>/dev/null || true
rm -rf /tmp/lc-e2e-data && mkdir -p /tmp/lc-e2e-data
docker run -d --name lc-e2e -p 3002:3000 -v /tmp/lc-e2e-data:/data -e AUTH_ENABLED=false -e PORT=3000 homeassistant-libre-closet:latest
```

## 2. Run Playwright via `mcr.microsoft.com/playwright:v1.57.0-noble`
Because `node_modules` may have a newer Playwright version than the Docker image's preinstalled browser, launch Chromium with the image's `executablePath`:
`/ms-playwright/chromium_headless_shell-1200/chrome-headless-shell-linux64/chrome-headless-shell`

Mount the test script directory and `node_modules`:
```bash
docker run --rm --network host \
  -v <scratch_dir>:/scratch \
  -v /home/davie/homeassistant/forks/Libre-Closet/node_modules:/scratch/node_modules \
  mcr.microsoft.com/playwright:v1.57.0-noble \
  node /scratch/<test_script>.mjs
```

- Cover both **direct navigation** and **`hx-boost` navigation** when testing page scripts/modals.
- Verify HTTP responses (e.g. `POST` status and `HX-Redirect` destination) and final rendered DOM state.
- Attach `page.on('pageerror', ...)` and `page.on('console', ...)` listeners and fail on unexpected runtime/CSP/module errors, not just missing DOM elements.
- Exercise the full user interaction (e.g., clicking triggers, opening `#maskEditorDialog`, uploading a real image, accepting/closing the modal, and submitting the form) rather than checking initial page render alone.
- For garment/selfie photo flows: `/wardrobe/new` does not include `#photoInput` (upload garment photos via `POST /wardrobe/:id/photo` or on `/wardrobe/:id`), and in offline E2E containers set `localStorage.setItem('bgRemovalEnabled', 'false')` before triggering `#photoInput` with a valid decodable PNG so `#bgStatus` clears.

## 3. Clean up
```bash
docker rm -f lc-e2e && rm -rf /tmp/lc-e2e-data
```
