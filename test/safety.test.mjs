import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { CLI, sandbox } from "./sandbox.mjs";

test("ignored files such as .env are saved, rebuildable folders are not", () => {
  const p = sandbox({ ".gitignore": ".env\nnode_modules/\n", ".env": "KEY=1", "node_modules/x/i.js": "x" });
  p.agent("rm .env");
  assert.deepEqual(p.json()[0].after, [{ change: "deleted", file: ".env" }]);
  p.ok("undo");
  assert.equal(p.read(".env"), "KEY=1");
  assert.ok(!JSON.stringify(p.json()).includes("node_modules"));
});

test("the project's own Git repository is untouched", () => {
  const p = sandbox({ "a.txt": "1" });
  p.sh("git add a.txt && git -c user.name=a -c user.email=a@a commit -qm one && echo staged > s.txt && git add s.txt");
  const state = () => p.sh("git status --porcelain; git rev-parse HEAD; git for-each-ref; git stash list; git count-objects; git config --local -l");
  const before = state();
  const r = p.hook({ command: "true" }, "Bash", { GIT_INDEX_FILE: path.join(p.dir, ".git/index"), GIT_DIR: path.join(p.dir, ".git") });
  assert.equal(r.status, 0);
  p.write("a.txt", "2"); p.ok("undo");
  assert.equal(state(), before);
});

test("works in a folder that is not a Git project", () => {
  const p = sandbox({ "a.txt": "1", "node_modules/x.js": "x" }, { git: false });
  p.agent("rm a.txt");
  p.ok("undo");
  assert.equal(p.read("a.txt"), "1");
});

test("files over 20 MB and nested repositories are reported, not saved, and never deleted", () => {
  const p = sandbox({ "a.txt": "1", "sub/b.txt": "b" });
  p.sh("git init -q sub");
  fs.writeFileSync(path.join(p.dir, "big.dat"), Buffer.alloc(20 * 1024 * 1024 + 1));
  p.agent("printf 2 > a.txt");
  assert.match(p.ok("list"), /Not saved .*big\.dat.*sub\/|Not saved .*sub\/.*big\.dat/);
  p.ok("restore", "1", "--exact");
  assert.ok(p.has("big.dat") && p.has("sub/b.txt"));
});

test("snapshots are private, and the home folder is refused", () => {
  const p = sandbox({ "a.txt": "1" });
  p.ok("save", "first try");
  assert.equal(p.json()[0].label, "first try");
  assert.match(p.ok("save"), /Nothing changed/);
  if (process.platform !== "win32") assert.equal(fs.statSync(p.env.AGENTUNDO_HOME).mode & 0o077, 0);
  assert.equal(spawnSync(process.execPath, [CLI, "save"], { cwd: p.home, env: p.env }).status, 1);
  assert.match(p.run("restore", "99").stderr, /There is no snapshot 99/);
});
