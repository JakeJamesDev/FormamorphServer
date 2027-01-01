**Last updated: 1 January 2027**

This policy says what Formamorph stores about you, why, for how long, and who else handles it. It covers the community server: accounts, published worlds, comments, likes, follows, and feedback. It also covers a daily send that counts active installs, and Formamorph AI, if you choose to use it. It covers the help bot in our Discord server too. The game runs on your device. Unless you use Formamorph AI, nothing about a playthrough reaches us.

**Jake James** operates Formamorph. Write to **privacy@formamorph.ai** about anything in this policy.

## Who may have an account

You must be **at least 18 years old**, and of legal age to view adult content where you live. Some published content is adult. The app asks you to confirm this before it shows you community content.

## What we store

**Your account.** Your username, a hash of your password, your email address if you gave one, and your avatar image if you uploaded one. We never store the password itself.

**Your email address is optional.** If you add one, we use it to send you a verification link. Once verified, it can also receive password-reset links. We do not use it for marketing.

**The language of your account.** The app tells our server which language it shows on your device, and we store that language with your account. We use it to choose the language of the mail and the notices we send you. If you use more than one device, the last one to tell us sets it. If your account has no language yet, we use the language your browser or app asks for in that one request, and we do not store it. Staff can read the language of your account. Other people never see it. We keep it until you delete your account.

**What happens to the mail we send you.** For each account mail, we record whether it was delivered, delayed, bounced, or reported as spam. The record holds your account, the kind of mail, and when it was sent. It never holds your email address.

**What you publish.** Every world you upload, with its description, tags, thumbnail, content file, and update history. Your comments. The listings you like. The accounts you follow. Your contest entries and their placements.

**Your feedback.** Bug reports and suggestions, your replies in those threads, and your votes. A bug report also carries the diagnostics the app shows you before you send it: the app version, whether you run the browser or the desktop build, and a coarse summary such as `Windows · Chrome`. Reports you file about other people's content are stored with them.

**Your text corrections.** When you send a correction for a text in Formamorph, we store your text, your note if you add one, the text it corrects, your account, and when you sent it. We also store your votes on other people's corrections, and when you accepted the contributor agreement. Anyone can read the text of a correction and its vote count. Only reviewers and staff see who sent it and the note. If a reviewer flags your account, we store the flag and its note, and only staff can read them. Your name is in the credits of a language only if you turn on that choice, and it is off until you do. If you delete your account, we delete your corrections that were not accepted, your votes, your agreement record, and your credits choice. Accepted text stays in Formamorph with no name on it.

**Your answers and your notices.** When you accept or decline a policy, we record which policy it was, which version you saw, when you answered, and which way you answered. When staff send you a notice inside the app, we record it and when you read or dismissed it.

**Timestamps.** Everything above records when it happened. Your account records when you created it, when it last changed, and when you last opened your notification feed.

**Moderation records.** When staff act on an account or a listing, the audit log records who acted, on whom, what they removed, and when. It keeps usernames. It also records contest results, username changes, and account deletions.

**Your app version.** Every request carries which version of Formamorph you run and which build it is: browser, Windows, Linux, macOS, or Android. The server uses it to tell you when a feature needs a newer version than the one you have. It is written to the request log with the rest of the request line.

## The Signal

The server records a **Signal** when an account signs up, logs in, likes, publishes, comments, or follows. A Signal is a salted hash of your network address, a salted hash of the network it belongs to, and a coarse browser family such as `Chrome/Windows`. For an IPv6 address, the network is the first 56 bits; for an IPv4 address, it is the address itself.

**A Signal does not store the address.** We combine it with a secret salt and hash it. A Signal can therefore show that two accounts acted from the same place. Nobody can read the address back out of it.

Signals have one purpose: **to detect abuse**. One person may run several accounts to vote for their own contest entry, or to evade a suspension. Signals make that visible. Nothing else uses them.

**A Signal never causes anything to happen by itself.** There is no automatic block, hold, or score. A shared connection produces a shared Signal and no consequence. A household, a dorm, and a campus all look like this. A person decides what to do.

