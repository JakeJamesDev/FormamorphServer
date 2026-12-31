# Comment test design

**Question:** Does our Opus and Sonnet workflow produce better or cheaper changes with no comments, specific comments, documentation comments, or both kinds?

**Status:** The pilot and a small no-comments check are done. An independent agent reviewed them and recommends tabling the question. See [Review](#review).

## Who does the work

The test copies our real split, measured from the last 14 days of local logs.

- **Sonnet made 55% of source edits** and wrote 57% of the lines. Opus made nearly all the rest.
- **On FormamorphServer, Sonnet made 79% of the edits,** but Opus wrote 66% of the lines.
- **Opus usually hands over the work.** It started or proposed about 470 Sonnet sessions at medium effort, and about 160 Opus sessions.

Our ticket rules send named risks, such as migrations and concurrency, to Opus at high effort. Most other tickets go to Sonnet at medium.

| Track | Who works | Tasks |
|---|---|---|
| **A. Handoff (main)** | Opus 5.6 reads the code and writes the ticket. Sonnet 5.6 builds it at medium effort. | Ordinary tickets |
| **B. Opus alone (optional)** | Opus 5.6 builds at high effort. | Named-risk tickets |

In Track A, both models see the same version of the code. A comment can help in two places: Opus can put its fact in the ticket, or Sonnet can read it while building.

## Project: FormamorphServer

| Project | Comment lines | Fit |
|---|---|---|
| **FormamorphServer** | **32% of 43,962 lines** | Best: the most comments, one language, 249 test files |
| formamorph | 11% (`.tsx`), 22% (`.ts`) | Good history, but fewer comments and a larger test setup |
| StandAndFight | 11% | Too few comments |
| crosstalk | 9% | Too few comments |
| minecraft-mcp | 16% | Small codebase |

Counts cover non-test source files and non-blank lines.

FormamorphServer also has 133 commits from the last 150 days that fit as tasks. Each one changes 10–150 source lines in 2–6 files and includes tests.

## Four versions of the code

| | No specific comments | Specific comments |
|---|---|---|
| **No documentation comments** | 1. None | 2. Specific only |
| **Documentation comments** | 3. Docs only | 4. Both (the code today) |

- **Specific:** reasons, invariants, units, external quirks, and links to other files. Location doesn't matter, so a reason inside a JSDoc block counts.
- **Documentation:** descriptions, parameters, return values, and route summaries.
- **Restated code:** counts as documentation if it is in JSDoc. Otherwise it stays only in version 4.
- **Tool directives:** stay in every version.

This grid lets every run inform both questions: "do specific comments help?" and "do docs help?"

**Limit:** the test uses the comments we have. It doesn't test newly written, ideal ones.

## Tasks

Each task is a real past commit. The agents get the code from just before it and a plain description of the needed behavior.

**Track A has 12 tasks:**

- **6 comment-sensitive tasks:** an existing comment states a fact that matters to the solution.
- **6 ordinary tasks:** no comment has special value.

**Track B has 6 tasks** that our ticket rules would send to Opus.

- The commit's own tests are the hidden check. The agents never see them.
- A task qualifies only if its hidden tests fail before the commit and pass after it.
- The hidden tests must check behavior. The description names any function or route they call.

I label the tasks before any run, so results can't influence the labels.

## Runs

- **Agents:** Claude Code, with the models and effort levels in the track table.
- **Tickets:** Opus writes a new ticket for every Track A run.
- **Review:** left out. A review could repair mistakes and hide the effect of comments.
- **Same for every run:** prompt, tools, project docs, and Claude Code version.
- **Left out:** your global instructions, hooks, memory, plugins, and MCP servers.
- **Order:** versions alternate, so time of day affects them equally.
- **History:** each copy starts with a fresh Git history, so the agent can't find the answer there.
- **Machine:** server-pc. The main PC holds the real repo, with the answers and the production key.

## Measures

| Measure | Use |
|---|---|
| All hidden tests pass | Main quality result |
| Cost per run | Main cost result |
| Share of hidden tests passed | Finer quality signal |
| Existing tests broken | Side effects |
| Turns and files read | Explains cost differences |
| Comment fact appears in the ticket | Shows whether comments help Opus or Sonnet |

Cost covers both the ticket and the build. Tracks A and B are reported separately.

No AI judge is used, which avoids extra agents and grading bias.

## Stages and cost

Estimates use API prices. Sonnet 5.6 costs half as much per token as Opus 5.6.

- **Track A:** $1–3 per run. This assumes $0.50–1 for the ticket and $0.50–2 for the build.
- **Track B:** $1–4 per run, based on the OpenStation test with Opus 5.5.

About $48 of use equals 1% of your week. I calculated this from this week's local logs: about $381 for the 8% shown. The 8% is rounded, so treat the shares as rough.

| Stage | Runs | Agents | Estimated API value | Share of a week |
|---|---|---|---|---|
| **1. Pilot:** 16 candidate Track A tasks × 2, version 4 only | 32 | 64 | $32–96 | 0.7–2% |
| **2a. Full Track A:** 12 tasks × 4 versions × 3 | 144 | 288 | $144–432 | 3–9% |
| **2b. Smaller Track A:** 8 tasks × 4 versions × 2 | 64 | 128 | $64–192 | 1.3–4% |
| **3. Track B, optional:** 6 tasks × 4 versions × 2 | 48 | 48 | $48–192 | 1–4% |

Stage 2 also needs a small Sonnet 5.6 job to sort the comments. I will price it after the pilot.

### What the pilot decides

- It measures the real cost and time per run.
- It shows whether the tasks have a useful difficulty. If every run passes, no version can score better.
- Pilot runs don't count in the final result.
- Stages 2 and 3 each need a separate yes from you.

### What each size can detect

| Stage | Pass rate difference | Cost difference |
|---|---|---|
| 2a. Full Track A | About 18 points | About 12% |
| 2b. Smaller Track A | About 27 points | About 18% |
| 3. Track B | About 31 points | About 20% |

These are planning estimates. They assume moderate variation between repeated runs, and the pilot will replace that assumption. If comments affect some tasks much more than others, the test can detect less.

## Checks before the runs count

1. Removing comments leaves the parsed code identical.
2. Existing tests pass in all four versions.
3. I hand-check 100 sorted comments. At least 90 must be in the right group.
4. A trial run confirms that no global instructions load.
5. No copy contains `.env` files, live data, or the original history.

## How we will read the result

I will fix these rules before Stage 2 starts.

| Result | Action |
|---|---|
| Specific comments raise the pass rate | Keep the current rule and strengthen it |
| Docs raise the pass rate | Add short docs on public interfaces |
| No quality difference, but higher cost | Cut that comment type, unless human readers need it |
| Tracks A and B disagree | Follow Track A, because it matches most of our tickets |
| No clear difference | Choose for human readers. Small effects remain possible. |

The result will apply to this workflow on this codebase. It may not transfer to other models or languages.

## Pilot results

The pilot ran on December 31, 2026 (UTC): 16 tasks, twice each, with today's comments.

| Measure | Result |
|---|---|
| Hidden checks passed on the first grading | 29 of 32 runs |
| Runs with a clear agent mistake, by the tests | 0, but see `161d295` below |
| API-equivalent cost | $38.07 in total: $23.83 Opus, $14.24 Sonnet |
| Cost per run | Median $1.12, from $0.82 to $2.14 |
| Median time per run | 67 seconds for the ticket, 3.5 minutes for the build |
| Cost variation between two runs of one task | About 10% |

**The three runs that failed on the first grading**

- **`161d295`, both runs:** my description was ambiguous. Both agents read it in a way that broke an existing test, then changed that test. The real commit meets both, so the agents share the fault.
- **`bb348e1`, run 2:** one test timed out while server-pc was busy. It passed on a quiet server.

Two other runs, `6349237` run 1 and `331b2e4` run 2, had timeouts or failures in the wider test suite. Those tests also passed on a quiet server.

**What this means for Stage 2**

- **Today's comments leave no room for a better score.** The test can still show whether removing comments makes results worse.
- **Project docs can hide the effect of comments.** All 32 Opus agents looked in `docs-internal`, which holds feature specs and a long server guide. These can state the same facts as a comment. For at least two tasks, `c06bcaa` and `6349237`, a spec already described the feature to build.
- **Cost is a usable measure,** because repeated runs of one task cost nearly the same.
- **Grade on a quiet server.** A busy one causes false failures.

I haven't checked how often a comment's fact appears in the tickets.

## No-comments check

This check ran on December 31, 2026 (UTC): 7 comment-sensitive tasks, twice each, with every comment removed and the project docs kept. The comparison is the same 7 tasks from the pilot.

| Measure, 14 runs each | Today's comments | No comments |
|---|---|---|
| Hidden checks passed, after rerunning load failures | 14 | 14 |
| Mean cost per run | $1.08 | $0.99 |
| Opus ticket | $0.68 | $0.62 |
| Sonnet build | $0.39 | $0.36 |
| Comment lines the agents added per run | 13 | 0.3 |

- **Cost:** no comments was about 8% cheaper. The 95% range is 1% to 15%. Six of the 7 tasks were cheaper.
- **Quality:** the tests found no difference.
- **Style:** agents copy what they see. In code without comments, they wrote almost none.

**Limits**

- The check has 14 runs per version. It can miss a rare mistake.
- The hidden tests check behavior only. Nobody reviewed the changes for readability or for mistakes the tests don't cover.
- Project docs were available, and they can hold the same facts as comments.
- The no-comments runs came after the pilot, not mixed with it.
- One label comment stayed, because an existing test needs it. Removing the rest left the parsed code identical, apart from comments inside SQL text.
- It says nothing about how useful comments are to human readers.

## Review

One agent reviewed the test, the raw data and all 28 source changes. I checked its main findings against the data.

**Verdict:** table it. No likely result of another test would justify stripping comments.

- **The 7 tasks didn't depend on comments.** Each needed fact was also in the code, tests, project docs or task description. In 3 tasks, the request reversed what the comment said.
- **The check could only find a large effect.** With 0 failures in 14 runs, the true failure rate could still be as high as 23%.
- **The cost result is fragile.** Leaving out any one of 6 tasks makes "no saving" possible.
- **No change broke a rule stated in a comment,** by reading the source changes. The review did not cover test files.
- **Our comment rule was never tested,** because the runs left out global instructions. Specific-only and docs-only versions were never run.

**What the test does show:** Opus and Sonnet find these facts elsewhere when a project has good docs and tests.

**What it doesn't show:** that comments don't matter.

**Decision basis:** the table in "How we will read the result" says to cut comments that only add cost, unless human readers need them. We keep them for human readers, and because the saving is small and the evidence is weak.

**To reopen this,** use 8 tasks that each depend on a fact found only in a comment. Write a hidden test for each fact first, and remove the project docs. Run today's comments against none, twice each and interleaved: 64 agents, about $35.
