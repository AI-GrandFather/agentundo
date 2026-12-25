import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { CLI, sandbox } from "./sandbox.mjs";

for (const [name, command] of [
  ["rm -rf", "rm -rf src notes.txt"], ["mv", "mv src/a.js src/b.js"], ["sed -i", "sed -i.bak 's/one/two/' src/a.js && rm src/a.js.bak"],
  ["redirect", "echo gone > src/a.js"], ["a script no parser would understand", `node -e 'for (const f of ["src/a.js","notes.txt"]) require("fs").unlinkSync(f)'`],
  ["git clean and checkout", "git add src && git -c user.name=a -c user.email=a@a commit -qm a && echo more >> src/a.js && git checkout -q src && git clean -fdq"],
]) test(`undo brings files back after ${name}`, () => {
  const p = sandbox({ "src/a.js": "one\n", "notes.txt": "uncommitted\n" });
  p.agent(command);
  p.ok("undo");
  assert.equal(p.read("src/a.js"), "one\n");
  assert.equal(p.read("notes.txt"), "uncommitted\n");
});

test("undo twice is a redo", () => {
  const p = sandbox({ "a.txt": "1" });
  p.agent("printf 2 > a.txt");
  p.ok("undo"); assert.equal(p.read("a.txt"), "1");
  p.ok("undo"); assert.equal(p.read("a.txt"), "2");
});

test("watch saves changes made by any program, and they can be undone", async () => {
  const p = sandbox({ "a.txt": "1" });
  const child = spawn(process.execPath, [CLI, "watch"], { cwd: p.dir, env: p.env });
  let out = "";
  const said = (text) => new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`no "${text}" in: ${out}`)), 20_000);
    const look = () => { if (out.includes(text)) { clearTimeout(timer); child.stdout.off("data", look); done(); } };
    child.stdout.on("data", look); look();
  });
  child.stdout.on("data", (d) => (out += d));
  try {
    await said("Watching");
    p.write("a.txt", "2");
    await said("Saved snapshot 2");
  } finally { child.kill(); }
  p.ok("undo");
  assert.equal(p.read("a.txt"), "1");
});
