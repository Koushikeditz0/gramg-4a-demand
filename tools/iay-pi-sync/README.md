# IAY Pi Sync

Raspberry Pi-তে চলে। প্রতি ঘণ্টায় VB-G RAM G-এর public report-গুলো (R4.2, R4.4, R6.12) login ছাড়াই পড়ে, তারপর প্রতিটা GP-র IAY data **IAY Tracker**-এ পাঠায়। এর জন্য PC বা Chrome খোলা রাখতে হয় না। Data পড়ার যুক্তি IAY Phase Report Tampermonkey script-এরই (`vbr-core.js` file-টা script থেকে হুবহু নেওয়া)।

## ১. Pi-তে file আনা

```bash
cd ~
git clone https://github.com/Koushikeditz0/gramg-4a-demand.git
cd gramg-4a-demand/tools/iay-pi-sync
cp .env.example .env
nano .env        # SYNC_KEY= এর পরে Tracker-এর sync key paste করো
```

Sync key পাবে IAY Tracker → **📡 Tampermonkey live sync** থেকে। Tampermonkey script যে key ব্যবহার করছে, সেটাই এখানে দিতে পারো। **নতুন key বানালে পুরোনো key বন্ধ হয়ে যায়**, তখন দুই জায়গাতেই নতুন key বসাতে হবে।

## ২. প্রথমে test (কিছুই পাঠায় না)

```bash
docker compose build
docker compose run --rm iay-pi-sync node iay-sync.js --once --dry-run
```

Log-এ প্রতিটা GP-র জন্য `(dry run) PETLA: 1873 works, 3177 MR`-এর মতো লাইন এলে portal ঠিকমতো পড়া যাচ্ছে।

## ৩. একবার আসল sync

```bash
docker compose run --rm iay-pi-sync node iay-sync.js --once
```

এরপর Tracker-এ 🔄 Refresh চাপো। GP-র "Report" সময় এখনকার সময় দেখালে sync হয়েছে।

## ৪. সবসময় চালু রাখা

```bash
docker compose up -d
docker logs -f iay-pi-sync      # log দেখা (Ctrl+C চাপলে শুধু log দেখা বন্ধ হয়, sync চলতে থাকে)
```

`restart: unless-stopped` থাকায় Pi reboot হলেও নিজে থেকে আবার চালু হবে। শেষ run-এর ফল `data/status.json`-এ লেখা থাকে।

## Settings (`.env`)

| নাম | কাজ |
|---|---|
| `SYNC_KEY` | Tracker-এর sync key (দরকারি) |
| `INTERVAL_MIN` | কত মিনিট পরপর চলবে (কমপক্ষে 15; default 60) |
| `ACTIVE_HOURS` | ভারতীয় সময়ে কোন ঘণ্টাগুলোতে চলবে, যেমন `6-23`; মাঝরাত পেরোলে `6-0` (সকাল ৬টা থেকে রাত ১টা পর্যন্ত) |
| `GPS` | খালি রাখলে পুরো block; নির্দিষ্ট GP চাইলে `PETLA,OKRABARI` |
| `R42_URL`, `R44_URL`, `R612_URL` | Report-এর link; খালি রাখলে script-এর DINHATA-I link ব্যবহার হয় |
| `EMP_URLS` | ঐচ্ছিক: GP-wise "Employment Provided" report-এর link (beneficiary-র নামের জন্য), যেমন `{"PETLA":"https://…"}`। না দিলে Tracker-এ আগে থেকে থাকা নাম রেখে দেওয়া হয় |

## সকালের summary (ntfy)

`.env`-এ `NTFY_URL` দিলে প্রতিদিন `DIGEST_TIME`-এ (default সকাল ৯টা) তোমার phone-এর ntfy app-এ একটা summary আসবে। তাতে থাকবে আগের pending, আজ আর কাল কতগুলো fill, WL বাকি, পরের MR কতগুলো লাগবে, কোন GP-তে সবচেয়ে বেশি pending, আর last update-এর সময়। Message-এ চাপলে public report খুলবে।

1. ntfy app-এ (Android) তোমার server যোগ করো, তারপর `iay-report` topic subscribe করো।
2. `.env`-এ `NTFY_URL=http://<Pi-র IP>:2586`, `PUBLIC_URL=<public link>` দাও। শুধু নিজের GP-র message চাইলে `DIGEST_GP=PETLA` দাও। Sync তখনও পুরো block-এরই হবে।
3. এখনই একবার পাঠিয়ে test করো:
   ```bash
   docker compose run --rm iay-pi-sync node iay-sync.js --digest-now
   ```
4. `docker compose up -d` চালাও।

## Update

