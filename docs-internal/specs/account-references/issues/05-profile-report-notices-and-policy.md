# 05: Profile Report Notices and the Privacy Policy

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: the user approved the policy text word for word, the texts without a name exist in every language, and ticket 04 is the example for changing a sent Notice.

## What to build

A player who deletes their account is no longer named to the people who reported their profile. The Notices already sent lose the name, and a later one has none. The Privacy Policy says which staff records keep a username.

See "Notices about a profile Report" and "Privacy Policy" in the spec. Ticket 04 blocks this one because both change the module's Erasure and the same docs section.

## Acceptance criteria

- [x] A Report on a profile is resolved after the account is gone: the reporter gets the text without a name, in English and in another language. This holds after an Erasure and after a merge. (`profileNotices.test.js`, "gives the text without a name", both cases, English and German)
- [x] A Report on a profile whose account exists still names it. (the `sent_other` Notice in "loses the name of an erased account")
- [x] A Report on the profile is resolved, and the account is then erased: the reporter's Notice loses the name, in English, in another language and in the stored English text. The staff note stays. ("loses the name of an erased account", inbox in English and German, stored row, note)
- [x] A plain-text Notice about the profile loses the name in the exact phrase, and keeps the rest. ("loses only the exact phrase in plain text")
- [x] A Notice about another profile keeps its name. (`sent_other` keeps its name in the same test)
- [x] A reported profile is merged into another account, which is then erased: the Notice about the old profile loses its name. ("a profile that was merged into the erased account")
- [x] Rename and merge leave sent Notices about a profile Report as they are. ("stays as sent after" a rename and a merge)
- [x] A read Notice stays read, a dismissed one stays dismissed, and none shows as edited. When the Notice can't be saved, the Erasure changes nothing. (read, dismissed and `edited_at` asserts; "keeps the whole account when it cannot be saved" with a trigger)
- [x] The Report itself keeps the username as filed. (`reports` row assert)
- [x] The Privacy Policy file has the two approved texts from the spec, word for word, and a new "Last updated" date. (read in the diff, and the Spec review compared the text with the spec)
- [x] The test for an erased name in a profile Report Notice fails on main. (with the Erasure rule removed (main's behavior) it goes red; not run on a main checkout)
- [x] The **Account references** section of the internal server docs covers these Notices. ("Notices about a profile Report" in `server.md`)

For you: the deploy only ships the policy file. Publishing it is a separate step of the deploy, and players don't have to accept it again.

## Landed

**Not verified**

- Nothing. No criterion is left open.

**For you**

- The deploy only ships the policy file. Publishing it is a separate step of the deploy, and players don't have to accept it again.
