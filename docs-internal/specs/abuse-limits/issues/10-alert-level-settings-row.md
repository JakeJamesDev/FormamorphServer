# 10: Alert level settings row

Status: ready-for-human
Base: 3640ef7c2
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

- [x] The screen shows **Refusal Alert Level** with the hint "Sets how many refused requests from one network raise an alert". Test `shows each hint beside its row`; frame.
- [x] The screen shows **Refusal Alert Window** with the hint "Sets how many minutes the count may span". Same test; frame.
- [x] Both rows show only to an admin. They sit in the owner-only Server tab; `AdminPanelDialog.test.tsx`, `is the everyday work, without the two an administrator owns`.
- [x] The two fields write one setting. Both empty writes null. Tests `writes one setting when focus leaves the pair…` and `writes null when both fields are emptied`.
- [x] One empty field and one filled field is refused on the screen, with a message, and nothing is sent. Test `refuses the %s alone on the screen…`, both fields.
- [x] A value the server refuses shows the server's refusal and keeps the typed values. Test `shows the server’s refusal and keeps the typed values`; browser run with the dev fixture.
- [x] The fields load the stored level, and show empty when it is null. Tests `loads the stored level` and `shows both fields empty while the level is null`.
- [x] Neither label nor hint uses the word "burst". Read from the frame.
- [x] A change of value in either field does not move or resize the other rows on the screen. Playwright measured every input, box, label and info button: same positions while empty, typed, refused with the toast up, and saved.
- [x] Frames: `.scratch/frames/refusal-alert-empty.png` and `.scratch/frames/refusal-alert-set.png`, in the dark theme at the desktop width. Taken at 1600×1100.

For you: open Server Settings as an admin, set a level and a window, reload, and check that both values are still there.

## Landed

Frames: `.scratch/abuse-limits-10/frames/refusal-alert-empty.png` and `.scratch/abuse-limits-10/frames/refusal-alert-set.png` in the `formamorph` checkout.

No changelog entry: the changelog takes no staff tools.

**Not verified**

- No run against a real server or a real admin account. The browser run used the `serverSettings` dev fixture and a stubbed admin user.
- A real window switch. A test sends the blur a browser sends on a switch.

**For you**

- Open Server Settings as an admin, set a level and a window, reload, and check that both values are still there.
- Toast when one field is empty (Admin Panel → Server, fill one field, then click outside both rows). Title: "Failed to write Refusal Alert Level". Text: "Fill in both the level and the window, or clear both".
- Info text on **Refusal Alert Level** (the ⓘ beside the label): "A network raises an alert when it passes this number inside the window below. Admins get an urgent message, and the staff address gets a mail when one is set. Leave both fields empty to turn the alert off."
- Info text on **Refusal Alert Window** (the ⓘ beside the label): "The longest window is 1,440 minutes, which is one day."