```bash
cd ~/gramg-4a-demand && git pull
cd tools/iay-pi-sync && docker compose up -d --build
```

## সমস্যা হলে

- **`Sync key is not valid`**: Tracker-এ নতুন key বানানো হয়েছে, অথবা key বন্ধ করা হয়েছে। নতুন key `.env`-এ বসিয়ে `docker compose up -d` চালাও।
- **`Page failed to load` / `HTTP 403`**: portal সাময়িকভাবে বন্ধ, অথবা Pi-কে আটকাচ্ছে। পরের run-এ আবার চেষ্টা হবে। বারবার এলে `INTERVAL_MIN` বাড়াও।
- **`R6.12 not read`**: mandays আর Job Card আগের মতোই থেকে যাবে, MR-এর status তবুও update হবে।
- Portal-এ খুব বেশি চাপ যাতে না পড়ে, তাই 15 মিনিটের কম interval দেওয়া যায় না।

## Payment pipeline (Gram Setu SQL v220)
প্রতিবার চলার সময় Pi এখন IAY ছাড়াও **সব work-এর MR-wise data** (MR filled / Zero, e-MB, AE verification, Wagelist) একই sync key দিয়ে Gram Setu-তে পাঠায় (`mr_report_sync`)। Admin → 💸 Pipeline-এ MR fill → e-MB → AE verification → Wage List ধাপ এখান থেকেই দেখা যায়। নতুন কিছু বসাতে হবে না: Gram Setu-তে v220 SQL চালানো থাকলেই হবে, না থাকলে log-এ শুধু একটা ⚠ লাইন আসে, IAY sync আগের মতোই চলে। নতুন code নিতে Pi-তে `git pull` করে `docker compose up -d --build` দিন।

## 📒 Work Register (রাতে একবার)

Gram Setu Report page-এর 📒 Register tab-এর জন্য Pi দিনে একবার R6.12 **সব category, সব work type** দিয়ে পড়ে (login ছাড়া), প্রতিটা GP-র data gzip করে Cloudflare Worker `gramg-photo`-কে পাঠায়। Worker সেটা R2 bucket-এ `register/<GP prefix>.json.gz` নামে রাখে। Supabase-এ কিছু লেখা হয় না, K-Desk লাগে না।

`.env`-এ যোগ করো:

| নাম | কাজ |
|---|---|
| `REGISTER_URL` | Worker-এর ঠিকানা, যেমন `https://gramg-photo.koushikeditz0.workers.dev` (খালি = বন্ধ) |
| `REGISTER_KEY` | একটা লম্বা গোপন লেখা; Worker-এর secret `REGISTER_KEY`-এ হুবহু একই লেখা দিতে হবে |
| `REGISTER_AT` | কখন চলবে (ভারতীয় সময়), default `21:00`; ওই সময়ের পরের প্রথম hourly run-এর শেষে চলে |
| `REGISTER_DISTRICT`, `REGISTER_BLOCK` | ঐচ্ছিক। না দিলে hourly run-এর block-ই ব্যবহার হয় |

Test (কিছু পাঠায় না, `data/register-<prefix>.json` file বানায়):

```bash
docker compose run --rm iay-pi-sync node iay-sync.js --register-now --dry-run
```

এখনই একবার পাঠানো: `docker compose run --rm iay-pi-sync node iay-sync.js --register-now`

চলতি FY-র Booked/Paid আসে `R612_URL`-এর `fin_year=`-এর FY থেকে। **প্রতি এপ্রিলে** নতুন FY-র R6.12 link `.env`-এর `R612_URL`-এ বসাতে হবে।

## 💳 Payment reports → Cloudflare D1 (2026-12-02)

Gram Setu Report page-এর **💳 Payment** tab-এর জন্য Pi এই public report-গুলো পড়ে (login লাগে না):

| Report | কখন | কী রাখে |
|---|---|---|
| Dynamic Muster Track, *payment pending* | সকাল ৯টা থেকে রাত ৯টা, প্রতি ২ ঘণ্টায় | প্রতিটা MR: fill, WL, FTO, 1st / 2nd sign কোন ধাপে, কত দিন আটকে |
| Dynamic Muster Track, *payment done* | রাত ২টোয় একবার | যেগুলোর FTO sign হয়ে গেছে |
| R8.1.1 FTO Status (block) + FTO sent to Bank (GP) | প্রতি run-এ | প্রতি GP-র sign/bank বাকি, প্রতি FTO-র টাকা, rejected, invalid A/c |
| R14.3 Delay Monitoring (block) | প্রতি run-এ | T+1 থেকে T+7 দেরির সংখ্যা |

