# Edge cases

## A missing project or workflow
The CLI fails with `project folder ... does not exist` or `workflow <name> is not in <dir>` and exits non-zero. Report that exact error; never measure a guessed folder or workflow.

## A missing agent file
`agent-not-installed` means the workflow names an agent the project does not install. Report it as a finding of the project; do not create the agent file as part of the optimization.

## A skill promoted to an agent
A workflow node that names a `skill:` runs that skill as the agent, so it has no installed agent file. The audit skips the deny rule for that name and never reports it as a missing agent.

## A large memory block
Moving the memory block last removes the invalidation cost after it; shrinking it removes its own cost. Do both only when the audit shows both findings. Never delete history the user needs: move it out of the prefix instead of dropping it.

## A whole-catalogue agent
Adding `"*": deny` without listing the skills the agent really loads breaks it. List every skill it uses after the deny entry, and verify the workflow still names an installed skill.

## An edit outside the project
Never edit outside `input.project`. A marketplace artifact is changed in the marketplace checkout by `olko-marketplace-upstream`, never here; this skill only suggests it.

## A saving that is not there
`improved` is false when `savedTokens <= 0`. Report the unchanged or worse total and the finding that blocked the edit instead of claiming a saving.

## Commit and pull request
The run never commits, pushes or opens a pull request. The revert line is `git -C <project> checkout -- <paths>` and the upstream suggestion stays a suggestion.
