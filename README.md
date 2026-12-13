# رادار المنح | Scholarship Radar

**الوضوح هو ميزتك.** رادار المنح ينظّم المنح الدراسية الموثّقة بالمصدر الرسمي وتاريخ آخر تحقّق، ويحوّل كل منحة تتابعها إلى خطوات واضحة حتى يوم التقديم.

**Clarity is your advantage.** Scholarship Radar organises scholarships verified against their official source, with a visible last-verified date, and turns every scholarship you follow into clear next steps until submission day.

🌐 **Live site / الموقع:** https://ali-mohamed-abdelwahed.github.io/scholarship-radar/

> نسخة تجريبية محدودة · Limited beta (up to 50 users)

---

## لماذا رادار المنح؟ | Why Scholarship Radar?

- ✅ **مصدر رسمي لكل منحة** — رابط الجهة المانحة ظاهر في كل بطاقة.
- 🗓️ **تاريخ آخر تحقّق ظاهر** بجانب كل موعد نهائي.
- 🔍 **موعد مؤكد أم متوقع؟** نفرّق بينهما بوضوح، بلا تجميل.
- 🎯 **قائمة شخصية خاصة** — منحك ومراحلها لا يراها غيرك.
- 🚫 **بلا وعود** — لا نعد بالقبول، ولا نطلب دفعًا أو مستندات حساسة في النسخة التجريبية.

- ✅ **An official source for every scholarship** — the funder's own link on every card.
- 🗓️ **A visible last-verified date** next to every deadline.
- 🔍 **Confirmed or expected deadline?** We label the difference clearly.
- 🎯 **A private personal list** — your scholarships and stages are yours alone.
- 🚫 **No false promises** — no guarantee of acceptance, and no payment or sensitive documents requested during the beta.

## كيف يعمل؟ | How it works

1. **اكتشف | Discover** — تصفّح منحًا موثّقة بالمصدر الرسمي، مع التغطية والموعد وحالة التأكد. ابحث بالاسم أو الدولة أو التخصص، وصفِّ حسب الماجستير أو الدكتوراه أو قرب الإغلاق.
2. **تابع | Follow** — أضف المنحة إلى قائمتك الخاصة، منفصلة تمامًا عن قوائم باقي المستخدمين.
3. **جهّز | Prepare** — تابع مرحلتك وخطوتك التالية وموعدها: مهتم، أجهّز، قدّمت، ثم النتيجة.

## الميزات | Features

- بحث وفلاتر سريعة (الكل، ماجستير، دكتوراه، قريب الإغلاق، موعد مؤكد)
- حساب شخصي بالبريد الإلكتروني مع رسالة تأكيد قبل أول دخول
- عزل كامل بين حسابات المستخدمين، وحق إلغاء المتابعة وحذف الحساب
- صفحتا الشروط والخصوصية للنسخة التجريبية
- واجهة عربية أولًا باتجاه RTL

- Search with quick filters (all, master's, PhD, closing soon, confirmed deadline)
- Personal account with email confirmation before first sign-in
- Full isolation between user accounts, with the right to unfollow and delete your account
- Terms and privacy pages for the beta
- Arabic-first, RTL interface

## التقنية | Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | HTML, CSS, vanilla JavaScript (no build step) |
| Backend / Auth | Supabase (publishable key + Row Level Security) |
| Hosting | GitHub Pages, deployed from `main` / root |

## ملفات المشروع | Project files

| File | Purpose |
| --- | --- |
| `index.html` | الصفحة الرئيسية · Landing page and app shell |
| `styles.css` | التصميم · Styles |
| `app.js` | منطق التطبيق · Application logic |
| `config.js` | إعدادات الاتصال العامة · Public client configuration |
| `terms.html` | الشروط · Terms |
| `privacy.html` | الخصوصية · Privacy policy |

## التشغيل محليًا | Run locally

لا توجد خطوة بناء. قدّم المجلد بأي خادم ثابت:

No build step is required. Serve the folder with any static server:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

## الأمان | Security notes

- يحتوي `config.js` على مفتاح Supabase **القابل للنشر (publishable)** فقط، وهو مصمم للاستخدام في المتصفح.
- لا توجد أي مفاتيح سرية أو مفاتيح `service_role` في هذا المستودع، ويجب ألا تُضاف أبدًا.
- حماية البيانات تعتمد على سياسات Row Level Security في Supabase.

- `config.js` contains only the Supabase **publishable** key, which is designed for browser use.
- No secret keys or `service_role` keys exist in this repository, and none must ever be added.
- Data protection relies on Supabase Row Level Security policies.

## تنبيه | Disclaimer

المعلومات إرشادية ولا تغني عن صفحة المنحة الرسمية. تحقّق دائمًا من المصدر الرسمي قبل التقديم، فالمواعيد والشروط قد تتغير.

Information here is guidance only and does not replace the official scholarship page. Always verify with the official source before applying, as deadlines and conditions can change.

---

صُنع بواسطة **Ali Mohamed Abdelwahed** · Built by **Ali Mohamed Abdelwahed**
