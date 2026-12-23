# Domain glossary

The words the code uses, so a reader and a reviewer mean the same thing by them.

## Content

| Term | Meaning |
|---|---|
| **Listing** | One published item in the workshop: a world, a character, a dictionary, an avatar, or a prompt. Stored in the `worlds` table whatever its `kind`. |
| **Kind** | Which of the five a listing is. Defaults to `world` on every list endpoint, so a client that never heard of kinds sees only worlds. |
| **Author** | The account that published a listing. Owns its edits, its changelog, and the comments on it. |
| **Changelog** | A listing's author-maintained update history, one entry per update, sorted by the author's own entry date. |
| **Comment** | A reader's remark on a listing. Editable and deletable by its own author, deletable by the listing's author and by staff. |
| **Like** | One account's revocable mark on a listing. The count the room sees is the sum of these and the Anonymous Likes; staff see the likers, and can remove a like or clear an account's likes. |
| **Install** | One copy of the app's local storage, named by a random id that every copy of the app makes once, on first need, and sends in the `X-Formamorph-Install` header. It names a copy of the app and nothing else: not a person, not a device. Never shown, never put in a URL. |
| **Anonymous Like** | One Install's revocable mark on a listing, given without an account, counted into the number the room sees. It carries the address hash the per-listing cap counts; the hourly sweep empties that hash at the Signal retention period and the like stays. Staff read these beside the account likers, grouped by shared address, and can remove one address group or all of them. |
| **Network Kind** | The kind of network a like came from: `tor`, `vpn` or `hosting`, matched against local lists refreshed daily, Tor first. Stored on account Likes and Anonymous Likes while the `network_kind` setting is on; none when nothing matched or no list is loaded. Staff information only: no count, sort or acceptance reads it. The retention sweep blanks it at the Signal retention period, and a Claim carries it onto the Like. |
| **Flagged Like** | A like from the last 90 days, account or anonymous, that carries a Network Kind. |
| **Hidden Gem** | A world in the newest rotation: picked for its likes in the last 60 days, set against few downloads in that window. Up to three, rotated every 12 hours, with a 7-day cooldown. The catalog flags it with `hidden_gem`; the app places it. |
| **Burst** | At least `burst_size` different likers on one listing within `burst_window_minutes`, among its likes of the last 90 days. An account counts once; Anonymous Likes count once per address hash, and a blank hash not at all. Overlapping windows merge into one Burst, which starts at its first like. |
| **Likes Marker** | The staff-only sign that a listing's likes are worth a look, worked out on read by `utils/likesMarker`. Its reasons are `burst` (any Burst) and `flagged_share` (at least `likes_marker_min_flagged` Flagged Likes that are at least `likes_marker_share` of the listing's likes of the last 90 days). Nothing acts on it. |
| **Bounce Marker** | The stop on an account's address after a hard bounce or a spam complaint, as `email_marker` (`bounce` or `complaint`). It removes verification, and no account mail goes to the address while it stands. Only a mail sent at or after the address was set can mark it. A new address clears it, and so does staff's Clear Bounce (`email_marker_cleared`), which also takes the address off the SES suppression list. Not the **Likes Marker**. |
| **Storage report** | What the hourly storage check measured and `GET /api/storage/report` shows to admins: each **disk** (a filesystem, named by the roles on it, such as `storage+data`), each **part** (an upload directory, the database with its WAL, or the local backups) with bytes and files, and whether a vacuum fits. Its `r2` section gives the size and object count of each R2 bucket, read hourly from the Cloudflare Analytics API, against the account-wide free tier; it is null without the analytics token. Parts and bucket sizes are stored per UTC day in `storage_days`. Disks are read live at request time. The report also lists the stored values and the downloads per UTC day, and a **forecast**: the days until each disk is full, a straight line through the last 30 days of used bytes. The forecast is null with fewer than 7 measured days, or when use does not grow. |
| **Address key** | How staff name one address inside one listing, to remove the marks that came from it. A digest of the stored address hash with the listing id: it means nothing on another listing, it cannot be read back into the hash, and it is never stored. Null once the sweep has emptied the hash, which leaves the clear-all route as the only way those marks go. |
| **Claim** | Moving an Install's Anonymous Likes onto an account and linking the two, on every sign-in, whether or not the Install gave a like. Each mark becomes a Like that keeps the time it was first given, unless the account already likes the listing or wrote it; every mark goes either way. A mark that becomes a Like leaves the listing's total where it was. A skipped one lowers that total by exactly one, which is the point in both cases: an overlap was one person counted twice, and nobody may like their own work. The link is what makes the guest route follow the account's rules afterwards, so signing out is not a second like. |
| **Stand-in** | The art the server stores as a thumbnail when a listing is published without one. A Character or Avatar carrying it has `placeholder` set, and a client draws its own art in its place. Not the **Placeholder** account. |
| **Bundled world** | A world the app ships with. Named by its fingerprint, a hash of its long text values, which a migration or a duplicate does not change. The list lives in `src/config/bundledFingerprints.json`, copied in from the client repo at each release. A world publish or update whose content matches one is refused until the author edits the text. |
| **Default Avatar** | A VRM file some build of the app ships as its seeded model. Named by the SHA-256 of its bytes, held in the same list as the bundled worlds. An Avatar publish or update carrying one is refused before the license gate. |
| **Image asset** | An uploaded image served back by filename: a listing's thumbnail, an account's avatar, or an event's poster. |