Data যায় Worker `gramg-photo` → Cloudflare D1 database `gs_reports`। **Supabase-এ কিছু লেখা হয় না।** শুধু বদলানো row পাঠানো হয়, আর Worker দিনে 80,000 write-এর বেশি নেয় না (D1 free = 100,000)। প্রথম দিন পুরো block একসাথে না ঢুকলে বাকিটা পরের run-গুলোতে নিজে থেকে ঢোকে।

**আলাদা কিছু বসাতে হয় না:** `REGISTER_URL` আর `REGISTER_KEY` থাকলেই এটা চালু হয়ে যায় (Work Register-এর একই Worker আর key)। বন্ধ রাখতে `.env`-এ `PAY_REPORTS=off`।

ঐচ্ছিক settings (`.env`):

| নাম | কাজ |
|---|---|
| `PAY_EVERY_MIN` | দিনের run কত মিনিট পরপর (default 120, কমপক্ষে 60; আসলে `INTERVAL_MIN`-এর পরের run-এ চলে) |
| `PAY_HOURS` | দিনের run কোন ঘণ্টায় (default `9-21`) |
| `PAY_NIGHT_AT` | রাতের run (pending + paid), default `02:00` |
| `PAY_GPS` | খালি = শুধু Gram Setu-তে active GP-গুলো (SQL v249, `SYNC_KEY` দিয়ে পড়ে; নতুন GP যোগ করলে নিজে থেকে ধরে); v249 না চললে block-এর সব GP। নির্দিষ্ট চাইলে `PETLA,MATALHAT` |
| `PAY_MAX_ROWS` | এক run-এ সর্বোচ্চ কত বদলানো row (default 6000) |
| `MT_URL`, `FTO_URL`, `DELAY_URL` | Report-এর link। খালি রাখলে DINHATA-I 2026-27-এর link। **প্রতি এপ্রিলে** নতুন FY-র link বসাতে হবে (portal-এ report খুলে address bar থেকে copy) |
| `PAY_TXN_GPS` | যে GP-গুলোর FTO 1st/2nd sign-এ আটকে থাকা list আর worker-wise payment (paid WL-wise, rejected/pending worker-wise) আনা হবে। খালি রাখলে Gram Setu-র সব active GP। শুধু কয়েকটা চাইলে কমা দিয়ে লেখো (যেমন `WB-08-005-014`) |

Test (কিছু পাঠায় না, `data/pay-dry.json` বানায়):

```bash
docker compose run --rm iay-pi-sync node iay-sync.js --pay-now --dry-run
```

এখনই একবার পাঠানো: `docker compose run --rm iay-pi-sync node iay-sync.js --pay-now` (paid সহ: শেষে `--with-done`)

## আজকের NMMS PD (পুরো Block) → Cloudflare D1

Public "NMMS Daily Attendance" report (login লাগে না) থেকে Block-এর প্রতিটা GP-র আজকের Works, Muster roll আর Persondays পড়ে Worker `/reports/snap` (t `nmms`) দিয়ে D1 table `nmms_block`-এ রাখে। আলাদা public page `v2/nmms.html?b=WB-08-005`-এ দেখায় (PBAY Muster Roll Summary-তে শুধু link)। Website-এ বসাতে `nmms.html?b=WB-08-005&embed=1` iframe-এ দেওয়া যায়। Supabase ছোঁয় না। Payment reports-এর `REGISTER_URL` + `REGISTER_KEY` দিয়েই চলে; block code আসে `PAY_BLOCK_CODE` বা আগের payment run থেকে।

| নাম | কাজ |
|---|---|
| `NMMS_TODAY` | default **off**: এখন Worker নিজেই page খুললে NMMS live পড়ে (5 মিনিট মনে রাখে)। Pi দিয়েও পড়াতে চাইলে `on` |
| `MR_DAYS` | default **on**: প্রতিটা filled PBA MR (WL হয়নি) পাতার P গুনে mandays → Gram Setu Payment pipeline-এ amount = mandays × wage rate (SQL v251 লাগবে)। `off` = বন্ধ। মনে রাখে `data/mr-days.json`-এ |
| `MR_DAYS_MAX` | প্রতি run-এ কতগুলো MR পাতা পড়বে (default 400, বাকিগুলো পরের run-এ) |
| `NMMS_EVERY_MIN` | কত মিনিট পরপর (default 60, কমপক্ষে 30; আসলে `INTERVAL_MIN`-এর পরের run-এ চলে) |
| `NMMS_HOURS` | কোন ঘণ্টায় (default `7-20`) |

যে GP-তে সেদিন হাজিরা নেই, report সেটা দেখায় না, তাই page-এ 0। Test: `docker compose run --rm iay-pi-sync node iay-sync.js --nmms-now --dry-run` (`data/nmms-dry.json`); এখনই পাঠানো: `--nmms-now`।
