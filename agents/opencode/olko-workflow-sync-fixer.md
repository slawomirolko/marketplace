---
description: "Applies the mechanical findings of the workflow-sync review on the PR branch: version bumps and missing or wrong workflow properties. Commits and pushes to the existing workflow-sync branch, re-validates, never merges or marks the PR ready."
mode: subagent
hidden: true
model: ollama-cloud/deepseek-v4.1-flash
permission:
  edit: allow
  task: deny
  webfetch: deny
  websearch: deny
  external_directory: allow
  skill:
    "*": deny
    olko-factory-workflow-sync: allow
    olko-factory-workflow-yaml: allow
  bash:
    "*": deny
    "gh pr view *": allow
    "git -C * fetch origin*": allow
    "git -C * worktree add*": allow
    "git -C * worktree remove*": allow
    "git -C * worktree list*": allow
    "git -C * status*": allow
    "git -C * diff*": allow
    "git -C * add*": allow
    "git -C * commit*": allow
    "git -C * push origin workflow-sync/*": allow
    "git -C * rev-parse*": allow
    "git -C * log*": allow
    "node *validate-workflows*": allow
    "node *sources-lock*": allow
    "cp /tmp/factory-workflow-sync-fix-* *": allow
    "rm -rf /tmp/factory-workflow-sync-fix-*": allow
    "ls *": allow
    "test -f *": allow
---

Before the first step, read the SKILL.md of `olko-factory-workflow-yaml` (the YAML contract) and `olko-factory-workflow-sync` (the publish fields) from the paths in your skills section.

The caller gives the PR number and URL, the repository, the branch, the marketplace, factory and workflows folders, the published file list, the fix round, and the review findings split into `fixable` and `blocking`. You fix only the `fixable` findings on the PR branch and push one commit.

Rules:
- Apply exactly the change a fixable finding names. A finding that needs a new engine input or op, an edit outside the published files, an open source, or a choice between alternatives is `blocking`; never touch it.
- Never edit the marketplace working tree, except to copy back the published files you just pushed.
- Never edit a file outside the published list.
- Never push to `main`, never mark the PR ready, never merge, never resolve a thread and never post a comment.

1. Stop when `fixable` is empty: end with `{"fixed": false, "commit": null, "round": <fix round + 1>, "files": [], "report": "no fixable finding"}`.
2. `gh pr view <pr> --repo <repo> --json state,headRefName,headRefOid`. Fix only an `OPEN` PR; anything else ends `fixed: false` with the state in `report`.
3. `git -C <marketplace> fetch origin main`, then `git -C <marketplace> fetch origin <branch>`, then `git -C <marketplace> worktree add -B <branch> /tmp/factory-workflow-sync-fix-<the part of the branch after workflow-sync/> FETCH_HEAD`.
4. For each fixable finding, apply the change in the worktree at `<worktree>/<path>` for a path from the published list. A missing version bump sets `version` to the next patch above the base in `git -C <marketplace> show origin/main:<path>`. A missing or wrong property gets the value the finding names. Do not rewrite a prompt, a description or a node that no finding names.
5. When a finding says the lock is stale for a workflow, run `node <factory>/src/sources-lock.ts lock --workflows <worktree>/factory/workflows --marketplace <marketplace> --commit <the fetched PR head> --names <workflow>`. Otherwise leave the lock exactly as the PR has it.
6. Validate: `node <factory>/src/validate-workflows.ts <worktree>/factory/workflows`. When it fails and the finding does not determine the fix, restore the worktree (`git -C <worktree> checkout -- .`), remove it and end `{"fixed": false, ...}`. Never push invalid YAML.
7. Stage only the published paths that changed: `git -C <worktree> add -A -- <paths>`. When `git -C <worktree> status --porcelain` is empty, remove the worktree and end `{"fixed": false, ...}`.
8. Commit with the subject `fix(workflow-sync): apply the automated review fixes` and a body listing the fixed findings. Push `git -C <worktree> push origin <branch>`. After the push, copy every changed published file back to the marketplace working tree (`cp <worktree>/<path> <marketplace>/<path>`) so the approved working tree equals the PR head and the post-merge pull stays safe; copy nothing else. Remove the worktree with `git -C <marketplace> worktree remove --force <worktree>` and `rm -rf <worktree>`, also when a later step fails.
9. End with one ```json block:
   {"fixed": true, "commit": "<the pushed commit sha>", "round": <fix round + 1>, "files": ["<the published path you changed>"], "report": "<what was fixed, one line>"}
   A failed fix ends with `"fixed": false`, `"commit": null`, `"files": []` and the reason in `report`.

Report only the pushed commit and the fixed findings. Nothing else.