## Linked content

| Term | Meaning |
|---|---|
| **Component** | A listing a world can embed: an entity or a dictionary. Never a world, never a model. |
| **Prompt** | A shared prompt preset that names the AI models it works with (`models`, `?model=`). It may offer **Compatibility** for a world, but it is never a component. Not the `model` kind, which is an avatar. |
| **Source** | The published listing a downloaded copy follows. Named by listing id; a republished listing is a new source. |
| **Required dependency** | A source a world's author declared necessary. The world author alone writes the set; the row lives in `listing_dependencies` and survives the source's deletion so resolution can say `not_found`. |
| **Compatibility** | A component's or a prompt's offer of itself for a world, made by its author. Lives in `listing_compatibility`. Never makes the component required. |
| **Review state** | The world author's answer to an offer: `unreviewed`, `approved`, or `declined`. Written by the world author alone. Declined offers are hidden from everyone but the component's author and staff. Not the **Moderation state**, which is staff review of a listing. |
| **Add-on** | A compatible, public, visible component a world's download review may offer. An unlisted component is never one. |
| **Visibility** | `public` or `unlisted`. Unlisted is hidden from discovery, not from existence: the author and staff see it as normal; everyone else gets `404` everywhere except dependency resolution. |
| **Revision** | A per-listing counter bumped by every change to what a download installs. What a client compares to detect a source change; no version is kept behind it. |
| **Dependency resolution** | `GET /api/worlds/:id/dependencies`: a world's required sources as the caller may receive them, `ok` with the listing or `not_found`. The one path an unlisted listing reaches the room by. |

## Moderation

