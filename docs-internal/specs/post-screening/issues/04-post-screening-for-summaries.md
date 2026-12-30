# 04: Use Post screening for summaries

Status: ready-for-agent
Blocked by: 03
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk: concurrency. Verdicts, edits and presses of Mark solved arrive while a summary runs.

## What to build

A summary gets its posts from Post screening. It waits while a player's post is open, also through an outage. It goes on without a post that is given up.

See the open-post table, the lines on late verdicts and repeated presses, and "The count" in the spec. The in-use rule of ticket 01 stays. Its test of the stored verdict moves into the module.

## Acceptance criteria

- [ ] A player's post whose check fails by an API error for many hours holds the summary back. When the checks work again, the summary holds that post.
- [ ] After the third billed failure of a post, the summary goes on without it. Failures from a live check or an answer count too.
- [ ] The wait covers a Rewrite and a forced solve as well.
- [ ] Mark solved pressed many times with an open post makes one check. The next hourly run tries again.
- [ ] A post becomes explicit while the summary that read it runs. The summary is not stored, and the next hourly run writes one without that post.
- [ ] A refused call writes nothing and uses no try, as today.
- [ ] Failed Image reads keep their own three hourly tries per thread. The thread's count holds only those.
- [ ] No code of the summary or the Staff post tests a stored verdict itself.
- [ ] The cases of the in-use rule from ticket 01 pass unchanged.
- [ ] `docs-internal/server.md` says when a summary waits and when it goes on. The comment on `screen_tries` in the schema says that it counts failed Image reads only.
