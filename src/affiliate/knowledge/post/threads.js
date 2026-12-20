// Adopted from Affiauto v07.1 threads.js: the Threads text limit and how a caption is cut to it (the link line is kept).
// The API calls are Flowpilot's Rust commands (src-tauri/src/affiliate/threads.rs).
export const TEXT_MAX = 500; // Threads limit per post
export function threadsText(caption) {
  const t = String(caption || '').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length <= TEXT_MAX) return t;
  const lines = t.split('\n');
  const li = lines.map((l, i) => (/https?:\/\//.test(l) ? i : -1)).filter((i) => i >= 0).pop();
  const link = li != null ? lines[li] : '';
  const rest = lines.filter((_, i) => i !== li).join('\n').replace(/\n+#[^\n]*$/, '').trim();
  const room = TEXT_MAX - (link ? link.length + 2 : 0);
  let body = rest.length > room ? rest.slice(0, room).replace(/\s+\S*$/, '').trim() : rest;
  return (body + (link ? '\n\n' + link : '')).slice(0, TEXT_MAX);
}