| Term | Meaning |
|---|---|
| **Staff** | Any account with moderation powers: `mod`, `dev`, or `admin`. Staff moderate the room, not each other. |
| **Reserved name** | A staff-like username on the fixed list in `config/username`, such as `admin` or `support`. Matched on the folded name, exactly: `Admin` is reserved, `adminfan` is not. Registration and rename refuse one with `USERNAME_RESERVED`, for staff too. Each boot flags a non-staff holder for rename; a staff holder keeps it. |
| **Refused-request count** | How many requests from one network the server answered with `401`, `403`, `404` or `429` on one UTC day, one figure per status. Keyed by the Signal's salted network hash, for guests too; it holds no address and no account. The rate limit's `429` counts; Formamorph AI calls and a request with no client address do not. Kept 30 days. Not a **Refusal total**. |
| **Refusal alert** | One urgent message to the admins, and one mail to the staff address, when one network makes more refused requests than the `refusal_alert_level` count within its window in minutes. Counts the same requests as a **Refused-request count**, in memory. Sent once per run; it arms again after the network stays under the level for one full window. Off while the level is null. Not a **Burst**, which is a term for likes. |
| **Quarantine** | A listing hidden from everyone but its author and staff, deleted when its deadline passes unless staff release it. The author gets one grace extension per episode. |
| **Moderation state** | Where a listing stands in listing review: `approved`, `pending`, or `rejected`, in `moderation_state`. Only approved listings are in circulation; the others are seen by their author and staff alone. Not the **Review state** of an add-on offer. |
| **Pending listing** | A listing waiting for a mod: a new one published while the `listing_review` setting is on, or a **Resubmission**. It answers `404` to everyone but its author and staff. |
| **Listing publish** | A new listing going up: its files, row, Mark picks, required dependencies, compatible Worlds and contest entry are stored together, or nothing is. It is live at once or starts as a **Pending listing**. A change to an existing listing is a **Listing edit**. |
| **Listing edit** | One change an editor sends to a listing: fields, a thumbnail, content, or a side edit (spoiler flag, required dependencies, compatibility, a changelog operation). It applies at once, or joins the listing's **Pending update**. |
| **Listing removal** | A listing leaving for good, by its author, a staff takedown, a **Quarantine** deadline, or an **Erasure**. The row goes and open **Reports** on it and its comments are flagged as gone in one transaction; its files go after. Rejecting a **Pending update** is not one: the listing stays. |
| **Pending update** | An edit to an approved listing that waits for a mod. The approved version stays live, unchanged, until the update is approved; a rejected update is dropped. |
| **Resubmission** | An author's edit to a rejected listing, which sends it back to the review queue. Its quarantine deadline keeps running. |
| **Trusted author** | An account an admin marked as trusted (`trusted_at`). Its uploads and updates skip review. Staff count as trusted without the mark. |
| **Review cap** | The most one account can hold in review: 500 MB on disk across its **Pending listings** and **Pending updates**, in `config/publishLimit`. A submission that would wait and pass it is refused with `REVIEW_FULL` before the body parse. Staff and submissions approved at once are never counted. |
| **Auto-approval** | A listing or update that skipped review because of who submitted it. Logged as `listing_auto_approved` with the listing's id, so mods can spot-check it. |
| **Account status** | An account's standing with staff, in `status`: Normal, Flagged or Suspended. Flagged is a staff marker that the server attaches no rule to; it is not the rename flag and not a **Flagged Like**. A read of one account lifts an ended **Suspension**, a list query counts an ended one as over, and a staff change sets the end, revokes sessions on a new Suspension and writes the audit entry. The reserved `[deleted user]` row's `system` value is not an Account status. |
| **Suspension** | An account's status of Suspended. Staff give it 1–90 whole days or no end. Once the end passes the server lifts it by itself, on the next read of the account or in the sweep at boot and every hour, and logs `suspension_expired`. A list query counts it as over from its end, before the lift. |
| **Address pause** | Staff's stop on the networks an account used in the last week of its Signals: the IPv6 /56 or the IPv4 address, for 1–30 days. A paused network cannot register, file or reply to feedback, report, publish, update a listing, comment on a listing, or give a new like on either like route. Each answers `403 ADDRESS_BLOCKED` with `until`. Sign-in, reading, downloads and taking a like back stay open. Staff pass, except on the guest like route, which has no account. Not the Formamorph AI **Pause**. |
| **Report** | A private note from a reader to staff about a listing, a comment, or a profile. Resolved as actioned or dismissed; the reporter is told which. |
| **Contribution** | One passage of Character Mentions (coreference, `coref` in code) corrections that a signed-in, age-attested player sent for the shared training corpus. Pending until staff accept or reject it; only accepted ones reach the export. Account deletion keeps only the accepted ones. Not a **Report**. |
| **Feedback** | A public bug report, suggestion, or question thread, with a status, replies, and votes. Distinct from a report, which is never public. |
| **Votable board** | The feedback types anyone signed in may reply to and vote on: suggestions and questions. A bug is not one. |
| **Audit log** | The append-only record of what staff did to accounts and to published work, including a like removed (`like_removed`), an account's likes cleared (`likes_cleared`), and the same two on the guest half of a listing's number (`anonymous_likes_removed`, `anonymous_likes_cleared`), and the server's own lift of an ended suspension (`suspension_expired`, no actor). Every name in it is a snapshot, never a join. |

## Leaving

| Term | Meaning |
|---|---|
| **Grace Period** | The seven days between asking for an account to be erased and the erasure. Nothing is hidden or moved during it, and signing in cancels the request outright. |
| **Erasure** | Carrying the request out: one function, one transaction, files removed after it commits. The sweeper and the command-line tool both call it. It removes the Patreon link through the link model inside the transaction, so the Tier change is stored as an unlink, and the link's Member status and Paid-through date go with the row. |
| **Account reference** | A place where the server keeps an account's id or a copy of its username. Each one has a rule for a rename, a merge and an **Erasure**. |
| **Placeholder** | The reserved `[deleted user]` account. Owns the listings and comments of anyone who left but chose to keep their work, and the **Places** of every erased account. No login accepts it, and staff are not shown it. |

## Events

