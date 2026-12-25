import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { home, projectRoot, Store } from "./store.mjs";

const TOOLS = "Bash|PowerShell|Edit|MultiEdit|Write|NotebookEdit";
const isOurs = (h) => /agentundo\.mjs"? hook$/.test(h.command ?? "");

export const settingsFile = (cwd, global) => (global ? path.join(os.homedir(), ".claude", "settings.json") : path.join(projectRoot(cwd), ".claude", "settings.local.json"));

function edit(file, change) {
  let settings = {};
  if (fs.existsSync(file)) {
    try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new Error(`${file} is not valid JSON, so I left it alone. Fix it and try again.`); }
  }
  const others = (settings.hooks?.PreToolUse ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
  const groups = change(others);
  const { PreToolUse, ...rest } = settings.hooks ?? {};
  const hooks = groups.length ? { ...rest, PreToolUse: groups } : rest;
  const { hooks: _, ...top } = settings;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(Object.keys(hooks).length ? { ...top, hooks } : top, null, 2)}\n`);
}

/** Take a snapshot before every Claude Code tool call that can change files. */
export function turnOn(cwd, global) {
  // npx keeps packages in a cache that can vanish, so the hook runs from its own copy.
  const app = path.join(home(), "app"), here = fileURLToPath(new URL("..", import.meta.url));
  if (path.resolve(here) !== path.resolve(app)) for (const part of ["bin", "src", "package.json"]) fs.cpSync(path.join(here, part), path.join(app, part), { recursive: true });
  const file = settingsFile(cwd, global);
  edit(file, (groups) => [...groups, { matcher: TOOLS, hooks: [{ type: "command", command: `node "${path.join(app, "bin", "agentundo.mjs")}" hook`, timeout: 120 }] }]);
  return file;
}

export function turnOff(cwd, global) {
  const file = settingsFile(cwd, global);
  if (fs.existsSync(file)) edit(file, (groups) => groups);
  return file;
}

/** Called by Claude Code before a tool runs. It must never stop the agent, so problems are only noted. */
export function runHook(input) {
  let store;
  try {
    const { cwd = process.cwd(), tool_name = "tool", tool_input = {} } = JSON.parse(input);
    store = new Store(process.env.CLAUDE_PROJECT_DIR || cwd);
    const file = tool_input.file_path ?? tool_input.notebook_path;
    store.snapshot(tool_input.command ? `$ ${tool_input.command}` : `${tool_name} ${file ? path.relative(store.root, file) : ""}`, { action: true });
    fs.rmSync(path.join(store.dir, "last-error.txt"), { force: true });
  } catch (err) {
    const text = String(err.stderr || err.message).trim();
    if (store?.exists) fs.writeFileSync(path.join(store.dir, "last-error.txt"), `${new Date().toISOString()} ${text}\n`);
    console.error(`agentundo could not take a snapshot: ${text}`);
  }
}
