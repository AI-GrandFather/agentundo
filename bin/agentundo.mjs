#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { runHook, turnOff, turnOn } from "../src/hook.mjs";
import { Store } from "../src/store.mjs";

const HELP = `agentundo: undo what an AI coding agent did to your files, shell commands included

  agentundo on [--global]           Save a snapshot before every Claude Code action
  agentundo off [--global]          Stop
  agentundo watch                   Save snapshots while any other agent works

  agentundo                         List snapshots and what changed after each one
  agentundo undo                    Go back to before the last change. Run it again to redo
  agentundo diff <id> [files]       Show what is different now
  agentundo restore <id> [files]    Put files back as they were
  agentundo save [label]            Save a snapshot now

  --exact     With undo or restore: also delete files created since then
  --json      With list: print JSON
  --all       With list: show every snapshot, not only the last 15`;

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
const names = (files) => files.slice(0, 3).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");

function describe(changes) {
  const part = (kind, code) => { const f = changes.filter((x) => x.change === kind).map((x) => x.file); return f.length ? c(code, `${kind} ${names(f)}`) : ""; };
  return [part("deleted", 31), part("changed", 33), part("added", 32)].filter(Boolean).join("; ") || c(2, "no changes");
}

function list(store, { json, all }) {
  const snaps = store.list();
  if (!snaps.length) return console.log(json ? "[]" : `No snapshots yet. Start with "agentundo on" (Claude Code) or "agentundo watch" (any agent).`);
  const { tree, skipped } = store.current();
  const rows = (all || json ? snaps : snaps.slice(0, 15)).map((s, i) => ({ id: s.id, time: new Date(s.time).toISOString(), label: s.label, after: store.changes(s.tree, i ? snaps[i - 1].tree : tree) }));
  if (json) return console.log(JSON.stringify(rows, null, 2));
  for (const [i, r] of rows.entries()) {
    console.log(`${c(1, String(r.id).padStart(4))}  ${ago(snaps[i].time).padEnd(8)}  ${r.label.length > 80 ? `${r.label.slice(0, 79)}…` : r.label}`);
    console.log(`                ${describe(r.after)}`);
  }
  if (rows.length < snaps.length) console.log(c(2, `\n${plural(snaps.length - rows.length, "older snapshot")}. Use --all to see them.`));
  if (skipped.length) console.log(c(33, `\nNot saved (over 20 MB, or a separate Git repository): ${names(skipped)}`));
  const failed = path.join(store.dir, "last-error.txt");
  if (fs.existsSync(failed)) console.log(c(31, `\nThe last snapshot failed: ${fs.readFileSync(failed, "utf8").trim()}`));
}

function restore(store, id, files, exact) {
  const scope = files.map((f) => path.relative(store.root, path.resolve(f)).split(path.sep).join("/") || ".");
  const r = store.restore(id, { files: scope, exact });
  if (r.restored.length) console.log(`Restored ${plural(r.restored.length, "file")}: ${names(r.restored)}`);
  if (r.removed.length) console.log(`Removed ${plural(r.removed.length, "newer file")}: ${names(r.removed)}`);
  if (r.kept.length) console.log(`Kept ${plural(r.kept.length, "newer file")}: ${names(r.kept)}. Add --exact to remove.`);
  if (!r.restored.length && !r.removed.length) console.log("Nothing needed restoring.");
  else console.log(c(2, `To reverse this: agentundo restore ${r.undoId} --exact`));
}

try {
  const { values: o, positionals: [command = "list", ...rest] } = parseArgs({
    allowPositionals: true,
    options: { global: { type: "boolean" }, exact: { type: "boolean" }, json: { type: "boolean" }, all: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" } },
  });
  if (o.version) console.log(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  else if (o.help) console.log(HELP);
  else if (command === "hook") runHook(fs.readFileSync(0, "utf8"));
  else if (command === "on") {
    const file = turnOn(process.cwd(), o.global);
    // The first snapshot of a project is the slow one, so take it now and not in the middle of the agent's work.
    if (!o.global) { console.log("Saving the first snapshot..."); new Store(process.cwd()).snapshot("turned on"); }
    console.log(`On. Claude Code will save a snapshot before each action.\nHook added to ${file}\nRestart Claude Code if it is already open.`);
  } else if (command === "off") console.log(`Off. Hook removed from ${turnOff(process.cwd(), o.global)}. Your snapshots are still there.`);
  else {
    const store = new Store(process.cwd());
    if (command === "list") list(store, o);
    else if (command === "save") {
      const r = store.snapshot(rest.join(" ") || "saved by hand");
      console.log(r.saved ? `Saved snapshot ${r.id}.` : `Nothing changed since snapshot ${r.id}.`);
    } else if (command === "undo") {
      const { tree } = store.exists ? store.current() : {};
      const last = store.list().find((s) => s.tree !== tree);
      if (!last) throw new Error("There is nothing to undo.");
      console.log(`Going back to snapshot ${last.id}, taken ${ago(last.time)}, before: ${last.label}`);
      restore(store, last.id, rest, o.exact);
    } else if (command === "restore" || command === "diff") {
      if (!/^\d+$/.test(rest[0] ?? "")) throw new Error(`Which snapshot? Example: agentundo ${command} 12`);
      if (command === "restore") restore(store, rest[0], rest.slice(1), o.exact);
      else process.stdout.write(store.diff(store.get(rest[0]).tree, store.current().tree, rest.slice(1).map((f) => path.relative(store.root, path.resolve(f)))) || "No differences.\n");
    } else if (command === "watch") {
      store.snapshot("started watching");
      console.log(`Watching ${store.root}. Press Ctrl+C to stop.`);
      setInterval(() => {
        try { const r = store.snapshot("files changed"); if (r.saved) console.log(`Saved snapshot ${r.id}`); } catch (err) { console.error(`Snapshot failed: ${String(err.stderr || err.message).trim()}`); }
      }, 2000);
    } else throw new Error(`Unknown command "${command}". Try agentundo --help.`);
  }
} catch (err) {
  console.error(`agentundo: ${String(err.stderr || err.message).trim()}`);
  process.exitCode = 1;
}
