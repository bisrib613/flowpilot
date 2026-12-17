import { build } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(__dirname, "studio.ts");
const outHtml = path.resolve(__dirname, "../src-tauri/src/mcp/studio_app.html");

const bundle = await build({
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    minify: "esbuild",
    target: "es2022",
    lib: {
      entry,
      name: "FlowpilotStudioApp",
      formats: ["es"],
      fileName: () => "studio.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});

const outputs = Array.isArray(bundle) ? bundle : [bundle];
const chunk = outputs[0].output.find((item) => item.type === "chunk");
if (!chunk) {
  throw new Error("Failed to bundle Flowpilot Studio MCP App chunk.");
}
const jsCode = chunk.code.replace(/<\/script>/gi, "<\\/script>");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Flowpilot Studio</title>
<style>
  :root {
    --bg-primary: var(--color-background-primary, #f6f5f2);
    --bg-secondary: var(--color-background-secondary, #eceae4);
    --bg-tertiary: var(--color-background-tertiary, #e2dfd7);
    --fg-primary: var(--color-text-primary, #1b1f22);
    --fg-secondary: var(--color-text-secondary, #4e5960);
    --border-subtle: var(--color-border-primary, #cfc9be);
    --accent: #2c5478;
    --accent-fg: #ffffff;
    --ok-bg: var(--color-background-success, rgba(28, 124, 76, 0.14));
    --ok-fg: var(--color-text-success, #16633c);
    --err-bg: var(--color-background-danger, rgba(185, 44, 44, 0.14));
    --err-fg: var(--color-text-danger, #a12020);
    --warn-bg: var(--color-background-warning, rgba(180, 110, 18, 0.16));
    --warn-fg: var(--color-text-warning, #854d0a);
    --ring: var(--color-ring-primary, #2c5478);
    --font-ui: var(--font-sans, "Segoe UI", system-ui, -apple-system, sans-serif);
  }
  [data-theme="dark"], .dark {
    --bg-primary: var(--color-background-primary, #14171a);
    --bg-secondary: var(--color-background-secondary, #1d2227);
    --bg-tertiary: var(--color-background-tertiary, #262d34);
    --fg-primary: var(--color-text-primary, #eef1f4);
    --fg-secondary: var(--color-text-secondary, #a4b0ba);
    --border-subtle: var(--color-border-primary, #323b44);
    --accent: #4c82b0;
    --accent-fg: #ffffff;
    --ok-fg: var(--color-text-success, #5fd394);
    --err-fg: var(--color-text-danger, #ff8585);
    --warn-fg: var(--color-text-warning, #f4c16d);
    --ring: var(--color-ring-primary, #6ea3d0);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 14px;
    background: var(--bg-primary);
    color: var(--fg-primary);
    font-family: var(--font-ui);
    font-size: 13px;
    line-height: 1.45;
  }
  h1 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
  code {
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
    font-size: 11.5px;
    background: var(--bg-tertiary);
    padding: 2px 6px;
    border-radius: 4px;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .top-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .brand-mark {
    display: inline-grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: #111315;
    color: #ffffff;
    font-weight: 700;
    font-size: 16px;
    border: 1px solid var(--border-subtle);
  }
  .subtitle {
    margin: 1px 0 0;
    font-size: 11.5px;
    color: var(--fg-secondary);
  }
  .tab-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    border-bottom: 1px solid var(--border-subtle);
    padding-bottom: 8px;
    margin-bottom: 12px;
  }
  .tab-btn, .btn, .chip, .text-input, .select-input {
    min-height: 44px;
    font-family: inherit;
    font-size: 12.5px;
  }
  .tab-btn {
    padding: 0 14px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--fg-secondary);
    font-weight: 600;
    cursor: pointer;
  }
  .tab-btn:hover { background: var(--bg-secondary); color: var(--fg-primary); }
  .tab-btn.is-active {
    background: var(--bg-secondary);
    color: var(--fg-primary);
    border-color: var(--border-subtle);
  }
  .btn {
    padding: 0 12px;
    border-radius: 7px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-secondary);
    color: var(--fg-primary);
    font-weight: 600;
    cursor: pointer;
  }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .btn-primary {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: var(--accent);
  }
  .btn-danger {
    background: var(--err-bg);
    color: var(--err-fg);
    border-color: currentColor;
  }
  .btn-ghost:hover:not(:disabled) { background: var(--bg-tertiary); }
  button:focus-visible, input:focus-visible, select:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }
  .panel-stack { display: flex; flex-direction: column; gap: 10px; }
  .filter-bar { display: flex; gap: 8px; }
  .text-input, .select-input {
    width: 100%;
    padding: 0 11px;
    border-radius: 7px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-secondary);
    color: var(--fg-primary);
  }
  .chip-row { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip {
    min-height: 36px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-secondary);
    color: var(--fg-secondary);
    cursor: pointer;
    font-weight: 500;
  }
  .chip.is-active {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: var(--accent);
  }
  .selection-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px solid var(--border-subtle);
  }
  .profile-list { display: flex; flex-direction: column; gap: 8px; }
  .profile-row, .card {
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px solid var(--border-subtle);
  }
  .profile-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
  }
  .profile-row.is-selected { border-color: var(--accent); }
  .profile-check-label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    cursor: pointer;
    flex: 1 1 220px;
  }
  .profile-check-label input[type="checkbox"] {
    width: 18px;
    height: 18px;
    cursor: pointer;
  }
  .profile-meta { display: flex; flex-direction: column; gap: 3px; }
  .profile-title-line { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .profile-sub-line { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--fg-secondary); font-size: 12px; }
  .row-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .badge {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: var(--bg-tertiary);
    color: var(--fg-primary);
  }
  .badge-accent { background: var(--accent); color: var(--accent-fg); }
  .badge-ok { background: var(--ok-bg); color: var(--ok-fg); }
  .badge-err { background: var(--err-bg); color: var(--err-fg); }
  .badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 10px;
  }
  .card-title { font-weight: 600; margin-bottom: 6px; }
  .muted { color: var(--fg-secondary); font-size: 12px; }
  .progress-track {
    width: 100%;
    height: 8px;
    border-radius: 999px;
    background: var(--bg-tertiary);
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    background: var(--accent);
    transition: width 180ms ease;
  }
  .progress-caption {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 6px;
    font-size: 12px;
    color: var(--fg-secondary);
  }
  .log-box {
    margin: 10px 0 0;
    padding: 8px 10px;
    max-height: 150px;
    overflow: auto;
    border-radius: 6px;
    background: var(--bg-primary);
    border: 1px solid var(--border-subtle);
    font-size: 11px;
    line-height: 1.4;
    white-space: pre-wrap;
  }
  .alert {
    padding: 9px 12px;
    border-radius: 7px;
    margin-bottom: 10px;
    font-size: 12.5px;
    font-weight: 500;
  }
  .alert-ok { background: var(--ok-bg); color: var(--ok-fg); }
  .alert-err { background: var(--err-bg); color: var(--err-fg); }
  .empty-box {
    padding: 20px 14px;
    text-align: center;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px dashed var(--border-subtle);
    color: var(--fg-secondary);
  }
  .form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
  }
  .field { display: flex; flex-direction: column; gap: 5px; }
  .field label { font-size: 12px; font-weight: 600; color: var(--fg-secondary); }
  .metric-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 10px;
  }
  .metric-card {
    padding: 12px 14px;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .metric-label { font-size: 12px; color: var(--fg-secondary); }
  .metric-value { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
  .folder-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition: none !important; animation: none !important; }
  }
</style>
</head>
<body>
  <div id="app"></div>
  <script type="module">${jsCode}</script>
</body>
</html>
`;

fs.writeFileSync(outHtml, html, "utf8");
console.log(`Built ${outHtml} (${Buffer.byteLength(html, "utf8")} bytes)`);
