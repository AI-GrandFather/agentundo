import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_FILE = 20 * 1024 * 1024;
const KEEP_DAYS = 14;
/** Folders that tools can rebuild. Never saved, even when the project has no .gitignore. */
const REBUILDABLE = ["node_modules", ".venv", "venv", "__pycache__", ".next", ".nuxt", ".turbo", ".gradle", ".dart_tool", "Pods", "DerivedData", "target/debug", "target/release", ".cache", ".pytest_cache", ".mypy_cache"];

export const home = () => process.env.AGENTUNDO_HOME || path.join(os.homedir(), ".agentundo");

/** The folder to protect: the Git project around `cwd`, or `cwd` itself. */
export function projectRoot(cwd) {
  const real = fs.realpathSync(cwd);
  for (let dir = real; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (path.dirname(dir) === dir) return real;
  }
}

/**
 * Snapshots of one project, kept in a private Git repository outside it.
 * The project's own .git folder is never read or written.
 */
export class Store {
  constructor(cwd) {
    this.root = projectRoot(cwd);
    if (this.root === path.parse(this.root).root || this.root === fs.realpathSync(os.homedir())) throw new Error("Refusing to snapshot your whole home folder or disk. Run this inside a project.");
    this.dir = path.join(home(), "projects", `${path.basename(this.root)}-${createHash("sha256").update(this.root).digest("hex").slice(0, 10)}`);
  }

  /** path.txt is written last during setup, so it marks a store that is ready to use. */
  get exists() { return fs.existsSync(path.join(this.dir, "path.txt")); }