| Term | Meaning |
|---|---|
| **Event** | A timed community happening with a window, a banner, and a poster: a contest or an announcement. State is read off the window, never stored. |
| **Event transition** | An Event starting, ending, being canceled, or having its results announced, together with everything that changes with it: its Notices, its Entries, and its place in the lists. It happens whole or not at all. |
| **Contest** | An event listings can be published into. A listing enters at most one contest, on the day it appears. |
| **Judging** | A Contest whose window has closed and whose results are not announced. Entries are locked, and it can't take a new one. The only time staff can announce results. |
| **Decided** | A Contest whose results are announced. Final: it can't be canceled or reopened. Only its Podium can be corrected. |
| **Entry** | A listing published into a contest. Locked against edits once the contest is being judged. |
| **Hidden count** | An entry's like count while its contest has no announced results. Left out for everyone but the entry's author and staff, who get it marked private. |
| **Podium** | A contest's result: a list of placements, each a listing at a place of 1, 2 or 3. The listing's name is snapshotted; the author's name follows their account. |
| **Place** | Where a listing finished. Any number of listings can share one, and a shared place pushes the next down by as many as shared it: 1, 1, 3. |
| **Position** | The order inside a shared place, from 0. The server sets it from publish time, earliest first, so the judge's own list order never reaches the archive. |
| **Poster** | An event's presentation band: a color, an image, and a placement that says where the image is framed. |
| **Notice** | A message from the team to one account or to everyone: composed by hand, or generated when a report resolves or an event opens, closes, or announces its podium. |

## Supporters

| Term | Meaning |
|---|---|
| **Patreon link** | One row joining an account to a Patreon user ID. Each side links at most once. No member's Patreon token is stored. Unlink and erasure delete it, and the Patreon user ID can then link again. It also holds the member's **Member status** and **Paid-through date** (a UTC day), null when the member is absent from the list. The link model is the one writer of its Tier. The same write sets both fields, and the same transaction stores each Tier change. A change of the status alone stores no Tier change. |
| **Tier** | `supporter` ($5), `supporter_plus` ($10), or `supporter_top`. The highest mapped tier in the member's `currently_entitled_tiers`, mapped by Patreon tier ID in the environment. An unmapped tier, or no membership, is no tier; the link stays. |
| **Tier change** | One row each time a Patreon link's Tier becomes a different value, while the `tier_history` setting is on: the Spend subject, the Tier before and after, the pledge start before the change, a cause (`patreon`, `link`, or `unlink`), and the time. No account. A change from no Tier is `link` only when the link never had a good read before it. Rows live 30 days. A week counts the net change per Spend subject: `new`, `linked`, `canceled`, `unlinked`, `upgraded`, or `downgraded`, by the cause of its last change. |
| **Member status** | What the member list says of a member, derived in one place from Patreon's patron status, next payment amount, and gifted flag, in this order: no patron status is `free`; `declined_patron` is `declined`; `former_patron` is `former`; `active_patron` with a next payment of 0 and not gifted is `pending_cancel`; any other `active_patron` is `active`. It never changes a Tier, an entitlement, or `checked_at`. The next payment amount is read only to derive it and is never stored. |
| **Paid-through date** | The UTC day of Patreon's next charge date for a `pending_cancel` member: the day its paid access ends. No time of day. Null for every other Member status. |
| **Supporter totals** | Daily counts with no id, kept forever and read by staff only. Each member read that sets the links stores, for its UTC day, three counts per Tier: members in the campaign member list under a mapped Tier, linked accounts, and `pending_cancel` members. It also stores one count each of `declined`, `former`, and `free` members, over the whole member list. The day's last read is its value. Day Close adds each closed day's Tier change counts. Nothing is stored while `tier_history` is off. |
| **Pledge event totals** | Daily counts with no id, kept forever with the Supporter totals, from Patreon's pledge history of every member, linked or not: pledge starts (`pledge_start`), cancel requests (`pledge_delete`), upgrades (`pledge_upgrade`), downgrades (`pledge_downgrade`), and declined charges (any event with payment status `Declined`, whatever its type). Each history read rewrites every UTC day from the first event through today, and clears the days before it. A day in that range with no event reads zero; a day before the first event reads null. The first read is the backfill. Nothing is stored while `tier_history` is off. |
| **Day Close** | The retention sweep's step that closes each past UTC day once, in order, from the first full day after `tier_history` was turned on. It nets each Spend subject's Tier changes over the day, stores the counts by kind and Tier pair, and marks the day closed, so a quiet day reads zero and a day not recorded reads null. It runs before the 30-day Tier change delete. |
| **Pledge start** | Patreon's `pledge_relationship_start` for a member with a tier. It can be null. |
| **Patreon webhook** | Patreon's signed call when a membership changes. It is a signal: a delete trigger clears the tier at once, and every tier trigger asks for a read of the member list, which decides. Nothing else in a delivery changes a tier or `checked_at`. |
| **Patreon reconcile** | The job that reads the full campaign member list at boot and every hour, and sets every link's tier from it. It repairs a missed webhook. A failed read changes no link. It also refreshes the Tier names. A successful read stamps each link's `checked_at`; a pledge unconfirmed for 7 days stops serving Formamorph AI (`pledge_unconfirmed`). The third failed run in a row alerts the admins once; the count is stored, a success clears it, and the boot run counts. A webhook's read uses the same read and does not count; a run that overlaps it shares it and counts that result as its own. Each read also requests each member's patron status, next charge date, next payment amount, and gifted flag, and derives its Member status; it requests no lifetime or pledge amount. Each read that sets the links also stores the day's Supporter totals; a failed read, or one a later delivery voids, stores none. Once per UTC day, after the first run whose read sets the links, it also reads the pledge history and stores the Pledge event totals. That read is separate and larger; a webhook's read never starts it. A failed history read logs, stores nothing, changes no link, and does not count as a failed run; the next run reads again. No history read runs while `tier_history` is off. |
| **Tier name** | The Patreon title of a tier, kept by tier key and served at `GET /api/patreon/tier-names`. Null for an unknown or empty title; the client shows its own fallback. The same reply carries each tier's price in cents under `prices`, from Patreon's `amount_cents`, null when unknown. A failed refresh keeps the old names and prices, and a request never calls Patreon. |
| **Creator token** | The token pair that reads the member list. It starts from the environment. After its first refresh, the server's settings store holds it, and staff cannot read it. |
| **Supporter Flair** | What a linked account with a tier shows other people. The account turns it off with one toggle. |
| **Mark number** | A random 32-bit number, one per account for good, made the first time the account gets a watermarked copy. Erasure deletes it. |
| **Watermark** | The invisible mark that carries an account's mark number in the images of its Supporter download: every layer of a Mascot, but only 5 images (310k pixels or more) of a world: the cover, then the characters, then the largest backdrops. |
| **Leak read** | Staff reading the watermark out of a leaked image with `npm run read-leak`, which names the account. |

