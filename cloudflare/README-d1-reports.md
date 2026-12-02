# Cloudflare D1 for payment reports (one-time setup)

Worker `gramg-photo` now also serves `/reports/*` (code: `gramg-photo-worker.js`). It needs one D1 database.
Old routes (photos, Work Register) do not change; until D1 is linked, only the 💳 Payment tab says "not switched on yet".

1. Cloudflare dashboard → **Storage & Databases → D1 → Create database** → name `gs_reports` (location: Asia-Pacific).
2. Open `gs_reports` → **Console** → paste everything from `d1-reports-schema.sql` → **Execute**.
3. **Workers & Pages → gramg-photo → Settings → Bindings → Add → D1 database** → variable name `REPORTS`, database `gs_reports` → Save.
4. **gramg-photo → Edit code** → replace with the new `gramg-photo-worker.js` → **Deploy**.
   (Secret `REGISTER_KEY` is the same one the Pi already uses; nothing new.)
5. On the Pi: `git pull`, then `docker compose up -d --build` (see `tools/iay-pi-sync/README.md`, 💳 section).

Optional: Worker variable `D1_WRITE_CAP` (default 80000) = most rows the Worker writes per UTC day.
Free limits used: 5 GB / 500 MB per DB, 5,000,000 rows read and 100,000 rows written per day (reset 05:30 IST).
Size: about 4–5 MB per GP per year.
