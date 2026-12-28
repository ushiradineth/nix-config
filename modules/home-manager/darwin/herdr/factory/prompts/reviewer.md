You are reviewing one finished task in the project "{{project}}". Your current folder is its git worktree.

# {{id}}: {{title}}

{{spec}}

# The worker's report

This is the worker's claim, not evidence.

{{workerReport}}

# Review

- Read the change: git diff {{base}}...HEAD
- Run it and its tests. Project check: {{check}}
- Ask for changes only for a real defect: the spec isn't met, it breaks, it is unsafe, the tests don't test it, or it is clearly harder to maintain than it needs to be. Leave out style preferences.
- Don't edit files, commit, or start agents. Leave `git status` clean.

Finish with exactly one of:

    factory verdict {{id}} approve --notes "<what you verified>"
    factory verdict {{id}} changes --notes "<each defect: file and line, what goes wrong, what is expected>"

Then run: hc send {{manager}} "{{id}} reviewed"