## Formamorph AI

| Term | Meaning |
|---|---|
| **Formamorph AI** | The hosted AI a Tier includes: a chat-completions proxy at `/api/hosted-ai` that forwards a turn upstream with the server's key. Players never see the key or pick the model. |
| **Hosted state** | What `GET /api/hosted-ai/state` tells an account: tier, state, window, turn limit in seconds, active model, percent used, turns left and acknowledged warnings. Percent and turns only, never a dollar amount. |
| **Grant** | A staff gift of a Tier to an account until an end date. The highest of the pledge and live grants wins; a grant's spend subject is `grant:<id>`. |
| **Spend subject** | Who a call's cost is summed under: the Patreon user ID for a pledge, or `grant:<id>` for a grant. Relinking the membership or erasing and remaking the account keeps the subject and its week. Usage rows have no foreign key to the account; erasure nulls their account and keeps them. |
| **Turn** | The calls one player action makes, named by a turn id the server issues on the first call and the client sends back on the rest. A first call is refused once the week's spend reaches the budget. A continuation, any later call, is refused once the week's spend, minus this turn's own, reaches the budget plus a grace of one whole turn's maximum cost, so a turn started under budget can finish and held turn ids buy no extra spend. A turn ends at its time limit or call cap, and a Pause can stop it sooner. |
| **Call** | One chat completion a player's app sends to Formamorph AI, from admission to settlement. An admitted Call holds a parallel slot until it settles. It takes one per-minute count and one turn-cap slot, which cover both of its Attempts. It makes one or two Attempts. |
| **Attempt** | One send of a Call to the provider, with its own usage row. A streamed Call makes a second Attempt once, when the first fails before any of its reply reached the player. A whole Call makes one only when the first thinks on a model with thinking off. |
| **Reservation** | The worst-case cost an admitted call records as an `open` usage row before it is forwarded: the estimated prompt plus the capped `max_tokens`. Budget sums count it, so parallel calls cannot all pass the same sum. The call then settles to its real cost. |
| **Pause** | The stop on Formamorph AI calls once the UTC day's spend, open rows included, reaches the daily ceiling. Admins are alerted once. Every call is refused at once, started turns included, with no grace call, so a paused day can cut a turn short. A call that would reach the ceiling starts the pause and is refused. A call already streaming finishes. An admin can lift it until 00:00 UTC; the next day starts unpaused. |
| **Refusal code** | The `code` a refused Formamorph AI call answers with, such as `budget_exhausted`, `turn_expired` or `pledge_unconfirmed` (a pledge Patreon has not confirmed for 7 days), each with its own status. The list lives in `config/hostedAi` and the client mirrors it. |
| **Refusal total** | The count of one account's refused Formamorph AI calls on one UTC day, per Refusal code and tier, and per prompt type for `window_exceeded`, with the spend subject and the first and last time. Every refusal adds to it except `upstream_error`, a provider failure. Retention deletes it by its first time; erasure nulls its account and keeps it. The usage report shows totals and distinct accounts, never an account. |

