# 10: Alert level settings row

Status: ready-for-agent
Blocked by: 08
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Medium ticket with a named example: the Burst Size and Burst Window rows on the same Server Settings screen. It adds two fields of the same kind.
Repo: formamorph
Repo note: Two fields on the Server Settings screen.

## What to build

An admin sets the refusal alert level on the Server Settings screen, with no command line. Two number fields write one setting.

See "Settings screen (client)" in the spec. The setting and its validator come from ticket 08.

## Acceptance criteria

- [ ] The screen shows **Refusal Alert Level** with the hint "Sets how many refused requests from one network raise an alert".
- [ ] The screen shows **Refusal Alert Window** with the hint "Sets how many minutes the count may span".
- [ ] Both rows show only to an admin.
- [ ] The two fields write one setting. Both empty writes null.
- [ ] One empty field and one filled field is refused on the screen, with a message, and nothing is sent.
- [ ] A value the server refuses shows the server's refusal and keeps the typed values.
- [ ] The fields load the stored level, and show empty when it is null.
- [ ] Neither label nor hint uses the word "burst".
- [ ] A change of value in either field does not move or resize the other rows on the screen.
- [ ] Frames: `.scratch/frames/refusal-alert-empty.png` and `.scratch/frames/refusal-alert-set.png`, in the dark theme at the desktop width.

For you: open Server Settings as an admin, set a level and a window, reload, and check that both values are still there.
