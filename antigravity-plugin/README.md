# Flowpilot Plugin for Antigravity

Integrates **Flowpilot v1.7.2** (Windows WebView2 multi-account studio and AI media pipeline) into Antigravity as a self-contained plugin with the interactive **Flowpilot Studio** MCP App (`ui://flowpilot/studio.html`).

## Included Components

- **MCP Server (`mcp_config.json`)**: Connects directly to `http://127.0.0.1:48190/mcp` (localhost no-auth, 600s timeout for long ChatGPT/Claude streaming turns).
- **MCP App (`Flowpilot Studio`)**: Accessible from the Side Pane (`+` menu), Left Sidebar (`Flowpilot Studio`), and inline on `service_list_profiles`, `job_status`, `flow_estimate_cost`, `flow_run_bulk`, and `flow_run_motion`. Shows `Bulk Excluded` badges on Flow profiles, live `outputDir` while jobs run, and per-episode `Open Output` buttons for `outputPaths`.
- **Skill (`skills/flowpilot/SKILL.md`)**: Complete playbook for Single-Video and Multi-Episode Short Drama Bulk Video (`episodes[]`, surgical clip revision, profile exclusions, early episode stop), Motion Control, ChatGPT/Claude sessions, and interactive browser automation across all 10 services.
- **Rules (`rules/AGENTS.md`)**: Always-on guardrails for explicit service selection, Bulk Video templates and surgical revisions, profile lease cleanup, and sandboxed file paths.

## Prerequisite

Ensure **Flowpilot v1.7.2+** is running (or minimized to the Windows System Tray with **MCP Gateway** enabled on port `48190`).