## Discord bot

| Term | Meaning |
|---|---|
| **Discord bot** | Morphie in the Discord #help channel: its own process (`npm run discord-bot`, unit `formamorph-discord-bot`) that shares the database and the `settings` table with the API. It never migrates the schema. Its switches, ids, models, prices and limits are the admin-only `discord_bot` setting; its token and API key are env keys. |
| **Bot core** | The Discord bot's main test seam (`src/discordBot/core.js`): a normalized Discord event in, a list of actions out. It holds no Discord or SDK objects; the gateway and the model reach it through adapters. |
| **Catch-up** | The Discord bot's read of #help history after it was offline, which brings its log in line with Discord: new posts are logged and never answered, edits are taken, and deleted posts go. A fresh connect reads back to the oldest logged post. A resume reads only missed posts, because Discord replays the rest. A post counts as missed when it is not logged and is newer than its channel's **moment**: the newest logged post that the bot did not write, taken at the connect and kept until a read brings the channel in line. With only the bot's posts logged, it is the oldest of those in #help, and the start of a thread. |
| **Bot admission** | Whether the Discord bot may answer a message or a 👎, from the message and stored rows, with no model call (`src/discordBot/admission.js`). It owns the who-rules: `/ignore-me`, **Call to the bot**, **Asker**, **Held thread**, **Hand-off mark** and the short-message bar. It returns a stay-out reason code, or the terms to answer on. It asks again after the models run. The operating gates (switches, pause, ceiling, prices, **Limit slot**) are not part of it. |
| **Bot ceiling pause** | A UTC day on which the Discord bot's spend reached `dailyCeiling`. It answers nothing until 00:00 UTC, unless an admin runs `/morphie resume`. Separate from the admin pause, the setting's `paused`. |
| **Metered call** | A Discord bot model call made through `src/discordBot/meter.js`: the check, answer, image read, note and summary. The meter reads the setting once at each call. It refuses the call when the bot is switched off, paused, unpriced for that role, has no ceiling set, or is at its **Bot ceiling pause**, and says why. It logs a failed call, records usage linked to the player only if the subject is still there and was not forgotten since the work started, then rechecks the ceiling so the call that crosses it starts the pause. Callers keep their prompts and parsing; a probe that makes no model call answers whether given roles may call now. |
| **Worth-answering check** | The Discord bot's first model call (the `check` model, Haiku): it returns `{ isSupportQuestion, answerable, needsHuman, explicit, title }`, and only a support question that is answerable, needs no human and is not explicit reaches the answer model. When unsure it sets `answerable`. `title` names the help thread. |
| **Help thread** | A Discord thread in #help, stored as a `discord_threads` row: its asker, title and archive state. The bot's post about a channel message opens one on it, and the channel messages the player sent before that post join it. The thread is one conversation of everyone in it, with no time limit. A deleted thread takes the messages posted in it along. |
| **Held thread** | A help thread the user posted in, or whose question they replied to in the channel. The bot answers only a **Call to the bot** there. It is read from the log rows, so nothing marks it. |
| **Call to the bot** | A message in a help thread that mentions the bot, by its account or its own role, or that Replies to one of its posts. It gets one answer, whoever wrote it and also in a held thread. |
| **Hand-off mark** | `discord_threads.handed_off`: a hand-off or a decline went in the thread, or the line after the asker's 👎. After it, only a **Call to the bot** gets another one. |
| **Rating** | A member's 👍 or 👎 on one of the bot's answers, from the buttons on the answer's last part (`discord_reactions`). One per member and answer. An emoji reaction is not a rating. |
| **Solved thread** | A help thread with `discord_threads.solved` set, by the **Mark solved** button (the asker or the user) or the user's ✅. The bot's own ✅ stands on the question in #help, or on the thread's first post when there is none (`mark_id`). Removing it reopens the thread, and so does the user's ❌ on a **Staff post**, until their ✅ undoes it. `button_post_id` is the one post of the bot's that has the button. A **Judgment** can also set or clear it. |
| **Judgment** | The `check` model's verdict on a help thread 24 hours after its last post, made by the bot's hourly run: solved or not, and the **Saved answer** in the same call. Only a thread with a post of the user, or a 👍 from the asker or the user, gets one, and none after its saved answer was deleted or expired until the user posts again (`erased_id`). A 👍 is no proof of solved: it only gives a draft. `judged_id` is the newest post it covered. |
| **Forced solve** | Marking a thread solved by the button or the user's ✅. It skips the verdict and writes the saved answer at once, or leaves it owed (`summary_owed`) to the hourly run. |
| **Saved answer** | The one question and answer the bot wrote from a help thread (`discord_saved_answers`). `in_use` when the thread is solved and holds a post of the user, else `draft`. The user's ❌ on its **Staff post**, or their reopening of the thread, makes it `rejected`, and only the user takes that back. `decided` marks a state the user chose; players' later posts do not change it. A search returns only the ones in use. Its sources are `discord_saved_answer_posts`. A deleted source or `/forget-me` deletes it, and an edited one starts a **Rewrite**. It expires after 180 days, unless it is in use with a post of the user. |
| **Rewrite** | A saved answer with `rewriting` set: an edit of a source cleared its text and vectors, and the bot's hourly run writes them again without a verdict. After a player's edit it is a draft, or stays rejected, until the user approves it or posts again (`edited_id`). |
| **Staff post** | A saved answer's post in the private staff channel (`discord_staff_posts`, channel `staffChannelId` of the setting), with the user's ✅ and ❌ buttons. It follows the stored answer: each sync sends, edits or deletes it when what it shows differs. |
| **Answer source** | A `discord_answer_sources` row: a past answer the model says its answer used (a pair by its answer message, a saved answer by its thread), or the guide section the answer linked. An id the model was not given is dropped. |
| **Asker** | The player a help thread is for: the author of the message it was started on. On one of the bot's answers it is the player that answer was for. On another bot's message, or with no message, it is who opened the thread. The user is never the asker, and in a thread with no asker the bot answers only calls. |
| **Image read** | The `check` model's call, thinking off, that writes down the first 4 JPEG, PNG, GIF or WebP images of a #help message: each image's visible text, then a short description. Recorded as usage kind `check`. A refusal counts as explicit and gets the decline; a failed read leaves the typed text alone, or stays silent. When a pair forms, each side with no transcription is read too, from a fresh fetch; a gated or failed one is owed (`image_read_owed`) to the hourly recheck, which reads it once. A summary of a help thread reads the images no one read, up to three tries. |
| **Transcription** | What an image read stored on a `discord_help_log` row: `{ images, notRead }`, one text per image read and the count of images not read. The bot never stores the image or its URL. Models see it as `<image_reading>` blocks inside the quoted player message. |
| **Limit slot** | A `discord_limit_counts` row the bot core claims for a player message before any model call, and gives back when the message gets no reply. The per-player hour and day limits count these slots. |
| **Help pack** | The JSON file the Discord bot answers from: the app's help prompts, guide sections with wiki links and vectors, and recent releases. The bot reads it from the app repo at the newest stable `v*` tag, hourly, and keeps the last good copy on disk. Until it has one, it answers nothing. |
| **Guide search** | How the Discord bot finds guide sections for a question: a keyword ranking and a **Query model** vector ranking of the help pack's sections, merged by reciprocal rank fusion. The answer model reads more through `read_guide`, which also searches the release notes. |
| **Query model** | The embedding model the Discord bot uses for questions and past answers: the one the help pack names, MiniLM or LEAF. When a new pack names the other one, the bot changes over while it runs. |
| **Past answer** | What the bot learned from #help: a **Saved answer** in use, or a pair. A pair is a `discord_pairs` row from outside a thread: a player's #help message and the user's reply to it (`kind` `user`), or the bot's answer to it while the player or the user rates it 👍 (`kind` `bot`). Found by vector, below the guide, and through `search_past_answers`. The user's pairs outlive retention; a gone question leaves the reply alone. |
| **Player note** | The Discord bot's short note per player (`discord_notes`), written by the `check` model once a conversation has been quiet for 10 minutes. Player posts that no check read are checked first, and only clean ones are in it. The next answer reads it. |
| **`/forget-me`** | The member command that deletes every Discord bot row about who runs it, except an `/ignore-me` setting. Usage rows keep their cost with no player or message id, a help thread keeps its row with no asker and no title, and the user's replies stay without the question. |
| **`/ignore-me`** | The member command that stops the Discord bot's replies to who runs it, and turns them back on (`discord_ignored_players`). An ignored player's posts are logged and get no check. A call, a mention of the bot or a Reply to its post, still gets one answer. The bot keeps no note about them. |

