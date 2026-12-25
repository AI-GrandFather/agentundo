import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { CLI, sandbox } from "./sandbox.mjs";

test("parallel hooks all succeed and lose nothing", async () => {
  const p = sandbox(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`f${i}.txt`, String(i)])));
  const codes = await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((done) => {
    p.write(`f${i}.txt`, `new ${i}`);
    const child = spawn(process.execPath, [CLI, "hook"], { cwd: p.dir, env: p.env, stdio: ["pipe", "ignore", "pipe"] });
    let err = ""; child.stderr.on("data", (d) => (err += d)); child.on("close", (code) => done(code + err));
    child.stdin.end(JSON.stringify({ cwd: p.dir, tool_name: "Bash", tool_input: { command: `c${i}` } }));
  })));
  assert.deepEqual(codes, Array(8).fill("0"));
  assert.ok(p.json().length >= 1);
});

test("a broken hook call never blocks the agent", () => {
  const p = sandbox();
  const r = spawnSync(process.execPath, [CLI, "hook"], { cwd: p.dir, env: p.env, input: "not json", encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /could not take a snapshot/);
});

test("on and off keep other settings, and the installed hook works", () => {
  const p = sandbox({ "a.txt": "1" });
  const file = ".claude/settings.local.json", mine = { model: "x", hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }], Stop: [] } };
  p.write(file, JSON.stringify(mine));
  p.ok("on"); p.ok("on");
  const groups = JSON.parse(p.read(file)).hooks.PreToolUse;
  assert.equal(groups.length, 2);
  const r = spawnSync("bash", ["-c", groups[1].hooks[0].command], { cwd: p.dir, env: p.env, encoding: "utf8", input: JSON.stringify({ cwd: p.dir, tool_name: "Write", tool_input: { file_path: path.join(p.dir, "a.txt") } }) });
  assert.equal(r.status + r.stderr, "0");
  assert.equal(p.json()[0].label, "Write a.txt");
  p.ok("off");
  assert.deepEqual(JSON.parse(p.read(file)), mine);
  p.write(file, "{ broken");
  assert.equal(p.run("on").status, 1);
  assert.equal(p.read(file), "{ broken");
});

test("a lock left by a killed process does not block later snapshots", () => {
  const p = sandbox({ "a.txt": "1" });
  p.ok("save");
  const store = path.join(p.env.AGENTUNDO_HOME, "projects", fs.readdirSync(path.join(p.env.AGENTUNDO_HOME, "projects"))[0]);
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  fs.writeFileSync(path.join(store, "agentundo.lock"), String(dead));
  fs.writeFileSync(path.join(store, "index.lock"), "");
  p.agent("rm a.txt");
  p.ok("undo");
  assert.equal(p.read("a.txt"), "1");
});

test("the list blames the command that made the change, not a harmless one before it", () => {
  const p = sandbox({ "src/a.js": "1", "b.txt": "1" });
  p.ok("save", "my label");
  for (const c of ["ls", "cat b.txt", "rm -r src", "pwd", "rm b.txt"]) p.agent(c);
  assert.deepEqual(p.json().map((s) => [s.label, s.after.map((x) => x.file).join()]), [["$ rm b.txt", "b.txt"], ["$ rm -r src", "src/a.js"], ["my label", ""]]);
});
