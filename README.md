# Doc2Form — Teacher Assessment & Google Forms Studio (Cloudflare Pages + Firebase)

A standalone web application for teachers to convert **existing quizzes/worksheets** or **generate brand-new assessments from study guides, readings, and academic papers** into **Google Forms** — with an optional **separate Teacher Answer Sheet** (Google Doc, Printable/PDF, Word `.doc`, or Apps Script) and **Firebase Google Sign-In**.

---

## Key Features

- **Firebase Google Sign-In** (preconfigured for project `orgapp-7cf21` in `config.js`): Teachers click **Sign in with Google** to browse Drive and save Google Forms + Teacher Answer Sheet Docs directly into their Google Drive.
- **Two Teacher Workflows**:
  - **Convert Existing Quiz**: Upload `.pdf`, `.docx`, `.doc`, `.txt`, `.md`, `.rtf`, `.html`, worksheet photos (`.png`/`.jpg`), or pick directly from Google Drive.
  - **Generate from Study Guide / Paper**: Choose exact counts for **Multiple Choice**, **Short Answer**, **Long Answer**, **Checkboxes**, and **True / False**, plus **Grade Level**, **Difficulty**, and **Teacher Instructions**.
- **Style & Format Reference Matching**: Attach an existing teacher quiz/worksheet so generated or converted questions match your format and phrasing.
- **Separate Teacher Answer Sheet**: Toggle **Create separate Teacher Answer Sheet** (and optionally keep the student Google Form answer-free) to export a formatted Answer Sheet with quick-scan key, explanations, and grading rubrics to Google Docs, Print/PDF, Word `.doc`, or Apps Script.
- **High-Demand Protection (Automatic Retry + Multi-Model Fallback)**:
  - Retries automatically on `429` / `503` high-demand responses and falls back across `gemini-3.5-flash-lite` → `gemini-3.5-flash` → `gemini-3.5-pro` → `gemini-2.5-flash-lite` → `gemini-2.0-flash`.
  - Also supports **Groq**, **OpenRouter**, **OpenAI**, and **Offline Mode** fallback.

---

## Deploy to Cloudflare Pages via GitHub (Recommended for Zero-Setup Teacher AI)

Connecting via **GitHub → Cloudflare Pages** activates `/api/config` and `/api/ai` Cloudflare Functions so teachers get shared AI automatically with no API keys required:

1. Create a new repository on GitHub (e.g., `doc2form-web`), then push this folder:
   ```bash
   cd doc2form-web
   git remote add origin https://github.com/<your-username>/doc2form-web.git
   git push -u origin main
   ```
2. Open **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git** and select your repo.
3. Build settings:
   - **Framework preset**: `None`
   - **Build command**: *(leave empty)*
   - **Build output directory**: `.`
4. Under **Settings → Environment variables** (Production & Preview), add:

| Variable | Required | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | Recommended | Shared Gemini API key for all teachers (from Google AI Studio) |
| `GROQ_API_KEY` | Optional | Automatic backup AI provider if Gemini is in high demand |
| `OPENROUTER_API_KEY` | Optional | Secondary backup AI provider |
| `OPENAI_API_KEY` | Optional | OpenAI backup provider |
| `GEMINI_MODEL` | Optional | Override default (`gemini-3.5-flash-lite`) |
| `FIREBASE_API_KEY` / `FIREBASE_AUTH_DOMAIN` / `FIREBASE_PROJECT_ID` / `FIREBASE_APP_ID` | Optional | Already baked into `config.js` for `orgapp-7cf21`; set here to override |

5. Click **Save and Deploy** (or **Retry deployment** after adding environment variables).

### Static Direct Upload Alternative
- If you prefer **Upload assets** without GitHub, upload `doc2form-web-cf-deploy.zip` (`wrangler.toml`, `_routes.json`, and `functions/` are excluded). Firebase Sign-In works immediately via `config.js`, and teachers can use **Offline Mode** or enter a Gemini / Groq / OpenRouter / OpenAI key in **Settings**.

---

## Firebase & Google Cloud Setup Checklist (`orgapp-7cf21`)

1. **Authorized Domains**: In [Firebase Console](https://console.firebase.google.com/) → `orgapp-7cf21` → **Authentication → Settings → Authorized domains**, add your live `*.pages.dev` (or custom) domain.
2. **Enable APIs**: In Google Cloud Console for project `423666431473`, ensure **Google Forms API** and **Google Drive API** are enabled.
3. **Teacher Access**: Under **Google Auth Platform → Audience**, choose **Internal** (for a school Workspace domain) or add teachers under **Test users** / **Publish app**.
