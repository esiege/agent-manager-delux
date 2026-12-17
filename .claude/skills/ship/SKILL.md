---
name: ship
description: Commit, push, deploy and announce a change to Agent Manager Delux. Use at the end of every request that changed files in this repo, or when asked to deploy or release.
---

# Ship a change

Every change goes out the same way, without asking: commit, push to main, deploy, announce.

## 1. Check it

- `npm run typecheck` and `npx vitest run`: both clean.
- Format new or heavily edited web files with this repo's flags:
  `npx prettier --single-quote --print-width 160 --write <files>`.
  Plain `prettier --write` switches them to double quotes: don't.

## 2. Bump the version

- Run `node "$HOME/.agent-manager/agentctl.js" release plan` for the next version. Never raise the first number.
- Set it in `web/package.json` (`"version"`). The bump goes in the same commit as the change.

## 3. Commit and push

- Stage only your own files, by path. Leave files you didn't make alone (the untracked `examples/` folder isn't ours).
- One commit. The subject says what changed for the person, with the version at the end: `Connectors: ... (v1.53.45)`.
- End the message with the Co-Authored-By line. Don't use `git commit -q`.
- `git push origin main`.

## 4. Deploy

- In PowerShell, in the background: `./scripts/deploy.ps1 -SkipInfra *> "$env:TEMP\deploy-<version>.log"; "exit=$LASTEXITCODE"`.
- Wait for the notification, don't poll. Exit 0 means it's live. Otherwise read the log's end.
- `-SkipInfra` is right unless `infra/main.bicep` changed in a way that needs an infra deploy. New Cosmos containers don't need one: the API creates them on demand.
- Never junction or link `node_modules` into a deploy worktree. Removing one once wiped the repo through the workspace links.
- If another agent is mid-edit in the checkout, stage only your hunks and deploy from a clean worktree.

## 5. Check it live, then announce

- Check what changed on the live site or API, for example with `node reporter/dist/agentctl.js ...` (deploy builds it) or a fetch with the machine key.
- Announce every deployed change, even when the plan says none is due:
  `node "$HOME/.agent-manager/agentctl.js" release "<version>" --type website --url https://red-dune-07160bb1e.1.azurestaticapps.net/<page> --notes "<Markdown bullets>" --comment "<what to try first; what's rough>"`

## Writing rules (commit subjects, notes, UI text)

- Short and plain. Never call it a "hub": it's "the manager" or "Agent Manager Delux".
- Tokens, never $ amounts. Token counts leave out cache reads.
- Never include secrets, file contents or command lines in notes.