**Staff can pause most writes from a network.** A person decides to do this, for example when someone keeps making new accounts to get around a suspension. The pause covers the network hashes from one account's Signals of the last 7 days. While the pause lasts, nobody on those networks can create an account, file or comment on feedback, or send a report. They also cannot publish or update a listing, comment on a listing, or give a new like. Everything else works as usual, including signing in and reading. You can always take back a like you gave. A pause lasts at most 30 days. We delete it when it ends, even if the account was deleted first.

**We delete Signals after 90 days.**

Our legal basis is **legitimate interest**. The community cannot stay usable if vote rings and ban evasion are undetectable in principle. Accepting this policy acknowledges that we told you. It is not consent, and declining does not switch collection off. If you object, delete your account. Your Signals go with it.

We also use your network address to **rate limit** requests, so no single source can flood the server. That use stores nothing.

## Security records

The server keeps two records to find a run of abuse, such as a script that sends the server a flood of requests.

**The security log.** For each request, signed in or not, the log keeps your network address and the time. It also keeps the path you asked for without its query values, the browser the request named, and how the server answered. It holds no password, no session token, and no account. Staff can match it to an account by the time of a request. That lets them link a run of abuse to where it came from.

**Refused-request counts.** When the server refuses a request, it adds one to a count. It counts four kinds of refusal: you are not signed in, you may not do that, what you asked for is not there, or you sent too many requests. Refusals by the rate limit are counted too. Refusals by Formamorph AI are not. They have their own totals, under Using Formamorph AI. The count is kept per network and per day, for guests too. It holds a salted hash of the network, the day, and a figure for each kind of refusal. We make the hash the way we make a Signal's. It holds no address and no account.

Both records have one purpose: **to detect abuse**. Nothing else uses them. Neither blocks anyone by itself. A high count can alert staff, and a person decides what to do. Our legal basis is **legitimate interest**.

**We delete both after 30 days.** Deleting your account does not remove them early. They are gone when the 30 days end.

## Liking while signed out

In the app you can like a listing without an account. We store the like against your **Install**: a random id that every copy of the app makes once, when it first needs it, and keeps in your browser's local storage. It names that copy of the app and nothing else. It carries nothing about you or your device, we never show it to you, and it never goes in a link.

Beside the like we store **a salted hash of your network address, and a coarse browser family** such as `Chrome/Windows`. We derive both the way we derive a Signal, and the like does not store the address.

The hash has one purpose: **to limit and detect abuse**. It caps how many of these likes one connection may give one listing, and it lets staff see a number that was inflated from one place. Nothing else uses it.

**We blank the hash and the browser family after 90 days.** The like stays and still counts. Only where it came from goes.

**To take one of these likes back, press the heart again on the same copy of the app.**

**Signing in links your Install to your account**, whether or not it gave a like. Any likes it gave move to your account and become ordinary Likes. We record which account took the Install, so signing out again does not let the same copy of the app like a listing twice. Deleting your account deletes that record too.

## The kind of network behind a like

When you like a listing, signed in or not, we store **the kind of network the like came from**: a VPN, a hosting network, or Tor. A like from any other network stores nothing.

We find the kind by checking your network address against **lists kept on our own server**. Your address is never sent to anyone to check it. The like does not store it.

The kind has one purpose: **to detect abuse**. It lets staff see when a listing's likes were inflated from VPNs, cloud servers, or Tor. It never causes anything to happen by itself. A like from a VPN is accepted and counted like any other.

**We blank the kind after 90 days.** The like stays and still counts.

