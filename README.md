# עינתן

יועץ להורים ברוח הגישה של עינת נתן, מתוך 152 פרקים של הפודקאסט "אמא אבא" / "אמא אמא".
כלי אישי ולא רשמי, שאינו קשור לעינת נתן או לפודקאסט. הסיכומים נכתבו מתוך התמלילים האוטומטיים של ספוטיפיי.

## איך זה בנוי
- `index.html`: האפליקציה (אפשר להתקין אותה למסך הבית, ועובדת גם בלי אינטרנט במצב חיפוש פרקים).
- `kb.json`: סיכומי הפרקים. `index.txt`, `ep/NNN.txt`, `principles.he.md`: החומר שהשרת שולח ל־Gemini.
- `worker/worker.js`: שרת קטן ב־Cloudflare Workers שמחזיק את מפתח Gemini ובונה את הבקשה.
- `config.js`: הכתובת של השרת (`workerUrl`). כשהיא ריקה, האפליקציה מציגה את הפרקים המתאימים בלי AI.

## הקמת השרת (פעם אחת)
1. מפתח Gemini: https://aistudio.google.com/apikey ← Create API key.
2. Cloudflare: https://dash.cloudflare.com ← Workers & Pages ← Create ← Worker ← Deploy, ואז Edit code: מדביקים את `worker/worker.js` ← Deploy.
3. ב־Worker ← Settings ← Variables and Secrets:
   - `GEMINI_API_KEY` (Secret): המפתח מסעיף 1.
   - `SITE_URL` (Text): הכתובת של האתר ב־GitHub Pages.
4. מעתיקים את כתובת ה־Worker (`https://...workers.dev`) לתוך `config.js`.
