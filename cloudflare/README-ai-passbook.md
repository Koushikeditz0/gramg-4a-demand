# 🤖 AI passbook check চালু করা (একবারের কাজ)

Admin → **Account check**-এ প্রতিটা নতুন account copy-র ছবি Cloudflare Workers AI পড়ে
account নম্বর, IFSC আর নাম বের করে। Admin panel সেটা Supervisor-এর দেওয়া তথ্যের সঙ্গে মিলিয়ে দেখায়,
খালি ঘর ভরে দেয়, আর না মিললে লাল/হলুদ সতর্কবার্তা দেয়। **Verify সবসময় Admin নিজে চাপেন।**

## Data কোথায় যায়
- ছবি আগে থেকেই Cloudflare R2-তে থাকে। AI-ও একই Cloudflare account-এর Workers AI, অন্য কোনো কোম্পানি নয়।
- Cloudflare-এর নিয়ম: Workers AI ছবি বা উত্তর রেখে দেয় না, আর AI শেখাতে ব্যবহার করে না
  (https://developers.cloudflare.com/workers-ai/platform/data-usage/)।
- AI-র পড়া database-এ বসে না। শুধু Admin-এর browser tab-এ থাকে, tab বন্ধ করলে মুছে যায়।
- AI-কে বলা আছে Aadhaar, phone, ঠিকানা, জন্মতারিখ না পড়তে।

## খরচ
Workers AI-তে রোজ 10,000 Neuron free। একটা passbook পড়তে মোটামুটি 50–70 Neuron লাগে, মানে রোজ ~150টা ছবি free-তে।
Worker নিজেও দিনে `AI_DAILY_CAP` (default 150)-এর বেশি পড়ে না, তাই Workers Free plan-এ কোনো বিল আসবে না;
সীমা পেরোলে সেদিন শুধু AI চেক বন্ধ থাকে, বাকি সব আগের মতো চলে।

## চালু করার ধাপ
1. Cloudflare dashboard → **Workers & Pages → gramg-photo → Settings → Bindings → Add → Workers AI** →
   variable name `AI` → Save।
2. **gramg-photo → Edit code** → নতুন `gramg-photo-worker.js` পুরোটা paste → **Deploy**।
3. (ঐচ্ছিক) Settings → Variables: `AI_DAILY_CAP` (দিনে কতগুলো ছবি), `AI_MODEL` (অন্য model চাইলে;
   default `@cf/meta/llama-4-scout-17b-16e-instruct`)।
4. Admin panel → Account check → একটা নতুন কপি খুলুন। ডানদিকে **🤖 AI চেক** বাক্স আসবে।

Worker update না হওয়া পর্যন্ত বাক্সে লেখা থাকবে "AI চেক এখনো চালু হয়নি", বাকি সব আগের মতোই কাজ করবে।
SQL চালাতে হবে না।

## কী কী সতর্ক করে
- Account নম্বর ছবির সঙ্গে না মিললে (কোন সংখ্যা আলাদা, লাল দাগে)
- Supervisor account-এর জায়গায় CIF / Customer নম্বর দিলে
- IFSC না মিললে
- এই bank-এর account সাধারণত যত সংখ্যার হয়, তার সঙ্গে না মিললে (SBI 11, PNB 16, BoB 14, UBI 15, BOI 15, UCO 14, Central 10)
- Passbook-এর নাম worker-এর নামের সঙ্গে কম মিললে (ভুল লোকের passbook?)
- একই account নম্বর আরেকজনের কপিতে থাকলে

লাল সতর্কবার্তা খোলা থাকলে Verify চাপলে আরেকবার জিজ্ঞেস করে। সেখানে Enter চাপলে হবে না, লাল বোতামটা নিজে চাপতে হয়।
