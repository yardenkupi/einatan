# עינתן

יועץ להורים ברוח הגישה של עינת נתן, מתוך 152 פרקים של הפודקאסט "אמא אבא" / "אמא אמא".
כלי אישי ולא רשמי, שאינו קשור לעינת נתן או לפודקאסט. הסיכומים נכתבו מתוך התמלילים האוטומטיים של ספוטיפיי.

## איך זה בנוי
- `index.html`: האפליקציה (אפשר להתקין אותה למסך הבית, ועובדת גם בלי אינטרנט במצב חיפוש פרקים).
- `kb.json`: סיכומי הפרקים. `ep/NNN.txt`, `principles.brief.he.md`: החומר הקצר שהשרת שולח ל־Gemini. `principles.he.md`: העקרונות המלאים.
- `emb.bin`: וקטורי משמעות (embeddings) של כל סעיף ונקודת מפתח בכל פרק, שבעזרתם השרת מוצא את הפרקים המתאימים לשאלה. נבנה מ־`embed.txt` עם `tools/make_embeddings.py`, במודל bge-m3 של Cloudflare Workers AI. השרת משלב אותו עם חיפוש המילים של האפליקציה.

## יומן שאלות
כל שאלה נרשמת ב־Cloudflare: Workers & Pages ← einatan ← Logs (מחפשים `question`), עם השעה, המקום, המכשיר, גיל הילד, הפרקים והמודל. Cloudflare שומר את היומן 3 ימים.

## מכסה חינמית
כל שאלה היא חיפוש פרקים אחד ב־Workers AI של Cloudflare (מכסה יומית חינמית נפרדת, בלי Gemini) ובקשת תשובה אחת ל־Gemini עם פרומפט קצר.
ל־Worker צריך binding של Workers AI בשם `AI` (בלעדיו האפליקציה בוחרת פרקים בחיפוש מילים).
המכסה החינמית של Gemini נספרת לכל מודל בנפרד (Flash: 20 בקשות ביום, Flash-Lite: 500, Gemma: 14,400),
אז כשמודל אחד מגיע למכסה, הבא ברשימה (`models()` ב־`worker/worker.js`) עונה. אם כולם נגמרו, האפליקציה מציגה את הפרקים הרלוונטיים בלי AI.
- `worker/worker.js`: שרת קטן ב־Cloudflare Workers שמחזיק את מפתח Gemini ובונה את הבקשה.
- `config.js`: הכתובת של השרת (`workerUrl`). כשהיא ריקה, האפליקציה מציגה את הפרקים המתאימים בלי AI.

## הקמת השרת (פעם אחת)
1. מפתח Gemini: https://aistudio.google.com/apikey ← Create API key.
2. Cloudflare: https://dash.cloudflare.com ← Workers & Pages ← Create ← Worker ← Deploy, ואז Edit code: מדביקים את `worker/worker.js` ← Deploy.
3. ב־Worker ← Settings ← Variables and Secrets:
   - `GEMINI_API_KEY` (Secret): המפתח מסעיף 1.
   - `SITE_URL` (Text): הכתובת של האתר ב־GitHub Pages.
4. מעתיקים את כתובת ה־Worker (`https://...workers.dev`) לתוך `config.js`.
