import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { CLI, sandbox } from "./sandbox.mjs";

test("new files are kept unless --exact is given, and --exact can be reversed", () => {
  const p = sandbox({ "a.txt": "1" });
  p.agent("printf 2 > a.txt; mkdir new; printf hi > new/b.txt");
  assert.match(p.ok("restore", "1"), /Kept 1 newer file: new\/b\.txt/);
  assert.ok(p.has("new/b.txt"));
  const out = p.ok("restore", "1", "--exact");
  assert.ok(!p.has("new"));
  p.ok("restore", out.match(/agentundo restore (\d+) --exact/)[1], "--exact");
  assert.equal(p.read("new/b.txt"), "hi");
});

test("restore can be limited to one file or folder, from any subfolder", () => {
  const p = sandbox({ "a/x.txt": "x", "b/y.txt": "y", "ab.txt": "z" });
  p.agent("rm -rf a b ab.txt");
  p.ok("restore", "1", "a");
  assert.ok(p.has("a/x.txt") && !p.has("b/y.txt") && !p.has("ab.txt"));
  const r = spawnSync(process.execPath, [CLI, "restore", "1", "../b/y.txt"], { cwd: path.join(p.dir, "a"), env: p.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(p.has("b/y.txt") && !p.has("ab.txt"));
});

test("a file replaced by a folder, and a folder replaced by a file, both come back", () => {
  const p = sandbox({ thing: "file", "dir/a.txt": "a" });
  p.agent("rm thing && mkdir thing && echo n > thing/n.txt && rm -r dir && echo f > dir");
  p.ok("undo");
  assert.equal(p.read("thing"), "file");
  assert.equal(p.read("dir/a.txt"), "a");
});

test("exact bytes, odd names, symlinks and the executable bit survive", () => {
  const p = sandbox({ ".gitattributes": "* text=auto eol=crlf\n*.bin filter=lfs\n", "crlf.txt": "a\r\nb\n", "-dash *.txt": "1", "ünï \"q\"\nline.txt": "2" });
  fs.writeFileSync(path.join(p.dir, "x.bin"), Buffer.from([0, 255, 13, 10, 0]));
  p.sh("ln -s crlf.txt link; printf '#!/bin/sh' > run.sh; chmod +x run.sh");
  p.agent("find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +");
  p.ok("undo");
  assert.equal(p.read("crlf.txt"), "a\r\nb\n");
  assert.deepEqual([...fs.readFileSync(path.join(p.dir, "x.bin"))], [0, 255, 13, 10, 0]);
  assert.equal(p.read("-dash *.txt") + p.read("ünï \"q\"\nline.txt"), "12");
  assert.equal(fs.readlinkSync(path.join(p.dir, "link")), "crlf.txt");
  assert.ok(fs.statSync(path.join(p.dir, "run.sh")).mode & 0o100);
});