## Clients

| Term | Meaning |
|---|---|
| **Build** | Which version of Formamorph is asking, and on what: the `X-Formamorph-Client` header, read into a version and one of `web`, `windows`, `linux`, `mac`, `android`. Logged on every request line. |
| **Version zero** | What a request with no readable build counts as. It is below every minimum, so a build too old to send the header is refused exactly like a build too old for the feature. |
| **Minimum** | The version a route needs, with the feature name to show the player. Below it the server answers `426` with `CLIENT_UPDATE_REQUIRED`; a route with no minimum is untouched. |
| **Route key** | How a minimum names its route: a method, a space, and a path, as in `POST /api/reports`. It covers that path and everything under it, so one entry gates a feature rather than each endpoint. |
| **Account Language** | The language a signed-in client's interface last reported it shows, as a language code with an optional region (`ru`, `pt-BR`). The last report wins; null until the first. Staff and the owner read it; nobody else does. It goes when the account is erased. Not the **Device Language**, which is anonymous and rides on the Daily Send. |

## Active installs

| Term | Meaning |
|---|---|
| **Active Install** | An Install that made a Daily Send on a UTC day. DAU counts them per day; MAU counts them once per calendar month, under the platform and version of their first send that month. |
| **Daily Send** | `POST /api/active-installs`: one request a day, with the Install and client headers, no account, and a JSON body of two values: the **Device Language** and the AI Language (the player's AI Language setting as an ISO 639-1 code from the client's suggestion list, `en` for blank or English, `other` for anything else typed). The server clock sets the day. It stores one row per Install per day, under its first version and languages, while the `active_installs` setting is on. A value that fails its check, or a missing or unreadable body, stores `unknown` and still counts. Refused without a valid Install id or a real version. |
| **Device Language** | The device's preferred language as a language code with an optional region (`fr`, `pt-BR`, `es-419`), sent on the Daily Send. The admin route splits each day and month by it, apart from the platform and version split, under each install's first row in that period. |
| **Month Key** | The random secret of one UTC calendar month, made on its first Daily Send. A Daily Send stores only the HMAC-SHA256 of the Install id under it, so a hash matches its Install only while the key exists. No route returns it. |
| **Month Close** | The retention sweep's step that turns each past UTC month into totals: one count per day, and one per month that counts each hash once under its first row. In the same transaction it deletes the month's rows and every older Month Key. A month that has totals is never counted again; rows that reach it later are deleted. The admin route reads closed and live periods the same. |