  git(args, { input, encoding = "utf8" } = {}) {
    // Drop every GIT_* variable, or a caller's GIT_INDEX_FILE could point us at the project's own repository.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    Object.assign(env, { GIT_DIR: this.dir, GIT_WORK_TREE: this.root, GIT_LITERAL_PATHSPECS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" });
    return execFileSync("git", args, { cwd: this.root, env, input, encoding, maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "pipe"] });
  }

  #list(args) { return this.git(args).split("\0").filter(Boolean); }

  #init() {
    if (this.exists) return;
    this.git(["init", "-q"]);
    for (const [k, v] of Object.entries({ "user.name": "agentundo", "user.email": "agentundo@localhost", "commit.gpgsign": "false", "core.hooksPath": os.devNull, "core.autocrlf": "false", "core.quotePath": "false", "core.excludesFile": os.devNull, "gc.auto": "0", "core.compression": "1", "core.fsyncMethod": "batch", "advice.addEmbeddedRepo": "false" })) this.git(["config", k, v]);
    // Save exact bytes: no line-ending changes, no Git LFS or other filters.
    fs.writeFileSync(path.join(this.dir, "info", "attributes"), "* -text -filter -ident -working-tree-encoding\n");
    fs.writeFileSync(path.join(this.dir, "info", "exclude"), REBUILDABLE.map((d) => `${d}/`).join("\n") + "\n");
    fs.writeFileSync(path.join(this.dir, "path.txt"), this.root);
  }

  /** True if the process that made the lock is gone, for example because it was killed. */
  #abandoned(lock) {
    try {
      const pid = Number(fs.readFileSync(lock, "utf8"));
      if (!pid) return Date.now() - fs.statSync(lock).mtimeMs > 5000;
      process.kill(pid, 0);
      return false;
    } catch (err) { return err.code === "ESRCH"; }
  }

  /** One writer at a time. Agents run tools in parallel, and Git allows a single index writer. */
  #locked(work) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(home(), 0o700);
    const lock = path.join(this.dir, "agentundo.lock");
    const until = Date.now() + 90_000;
    for (;;) {
      try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); break; } catch (err) {
        if (err.code !== "EEXIST") throw err;
        if (this.#abandoned(lock)) { fs.rmSync(lock, { force: true }); fs.rmSync(path.join(this.dir, "index.lock"), { force: true }); continue; }
        if (Date.now() > until) throw new Error("another snapshot is still running");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
    try { this.#init(); return work(); } finally { fs.rmSync(lock, { force: true }); }
  }

  /** Files the project ignores but that nothing can rebuild, such as .env. Whole ignored folders are left out. */
  #ignoredFiles() {
    return this.#list(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]).filter((f) => !f.endsWith("/"));
  }

  /** `git add` that carries on past unreadable files. */
  #add(args, input) {
    try { this.git(["add", "--ignore-errors", ...args], { input }); } catch (err) { if (err.status !== 1) throw err; }
  }

  /** Record the working files in the private index. Returns { tree, skipped }. */
  #stage() {
    const tooBig = (f) => { const s = fs.lstatSync(path.join(this.root, f), { throwIfNoEntry: false }); return s?.isFile() && s.size > MAX_FILE; };
    for (let attempt = 1; ; attempt++) {
      try {
        this.#add(["--update"]);
        const fresh = [...this.#list(["ls-files", "-z", "--others", "--exclude-standard"]), ...this.#ignoredFiles()];
        // A trailing slash marks another Git repository inside this one.
        const skipped = fresh.filter((f) => f.endsWith("/") || tooBig(f));
        const add = fresh.filter((f) => !skipped.includes(f));
        if (add.length) this.#add(["--force", "--pathspec-from-file=-", "--pathspec-file-nul"], add.join("\0"));
        fs.writeFileSync(path.join(this.dir, "skipped.json"), JSON.stringify(skipped));
        return { tree: this.git(["write-tree"]).trim(), skipped };
      } catch (err) {
        // A file listed a moment ago can be gone by the time it is added.
        if (attempt === 3) throw err;
      }
    }
  }

  /**
   * Save the project as it is now. Returns { id, saved, skipped }; `saved` is false if nothing changed.
   * `action` means the label is what an agent is about to do. If the last action changed nothing, its snapshot
   * takes the new label, so the list always names the action that made the change.
   */
  snapshot(label, { action = false } = {}) {
    return this.#locked(() => {
      const { tree, skipped } = this.#stage(), last = this.list(1)[0];
      const same = last?.tree === tree;
      if (same && !action) return { id: last.id, saved: false, skipped };
      const id = same && last.action ? last.id : (last?.id ?? 0) + 1;
      const text = label.replace(/\s+/g, " ").trim().slice(0, 300) || "snapshot";
      const commit = this.git(["commit-tree", tree, "-F", "-"], { input: action ? `${text}\n\naction` : text }).trim();
      this.git(["update-ref", `refs/snapshots/${String(id).padStart(8, "0")}`, commit]);
      this.#prune();
      return { id, saved: !same, skipped };
    });
  }

  /** The working files as a tree, without adding a snapshot. */
  current() { return this.#locked(() => this.#stage()); }

  /** Newest first: [{ id, tree, commit, time, action, label }]. */
  list(limit) {
    if (!this.exists) return [];
    const args = ["for-each-ref", "--sort=-refname", "--format=%(refname:lstrip=2)%09%(tree)%09%(objectname)%09%(creatordate:unix)%09%(contents:body)%09%(contents:subject)%00", "refs/snapshots"];
    if (limit) args.splice(1, 0, `--count=${limit}`);
    return this.git(args).split("\0\n").filter(Boolean).map((l) => {
      const [id, tree, commit, time, body, ...label] = l.split("\t");
      return { id: Number(id), tree, commit, time: Number(time) * 1000, action: body.trim() === "action", label: label.join("\t") };
    });
  }

  get(id) {
    const snap = this.list().find((s) => s.id === Number(id));
    if (!snap) throw new Error(`There is no snapshot ${id}. Run "agentundo list".`);
    return snap;
  }

  /** What is different in tree `to` compared with tree `from`: [{ change: "added"|"changed"|"deleted", file }]. */
  changes(from, to) {
    const parts = this.#list(["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to]), out = [];
    for (let i = 0; i < parts.length; i += 2) out.push({ change: { A: "added", D: "deleted" }[parts[i]] ?? "changed", file: parts[i + 1] });
    return out;
  }

  diff(from, to, files = []) { return this.git(["diff-tree", "-r", "-p", "--no-renames", from, to, "--", ...files]); }

  /**
   * Put files back as they were in snapshot `id`. The current state is saved first, so this can be undone too.
   * Files created since then are kept, unless `exact` is set.
   */
  restore(id, { files = [], exact = false } = {}) {
    const target = this.get(id);
    const before = this.snapshot(`before restoring snapshot ${id}`);
    const now = this.get(before.id);
    const inScope = (f) => !files.length || files.some((p) => p === "." || f === p || f.startsWith(`${p.replace(/\/+$/, "")}/`));
    const diff = this.changes(target.tree, now.tree).filter((c) => inScope(c.file));
    const bring = diff.filter((c) => c.change !== "added").map((c) => c.file);
    const created = diff.filter((c) => c.change === "added").map((c) => c.file);
    return this.#locked(() => {
      // A new file can sit where a folder used to be, or the other way round. It has to move out of the way.
      const inTheWay = created.filter((f) => bring.some((b) => b.startsWith(`${f}/`) || f.startsWith(`${b}/`)));
      const remove = exact ? created : inTheWay;
      for (const f of remove) {
        fs.rmSync(path.join(this.root, f), { force: true });
        for (let d = path.dirname(f); d !== "."; d = path.dirname(d)) { try { fs.rmdirSync(path.join(this.root, d)); } catch { break; } }
      }
      if (bring.length) this.git(["restore", `--source=${target.commit}`, "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: bring.join("\0") });
      return { restored: bring, removed: remove, kept: created.filter((f) => !remove.includes(f)), undoId: before.id };
    });
  }

  #prune() {
    const old = this.list().slice(1).filter((s) => Date.now() - s.time > KEEP_DAYS * 86_400_000);
    if (!old.length) return;
    this.git(["update-ref", "--stdin"], { input: old.map((s) => `delete refs/snapshots/${String(s.id).padStart(8, "0")}\n`).join("") });
    this.git(["gc", "--quiet", "--prune=now"]);
  }
}