The VPN and hosting lists come from [X4BNet lists_vpn](https://github.com/X4BNet/lists_vpn), built from IP address data by [IPLocate.io](https://www.iplocate.io) under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The Tor list comes from the Tor Project.

## Counting setup steps and offers

The app adds one to a **daily total** for some of the steps you reach. Each step counts once per device. The total is a number per step per day. These steps count:

- **First-time setup:** setup opened, you chose to download an AI model, to decide later, to play on the Demo AI or to wait for your model, and you started Emberwatch or went to browse worlds.
- **The Semantic Model, in setup and in the notice on the main menu:** the notice was shown, you kept the model or turned it off, or its download failed.
- **The Formamorph AI offer:** the offer was shown, you opened the levels, you chose Patreon, or you finished the checklist.

**We store no address, no Install id, and no account with it.** We also don't store which model you chose or which world you play. Nothing in a total says who you are. We use the totals to learn where new players stop and whether the offer works.

## Counting active installs

Once a day, after you pass the age gate, the app tells our server that it was opened. We use it to count how many copies of the app people use, each day and each month.

**The send holds five things:** a hash of your Install, your platform, your app version, your device's language, and your **AI Language** choice. The device's language can include a region, such as `pt-BR`. The app sends your AI Language choice as a language from the setting's list, or as "other". **Nothing you type in the AI Language setting leaves your device.** The send holds no play, no world, and no account. Our server sets the day by its own clock.

**The hash uses a key that changes every month.** The key is deleted when the month closes. Once the nightly copies that hold it are gone too, nobody can match a hash to your Install.

**While the month is open, the hash can be matched to your account** if you have signed in on that copy of the app. We store the Install beside the account when you sign in, and the hash comes from that Install.

**We delete the daily records when the month closes.** Nightly copies of the database can hold them for up to 30 days more. The **totals** stay with no end date. A total is a number per day or per month, split by platform and app version. A second set of totals splits the same count by device language and by AI Language. Nothing in a total says who you are.

**You can turn the send off.** Open Settings, then Data, then Privacy, and turn off **Daily Check-In**. The app sends nothing after that.

## Using Formamorph AI

Formamorph AI is an optional AI service that we run. If you choose it in Settings, the app sends the text of each turn to our server, and our server passes it to **a third-party AI provider**. The text can include the world and your play so far.

**We do not keep that text.** Our server passes it on and stores no copy.

**The provider receives the text and an anonymous id.** The id stays the same across your turns, so the provider can tell that they came from one person. We do not send your username, your email address, or your network address.

**We record each call to measure use and cost:** your account, your Patreon user id or staff grant, your tier, the model, the type of prompt, the number of tokens, the token limit and the amount held for the call, the cost, the time, how long the call took, how it ended, and the version of the app that made the call. Staff can read these records. They hold no text from your play.

**We count each refused call.** When we refuse a call, we add one to a **daily total**. The total holds the reason for the refusal, your account, your Patreon user id or staff grant, your tier, and the first and last time that day. Staff can read these totals. They hold no text from your play.

**We delete these records and totals after 30 days.** If you delete your account, we remove your account from them at once. Your Patreon user id stays on them until the 30 days end.

## Linking Patreon

Linking a Patreon account is optional. If you link one, we store **your Patreon user id, your tier, your membership state, the date your paid access ends if you canceled, the date your pledge started, when we last checked it, and whether your Supporter flair is on**. Your membership state is active, canceled with access left, failed charge, ended, or free. We do not store your name, your email address, or your payment details from Patreon.

We read our Patreon member list, and Patreon notifies us when a membership changes. We use these to keep your tier current.

**We record each change of your linked tier:** your Patreon user id, the tier before and after, the date your pledge started, why it changed (Patreon, a link, or an unlink), and the time. We keep each record for 30 days. If you unlink or delete your account, the records stay until their 30 days end. They hold no account. We also keep **daily counts** of tier changes and supporters per tier, and of members by membership state, such as canceled or with a failed charge. The counts cover our whole Patreon member list, linked or not, and hold no id.

**While your flair is on, other people can see your tier and the date your pledge started**, beside your username and avatar. You can turn the flair off at any time.

## The Discord bot

Our Discord server has a help bot in the **#help** channel. **The bot is an AI.** It answers questions about Formamorph from our guide and from past answers in #help. This section covers you if you post in #help, whether or not you have a Formamorph account.

**The bot reads every message in #help**, threads included. We keep a log of those messages: your Discord user id, the text, which message it replies to, and when you sent it. If you delete a message, we delete our copies of it. If you edit one, our copy changes too. The one exception is a message outside a thread that the bot already answered.

**The bot reads images you post in #help.** It sends them to the AI provider, which writes down the text and a short description of each image. We keep that description with your message, for as long as we keep the message. We never store the image itself. The bot does not read other attachments.

**A third-party AI provider writes the replies.** Most messages in #help go to the provider, so the bot can decide whether to answer. When it answers you, the provider also receives the recent conversation, the bot's note about you, and past answers that match your question. A past answer can hold another person's message. When a conversation ends, the provider receives it again to write the note. It also receives a whole #help thread to write an answer from it.

**We store what the bot does:** its replies, which past answers and guide section each reply used, and how many replies you got in the last hour and day. For each call to the provider, we record the model, the number of tokens, and the cost. Staff can read all of these records.

**You can rate the bot's answers with the 👍 and 👎 buttons under them.** We store your Discord user id, your rating, and when you pressed. Everyone in #help sees the counts, without names. Press the same button again to take your rating back. If you press 👎 in your own thread, the bot can call the operator. Emoji reactions do not count as ratings.

**The bot keeps a short note about you.** An AI writes it after each conversation with you, and the bot reads it the next time you ask. It helps the bot remember what you already tried.

**We delete the log, the notes, the replies, the ratings, and their records after 180 days.** The exceptions are below.

**The bot saves answers from #help threads.** When a thread is marked solved, or a day after its last post, an AI reads the thread. It can write one question and one answer from it, in its own words. Messages from everyone in the thread can be used, yours too. The AI is told to leave out names. With each saved answer, we keep a list of the messages it came from, the Discord user id of each person who wrote them, and the id of the person who started the thread. We keep these for as long as the saved answer, also after the messages themselves are gone from the log. The bot can use a saved answer to help other people with the same problem.

- **An answer in use that the operator's messages helped to write** is kept with no end date.
- **Every other saved answer** goes 180 days after it was written or after the bot stopped using it, whichever is later.

**You can take your part of a saved answer back:**

- **If you delete a message it came from**, or the whole thread is deleted, we delete the saved answer and its list.
- **If you edit a message it came from**, we clear the saved text. The AI writes it again from the thread as it is then, often within a few hours. The bot does not use the new text until Formamorph's operator approves it or posts in the thread again. If nothing can be written from the thread, we delete the saved answer.
- **If you use `/forget-me`**, we delete every saved answer from a thread you started, or from a message of yours.

If the bot is offline when you delete or edit a message, it catches up when it connects again.

**A copy of each saved answer is in a private staff channel** on our Discord server. It shows the question, the answer, a link to the thread, and how many 👍 and 👎 the replies that used it got. When a saved answer is deleted or its text is cleared, the bot does the same to the copy. If Discord does not accept the change, the bot tries again each hour. Formamorph's operator approves or rejects saved answers there.

**What Formamorph's operator posts in #help is kept with no end date.** When the operator answers you outside a thread, we also keep the message it answers. The bot uses these pairs to answer the same question later. A reply from the bot outside a thread that gets a 👍 can be used the same way, but it goes after 180 days. We keep older pairs from inside threads in the same way.

**To delete what the bot stores about you, use `/forget-me` in our Discord server.** It deletes your note, your messages in the log, the bot's replies to you, their ratings, the ratings you gave, your reply counts, and the saved answers described above. It also removes your Discord user id from the threads you started, with their titles, and from other people's messages that mention you. The buttons on older posts can still show the old counts. The records of what each reply cost stay, with nothing that links them to you. It also removes your messages from the pairs above. The operator's replies stay, without your messages.

**To stop the bot from replying to you, use `/ignore-me`.** Run it again to turn replies back on. While it is on, the bot answers you only when you mention it or reply to one of its posts. It deletes its note about you and writes no new one. If you turn replies back on, it can write a note again, also from messages it logged before. Your messages in #help are still logged. They can still be used in past answers, and sent to the AI provider for that or when the bot answers someone else in the same thread. We keep your Discord user id and the time you turned it on until you turn it off. `/forget-me` does not change this setting.

## Who else handles your data

**Hetzner** hosts the server in **Helsinki, Finland**. Your data lives there.

**Cloudflare** runs the domain's DNS and the formamorph.ai website. **It receives your network address when you open the website, play there, or download the Character Mentions model.** It also stores copies of the published files and the nightly copies of our database. Requests to our server don't pass through Cloudflare.

**Amazon SES** (Amazon Web Services, in the United States) delivers verification and password-reset email. When we send one, Amazon SES receives your email address and the message. It tells us whether the mail was delivered, delayed, bounced, or reported as spam.

**Patreon** handles memberships and payments, under its own terms and privacy policy. If you link an account, Patreon tells us your Patreon user id and your membership details.

**A third-party AI provider** writes the replies for Formamorph AI. It receives what the section above describes, and only if you use Formamorph AI.

**A third-party AI provider** writes the replies of the Discord bot. It receives your messages in #help, as the Discord bot section above describes.

**An AI assistant helps staff** review bug reports and how the service runs. It receives the titles and text of bug reports, and totals about the service, such as counts per day. When a supporter ends a pledge, it also receives that supporter's Formamorph AI use in the 14 days before, such as calls, errors, and spend, under a label like "c1". It receives the same for a supporter who has canceled and still has access, under a label like "p1", with the tier and the date that access ends. It receives no account, no Patreon user id, and no username.

Except as described above, no one else receives your data. We do not sell it, and we do not use it for advertising.

## Any other AI service

Formamorph sends your play to the AI service you choose in Settings. **If you choose anything other than Formamorph AI, that text never reaches our server.** The app talks to that service directly from your device. It ships pointing at a third-party service, and you can change it to your own machine or to any other provider. What that service does with your text is between you and them.

Your worlds, saves, and settings stay in your own browser or on your own disk. They reach us only when you publish one.

## How long we keep things

- **Your account and what you published:** until you delete it.
- **Signals:** 90 days.
- **The security log:** 30 days.
- **Refused-request counts:** 30 days.
- **The address hash and browser family beside a like you gave while signed out:** 90 days. The like itself stays.
- **The kind of network beside a like:** 90 days. The like itself stays.
- **Delivery records of account mail:** 90 days.
- **Your Patreon link:** until you unlink it or delete your account.
- **Records of your tier changes:** 30 days, also after you unlink or delete your account. Daily counts with no id are kept, with no end date.
- **Records and refusal totals of Formamorph AI calls:** 30 days. We keep no text from your play.
- **Daily records of active installs:** until the month closes.
- **Totals of active installs:** kept, with no end date.
- **Totals of setup steps and offers:** kept, with no end date.
- **The Discord bot's log, notes, replies, ratings, and their records:** 180 days.
- **What the operator posts in #help, with the messages that are paired with it:** kept, with no end date. `/forget-me` removes your messages from the pairs.
- **Answers saved from #help threads, with the list of the messages they came from, who wrote them, and who started the thread:** kept with no end date while the bot uses them and the operator's messages helped to write them. Every other one goes 180 days after it was written or after the bot stopped using it, whichever is later. A deleted message or `/forget-me` removes them sooner.
- **Your `/ignore-me` setting for the Discord bot:** until you turn it off.
- **Nightly copies of the database:** up to 30 days.
- **Published files:** mirrored to Cloudflare storage for as long as the listing exists.

Deleting something removes it from the live server at once. It can survive in a nightly copy for **up to 30 days**, and then it is gone from those too.

## Deleting your account

Open your profile and choose **Delete account**. You re-enter your password, so a stolen session cannot erase you.

You choose once **whether your published worlds and comments go too**. If you keep them, they stay under a fixed **[deleted user]** name with no profile behind it. Your name is gone even where your work stays. Contest placements keep the listing's name and drop yours.

A **seven-day Grace Period** follows. Nothing is hidden during it. **Logging back in cancels the deletion**, and the app tells you that it canceled. After seven days we erase the account and everything attached to it, Signals included. You do not have to come back to finish it.

**Staff records keep your username afterwards.** The audit log keeps the entries that name you. Examples are what staff did to your account or your work, contest results, a change of your username, and the deletion itself. A report about your profile, your worlds, or your comments keeps the username it was filed with. Only staff can read these records. Erasure is not total, and this policy will not pretend otherwise.

**The security log and the refused-request counts stay until their 30 days end.** They hold no account, but staff can match the log to one by the time of a request.

**A suspended account cannot delete itself.** Ask through the in-app Feedback form instead. This stops the subject of a suspension from erasing its evidence.

## Your rights

You can read what the server holds about you from inside the app. Your profile, your listings, your comments, and your feedback threads are all yours. Write to **privacy@formamorph.ai** to ask for a copy, a correction, or anything else in this policy.

If this policy changes in a way that matters, we will ask you to read it again.