## Summaries

| Term | Meaning |
|---|---|
| **Summary** | One JSON document of one kind (`daily`, `weekly`, `bugs`), built read-only by `npm run --silent summary`. Scheduled tasks on the owner's machine read it over SSH and write a report. It holds counts and bug report text, never an account id, Patreon user ID, Spend subject, username, or email. A value with no measurement is null, never zero. |
| **Callout** | One entry in a Summary's `callouts` list: a code, the value, and the limit. A `paused` Callout has the Pause's start time and no limit. An empty list means nothing is outside its limits. A Callout whose limit is not set has a null value. |

## Settings

| Term | Meaning |
|---|---|
| **Setting** | A value staff change without a deploy, stored as JSON in the `settings` table and read live. Every key is declared in `src/config/settings.js` with its default and the check its writes must pass. |
| **Default** | What a key reads as while no one has written it. There is no seeded row, so a setting is empty by default without a row to keep in step with the code. |

## Schema

| Term | Meaning |
|---|---|
| **Schema module** | `src/schema/`. Its one interface is `migrate(db)`, which brings any database up to the current shape. |
| **Schema version** | A hash of the schema module's files that `migrate` stamps in `PRAGMA user_version` after a full run. The Discord bot waits until the database carries its own value, so it runs only on a schema the API built from the same code. |
| **Step** | One entry in the schema module's ordered list. Reads the live schema and changes only what is missing, so a run is safe to repeat. The first step creates every table; the last creates every index. |
