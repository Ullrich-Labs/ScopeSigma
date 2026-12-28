<!-- Fresh session. Opus or Astra per the bundle. Same base/head for dual reviewers. D-217. -->
Review ScopeDelta PR <n> for tickets <#…> at base <sha> head <sha>, in a fresh read of the actual
diff (`git diff <base>..<head>`) and the surrounding code. Do not read other reviewers' findings or
PR comments. Check correctness against the tickets' acceptance criteria and AGENTS.md invariants.
A review arbiter decides what blocks the merge (D-217); you report. Post one PR comment that starts
with these lines. Substitute the full reviewed SHA and keep the backticks.

```markdown
## Review findings

Reviewed head: `<full sha>`

Reviewer verdict: APPROVED | CHANGES REQUESTED
Reviewer: <role>, <effective model>, <effort>
```

Never use the heading `## Review record`. For each finding give: file and line; the concrete
trigger (what a user, operator or test does); whether that happens in real use; the acceptance item
or invariant it touches. Mark nits as nits. Final message, max 6 lines, with verdict, blockers and nits.
