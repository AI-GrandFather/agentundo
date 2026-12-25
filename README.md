# agentundo

Undo what an AI coding agent did to your files, including shell commands like `rm`, `mv` and `sed`.

[![CI](https://github.com/AI-GrandFather/agentundo/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-GrandFather/agentundo/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![agentundo lists what each command changed, then restores the deleted files](docs/demo.svg)

## Start

You need Git and Node.js 20 or newer. In your project folder:

```bash
npx github:AI-GrandFather/agentundo on
```

Claude Code now saves a snapshot before each action that can change files. When something goes wrong:

```bash
npx github:AI-GrandFather/agentundo        # see what each action changed
npx github:AI-GrandFather/agentundo undo   # go back to before the last change
```

Run `undo` again to redo.

Using Codex, Cursor or another agent? Leave `agentundo watch` running in a second terminal. It saves a snapshot within about two seconds of a change.

## Why

Claude Code has `/rewind`, but its [documentation](https://code.claude.com/docs/en/checkpointing) says it does not track files changed by shell commands. Git only helps with work you have committed, and never with ignored files such as `.env`.

agentundo does not try to guess which commands are dangerous. It saves the project's files before every action, so a script that deletes files is covered as well as a plain `rm`.

## Commands

| Command | What it does |
|---|---|
| `agentundo on` | Turn on snapshots for this project. Add `--global` for all projects |
| `agentundo off` | Turn them off. Your snapshots stay |
| `agentundo` | List snapshots and what changed after each one |
| `agentundo undo` | Go back to before the last change |
| `agentundo diff 12` | Compare snapshot 12 with your files now |
| `agentundo restore 12 src/api` | Put one file or folder back |
| `agentundo save "before refactor"` | Save a snapshot yourself |

Undo keeps files that were created later. Add `--exact` to delete them too. Every restore saves the current state first, so you can always reverse it.

## What is saved, and where

- Snapshots go to `~/.agentundo`, readable only by you. Nothing is uploaded. They can contain secrets, because `.env` files are saved too.
- Your project's own Git repository is never touched. There are no extra commits, stashes or branches.
- Snapshots older than 14 days are removed. To delete everything, delete `~/.agentundo`.
- A check takes about 0.3 seconds on a project with 1,600 tracked files. The first snapshot copies the project, so it is slower: 20 seconds for one that takes 350 MB.

## What it cannot undo

- Changes outside the project folder, databases, or anything already sent over the network.
- Damage to the `.git` folder itself.
- Files over 20 MB, separate Git repositories inside the project, folders ignored as a whole, and folders like `node_modules` that you can rebuild. The list shows the large files and repositories it skipped.

Tested on macOS and Linux. Windows is not tested yet.

## Contributing

If an agent destroyed something and agentundo did not bring it back, please open an issue with the command it ran. Run `npm test` before a pull request. The tests use throwaway folders and never touch your real files.

## License

MIT
