// Flowpilot: the text brain the knowledge modules ask (context.js, script.js, visual.js call askJSON(settings, request)).
// The engine registers Flowpilot's brain (src/affiliate/brain.ts: Claude/ChatGPT/Gemini/AI Studio web, API keys,
// per-profile failover) with setBrain(); tests register a fake one.
let impl = null;

/** fn(settings, { system, user, images, maxTokens, signal, log }) → Promise<{ data, model, provider }> */
export function setBrain(fn) { impl = typeof fn === 'function' ? fn : null; }

export async function askJSON(settings, request) {
  if (!impl) throw new Error('Otak teks belum siap');
  return impl(settings, request);
}
