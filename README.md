# arnesa

The command line client for Arnesa, the independent benchmark for AI coding-agent harnesses. Point it at your Arnesa deployment with `--api <url>` or the `ARNESA_API_URL` environment variable.

```sh
npx arnesa detect      # print the profile of this project (nothing leaves your machine)
npx arnesa recommend   # ask Arnesa which verified harnesses fit this profile
npx arnesa install <slug> [--runtime <id>]
npx arnesa remove <slug>
npx arnesa migrate --from <runtime> --to <runtime>   # copy this project's configuration to another runtime
npx arnesa doctor      # scan your agent configuration files
npx arnesa login       # sign in with a device code
```

Requires Node.js 22 or newer.

## What leaves your machine

- `detect` sends nothing.
- `recommend` and `install` send a closed-vocabulary profile (languages, frameworks, runtimes), never file names or contents.
- `doctor` lists the agent configuration files it would upload, asks first, and uploads only those. It never uploads source code, `.env` files or credential files. Uploaded files are deleted after the scan, within one hour at most.
- Your token is kept in the operating system keychain, never in a file.

## Runtimes for `install`

`--runtime <id>` takes one of: `claude-code`, `codex`, `opencode`, `antigravity`, `copilot`, `cursor`, `gemini`, `hermes`, `pi`, `cline`, `dsh`, `devin`, `omp`, `qwen`, `kilo`, `zcode`, `amp`, `kiro`. When it is omitted the runtime comes from the project profile. Coverage differs per runtime and per component kind; `arnesa install` lists every component it cannot write and why.

## Safety of `install`

The server response is treated as untrusted. Files are written only inside the allowed agent directories, after a preview and a confirmation. Every write is backed up under `.arnesa/backups/`, and `arnesa remove` restores the project. `remove` only acts on entries this machine wrote; for an install made on another computer, by CLI 0.4.0 or older, or after the state folder was cleaned, use `arnesa remove <slug> --trust-lock` (the preview and the question stay). Use `--yes` to confirm files and `--allow <gate-id>` for a command that runs on its own.

## `migrate`: move a project between runtimes

`arnesa migrate --from claude-code --to codex` reads the project files of one runtime (never your user-level configuration) and writes the layout of another, on this machine only: no request, no process, no account. It prints what moves and what does not, with a reason for each, then asks before writing; the writes are backed up, `arnesa remove migrated-claude-code-to-codex` undoes them, and your source files are never changed. Existing files and servers are never overwritten, secrets are never copied (the report names the key), and permissions, sandbox settings and deny rules are not migrated. What it writes comes from your own files and is not scanned by Arnesa. `--from` may be left out when only one runtime has configuration in the project.

## Exit codes

| Code | Meaning               |
| ---- | --------------------- |
| 0    | Success               |
| 1    | Failure               |
| 2    | Usage error           |
| 3    | Confirmation required |
| 4    | Refused by policy     |
| 5    | Rate limited          |

Add `--json` for one JSON document on stdout.

## Limits

Working defaults, effective 2026-11-06, confirmed by the founder on 2026-11-07 (Open Question 1, design decision 6 of `add-arnesa-local-cli`). They can change, and the server answers with exit code 5 when one is reached.

| Caller                            | `recommend`       | `compile` (install) |
| --------------------------------- | ----------------- | ------------------- |
| Anonymous                         | 10 per 10 minutes | 5 per 10 minutes    |
| API key (`ak_`) or device (`ad_`) | 200 per day       | 50 per day          |

Upload caps for `doctor`: 200 files, 256 KiB per file, 1 MiB in all.

## Licence and trademark

The code is released under the MIT licence (see `LICENSE`). The Arnesa name and logo are not part of that licence: you may not use them to suggest that a fork or a derived product is Arnesa or is endorsed by Arnesa.
