export async function onRequestGet(context) {
  const env = context.env || {};

  const hasFirebase = Boolean(
    env.FIREBASE_API_KEY &&
    env.FIREBASE_AUTH_DOMAIN &&
    env.FIREBASE_PROJECT_ID &&
    env.FIREBASE_APP_ID
  );

  const firebase = hasFirebase
    ? {
        apiKey: env.FIREBASE_API_KEY,
        authDomain: env.FIREBASE_AUTH_DOMAIN,
        projectId: env.FIREBASE_PROJECT_ID,
        appId: env.FIREBASE_APP_ID,
        ...(env.FIREBASE_STORAGE_BUCKET ? { storageBucket: env.FIREBASE_STORAGE_BUCKET } : {}),
        ...(env.FIREBASE_MESSAGING_SENDER_ID ? { messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID } : {})
      }
    : null;

  const providers = [];
  if (env.GEMINI_API_KEY) providers.push('gemini');
  if (env.GROQ_API_KEY) providers.push('groq');
  if (env.OPENROUTER_API_KEY) providers.push('openrouter');
  if (env.OPENAI_API_KEY) providers.push('openai');

  const defaultModels = {
    gemini: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    groq: env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    openrouter: env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free',
    openai: env.OPENAI_MODEL || 'gpt-4o-mini'
  };

  const primary = providers[0] || 'none';
  const serverAI = {
    available: providers.length > 0,
    provider: primary,
    model: primary !== 'none' ? defaultModels[primary] : '',
    providers
  };

  return new Response(JSON.stringify({ firebase, serverAI }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    }
  });
}
