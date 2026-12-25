import { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const CLI = fileURLToPath(new URL("../bin/agentundo.mjs", import.meta.url));
const temps = [];
afterEach(() => { for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** A throwaway project with its own home folder, so nothing real is ever touched. */
export function sandbox(files = {}, { git = true } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentundo-test-"))), dir = path.join(base, "app"), home = path.join(base, "home");
  temps.push(base);
  fs.mkdirSync(dir); fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENTUNDO_HOME: path.join(home, ".agentundo"), NO_COLOR: "1" };
  delete env.CLAUDE_PROJECT_DIR;
  const p = {
    dir, home, env,
    write: (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); },
    read: (f) => fs.readFileSync(path.join(dir, f), "utf8"),
    has: (f) => fs.existsSync(path.join(dir, f)),
    sh: (cmd) => execFileSync("bash", ["-c", cmd], { cwd: dir, env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }),
    run: (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8" }),
    ok: (...args) => { const r = p.run(...args); assert.equal(r.status, 0, r.stderr); return r.stdout; },
    hook: (tool_input, tool_name = "Bash", extra = {}) => spawnSync(process.execPath, [CLI, "hook"], { cwd: dir, env: { ...env, ...extra }, encoding: "utf8", input: JSON.stringify({ cwd: dir, tool_name, tool_input }) }),
    /** What an agent does: the hook runs first, then the command. */
    agent: (command) => { assert.equal(p.hook({ command }).status, 0); p.sh(command); },
    json: () => JSON.parse(p.ok("list", "--json")),
  };
  if (git) p.sh("git init -q");
  for (const [f, t] of Object.entries(files)) p.write(f, t);
  return p;
}
