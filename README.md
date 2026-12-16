<div align="center">

<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />

  <h1>Built with AI Studio</h2>

  <p>The fastest path from prompt to production with Gemini.</p>

  <a href="https://aistudio.google.com/apps">Start building</a>

</div>

## Gemini question generation

Server-side AI question generation is disabled by default. It returns a bilingual 503 response until GEMINI_QUESTION_GENERATION_ENABLED=true is explicitly configured in the server environment. Keep it disabled until the project owner confirms that the intended audience is eligible under the current provider terms. Manual question entry and file import remain available.

## Authentication providers

Google Sign-In is the default and only enabled authentication provider (`VITE_ENABLE_EMAIL_PASSWORD_AUTH=false`). Email/Password sign-in, registration, and password reset remain hidden and disabled unless `VITE_ENABLE_EMAIL_PASSWORD_AUTH=true` is explicitly configured after enabling the Email/Password provider in Firebase Authentication.
