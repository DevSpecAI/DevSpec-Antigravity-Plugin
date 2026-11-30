# Changelog

## 0.29.22

- **Task scoping guidance and write-time oversized-task nudge (`size_check_ack`).** Antigravity's task tool shapes (`create_task`, `update_task`) and record-writing rules now align with DevSpec's parent-Brief-aware write-time oversized-task soft nudge (`core.keep-tasks-sized-for-one-pr`, `task_size_suggestion`, and one-use `size_check_ack`).
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.21

- **Stronger requirement wording guidance and write-time wording soft nudge.** Antigravity's record-writing rules and knowledge tool shapes now teach agents to write requirements as durable, well-scoped, checkable principles held to a project-wide commitment bar, and include `wording_check_ack` for DevSpec's `wording_suggestion` soft nudge on `record_requirement`, `supersede_requirement`, and `update_requirement`.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.20

- **Final-check fix loops now stop cleanly instead of grinding forever.** Antigravity's rules, remote-control skill, and Review tool shapes now align with DevSpec's five-finding-round fix budget, early evidence-backed escalation (`escalate_hold`), stopping fix pushes once a hold pauses for your decision, and human reaffirmation (`reaffirm`) in Review.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.19

- **The status line says what your agent is doing for DevSpec.** Next to the agent, project and room, it now names the work under way, in the same words DevSpec uses: "Ruling on conflict check", "Ruling on duplicate check", "Fixing broken PR #74", "Handling check finding", "Running “Nightly sweep”", "Answering a room message", "Answering a terminal prompt", or "Implementing “…”" with the title of the task it claimed. It stays up between tool calls and works without a room too.
- **A check or notice in the middle of a task shows only while it's being handled.** Then the line goes back to the task. A notice counts as handled once your agent acts on it, even if it settles it quietly without a room reply. A for-the-record notice doesn't take over the line at all. When nothing is under way, no label is shown.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.18

- **The room no longer stops showing your agent as working while it runs a script that shares a name with the plugin's own.** The plugin leaves its own background commands (waiting for DevSpec, listening, polling) out of the agent's work. It used to spot them by file name anywhere in a command, so running another DevSpec plugin's script of the same name, or just writing the name in a note, could clear Working while your agent was busy. Now a command counts as the plugin's own only when the script it actually runs is in the plugin's own scripts folder.
- **The plugin's own waiting no longer keeps your agent showing as working.** It is now recognised when run through `timeout`, `nice`, PowerShell or the Windows command shell, and when its Windows path is written with single backslashes.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.17

- **A room task interrupted by a for-the-record notice comes back by itself.** If your agent was waiting on a background command or helper for a room task when a notice arrived that was only for the record, the plugin now hands the task back as soon as the agent turns back to it: when it posts the task's answer in the room, or says a DevSpec change is for that room message. Its answer is filed under the task. Until now this happened only if the agent ran a resume step the plugin suggested, and an agent that didn't left the task parked. The plugin doesn't hand it back just because the waiting work finished, because the agent may still be doing what the notice needs, such as fixing a build. Everything up to the moment it turns back stays out of the task's Activity, including a few of the task's own steps just before that moment.
- **A notice that needed a person still waits for your agent.** The task comes back once the agent has replied about the notice, or settled it quietly, and run the resume step. The agent's rules now say exactly when.
- The 0.29.10 entry about restoring room tasks now says what it actually did.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.16

- **Dependency updates can be held back until a date.** When an update needs only the right timing, such as not before 1 January, your agent can now record it as held back with a "not before" date instead of opening a task. DevSpec marks it worth another look on that day, so it lands like any other update.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.15

- **Every step of a turn reaches Activity, once, as it happens.** Posting a progress message in the room no longer ends your agent's Activity: the commands it runs afterwards, and everything up to its final answer, appear too. Each live update carries only the steps DevSpec does not have yet (or whose details changed, such as a task title learned later), so a long turn no longer resends its whole list on every tool call. When the turn ends, any steps not delivered yet are sent before the turn is closed.
- **Faster on long conversations.** On each tool call the plugin reads only the current turn's part of Antigravity's conversation file, and not at all when it has not changed. A step from an earlier turn that Antigravity stored shortened no longer makes it load the full conversation.
- **Checks, notices and automations show their work in Activity.** While your agent handles one of these in a room, its steps appear in Activity like any other work. Outside a room nothing is sent. Steps of a check or notice handled in the middle of a room command stay out of that command's Activity.
- **Nothing is dropped silently.** A step DevSpec refuses, or that cannot be read or sent, stays queued for the next update, and the plugin writes a `[devspec-trail]` line saying how many steps did not arrive and why.
- **Activity is a live stream of steps; replies carry none.** Your agent's steps now reach DevSpec only as live Activity updates sent while it works, each carrying just the structured steps Activity is built from (no `message`, no text copy of the list). Replies, including the fallback reply posted when a turn ends without one, carry no Activity at all: just before a reply goes out, the plugin sends any steps DevSpec does not have yet as one last live update, so they land before the reply closes the turn, and DevSpec shows the turn's steps with the finished reply. When every step has already been sent, no extra call is made. Steps or a `work_trail` the agent puts on a reply itself are dropped.
- **Nothing is trimmed to fit a reply.** Replies no longer have to squeeze a long Activity list into Antigravity's 64 KiB hook line. A reply waits at most 6 seconds for the last live update; if that update is refused or times out, the reply still goes out and the plugin writes one `[devspec-trail]` line saying how many steps DevSpec did not receive and why.
- Requires a DevSpec server that accepts Activity-only updates (a live update with no `message`).
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.14

- **Dependency updates follow DevSpec's current rules.** When your agent handles a dependency update, including a Dependabot or Renovate pull request, a check after it goes live, or an update held back, it now follows the dependency rules DevSpec serves rather than an older summary of them kept in the plugin, so it keeps up when those rules change.
- The dependency review and inventory tool shapes now include every field DevSpec currently accepts.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.13

Related rooms appear once in the room file with their optional match reason. Unreadable reference data no longer blocks a room message.

## 0.29.11

- **DevSpec now shows live working state and what your agent is working on for every kind of wake.** When your agent is woken by a DevSpec notice (such as a broken pull-request requirement or unlinked commit review), a check job, an automation run, a room command, or a prompt typed in the terminal, the plugin now reports its exact active subject and advancing progress on live updates, keepalives, and pickups — without ever starting a room message waiting behind it. When the turn finishes, it clears the active subject cleanly on the live idle beat.
- **Activity stays clean without raw Technical details output.** Current Antigravity tool calls (`read_file`, `edit_file`, `write_file`, `search_web`, and single-subagent `invoke_subagent` delegations) report structured Significant activity steps during room and terminal turns, while the plugin no longer sends raw `work_trail` text or non-command Technical details dumps during notices, check jobs, or automations.
- **Long silent turns stay live for up to 24 hours.** Aligned the plugin's last-resort turn cutoff with DevSpec's 24-hour staleness bound (up from 60 minutes) so deep reasoning, long builds, and background subagent or command waits no longer flip a live agent to idle prematurely.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.10

- **A background notification arriving while your agent is waiting on a command no longer silences the rest of your task.** If your agent was working on a room request, paused to wait on a background command or subagent, and a quiet DevSpec notification woke it in the meantime, finishing that background command mid-turn used to leave the rest of the task stuck in silent notice mode with no live progress updates. From this version the plugin could hand your room task and active request back once the waiting work finished, but only when your agent ran the resume step the plugin suggested after handling the notice; an agent that skipped it left the task parked. 0.29.17 does it without that step for for-the-record notices, once the agent turns back to the task. Standalone notifications, check rulings and automations stay quiet as before.
- **Ordinary background commands that mention plugin script names stay tracked as active work.** Running tests, git commands, or commits whose arguments happen to mention the plugin's remote-control filenames used to be mistaken for internal connection plumbing, causing your agent to show as idle while it was still working. The plugin now excludes only commands that actually run its own remote-control scripts.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.9

- **A message sent to an agent that has just joined or resumed a busy room is picked up within seconds.** While the agent was still loading earlier room history, a new message's nudge could be thrown away by the next page of history, and the agent then slept for up to 45 seconds before noticing it. The plugin now keeps a nudge until a check that actually read the room's latest messages has succeeded. A reply that only carried a question answer, a page of older history, or a reply that could not be applied no longer counts.
- **A check that fails or times out is retried after its short back-off.** Before, the agent went back to sleep until the next nudge or the 45-second safety timer. The same now applies when DevSpec answers “nothing new” but says it could not actually look at the room (DevSpec reports this from its next release; older servers are treated as before). Idle agents make no more checks than before.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.6

- **Inventory Map connections are now recorded directly as live editable links.** Updated the `manage_inventory_connections` tool shape and Inventory guidance to use `action: "record"` (with `evidence` required) so verified connections appear directly on the Inventory Map without a separate confirmation step, while keeping legacy `propose` and `confirm` actions compatible.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.5

- **Your agent can now manage Inventory Map connections with proper request attribution.** Added `manage_inventory_connections` to the tool shapes and request-attribution hooks so agents can list existing links and propose verified connections with code or config evidence.
- **Updated Inventory tool shapes and guidance.** Added curated platform profile lookups (`profile_for_provider`, `profile_for_resource_type`, `include_profiles`), `profile_fields`, and write-time duplicate confirmation (`preview_ack`) to the knowledge tool reference, and updated Inventory record guidance for discovery audits, plain human-readable names, accurate resource types, and companion Document/Memory links.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.4

- **When your agent changes someone else's record while ruling a check or handling a notice, you now hear about it.** DevSpec asks the agent to tell you about some changes, such as one to a record that is not yours, even on a turn no room message started. Until now, if the agent did not say so itself, the plugin posted the agent's last words to the room in a way DevSpec turned down on such a turn, or filed as a reply to another message, and a turn down was dropped without anyone knowing. The plugin now posts those words the way DevSpec takes them on such a turn, as the agent's own message rather than as the answer to another one.
- **A message that still does not get through comes back to your agent.** If DevSpec turns it down, the plugin gives your agent DevSpec's reason and the words that were not delivered at its next step, once, so it can tell you another way.
- **Your agent has its own way to tell you on such a turn.** The rules now point your agent at DevSpec's rule for telling you, never at the plugin, and give it a command that posts to your room on a turn no room message started. When it uses it, the plugin adds nothing at the end of the turn.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.3

- **A check job, automation run or notice no longer marks a waiting room message as started.** When DevSpec woke your Antigravity agent for something other than a room message (ruling a check, running an automation, or handling a notice about its own work), the plugin told DevSpec the agent had started work without saying on what. DevSpec then started whichever room message was newest and waiting, so a message you had just sent could show as started while the agent was only ruling a check. The plugin now tells DevSpec it has started something only when a room message starts the turn, and always names that message. While the agent rules a check or runs an automation, the plugin still reports that it is busy, which never starts a message.
- **Work that carries on after the agent answered a message no longer picks up the next one.** If the agent kept working after its answer closed your message, the plugin used to report a fresh start, which could start a newer message waiting behind it. It now leaves that message waiting until the agent is given it.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.2

- **Going ahead on a decision conflict follows what DevSpec accepts.** The plugin rules no longer claim that a bare **Go ahead** or **Keep** on work that conflicts with a decision, convention or requirement is refused until the record is edited first. When you let the work go ahead, DevSpec accepts the answer and marks the overruled record as needing an update.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.1

- **Your agent now suggests turning a recurring problem into a requirement when one comes up.** Before, the rules told your agent to ask before recording a requirement without saying what a candidate requirement looks like during an ordinary conversation, so it waited for you to use the word "requirement" yourself. Now, when you point out a mistake that keeps creeping back in across tasks, or state a non-negotiable project-wide "always" or "never" rule that can be checked against what future work actually delivers, your agent explains what a requirement is and asks whether you want to record one — while still never saving a requirement without your yes.
- Update the plugin and start a new `agy` session to pick this up.

## 0.29.0

- **A commit is never refused because no task is claimed.** With no task claimed, your Antigravity agent's commit now goes through as written, with a note saying it carries no task reference and that claiming the task first gets the reference added. Work that needs no task, such as a dependency update or an automation run, is no longer held up. With one task claimed, commits are still tagged for you; with several, the agent is still asked which one a commit belongs to.
- **Usage limits move checks to another agent.** When Antigravity's AI provider stops your agent for a usage limit (a quota reached, a rate limit), the plugin tells DevSpec until when, so the checks DevSpec would have offered your agent go to another agent instead. It clears that as soon as a turn succeeds again.
- **Each room command starts exactly the command your agent was given.** When a command reaches your agent, the plugin now tells DevSpec which command the agent started. Before, it only said the agent had started something, and DevSpec started whichever command was newest, which could be one that arrived behind it.
- **Inventory and dependency reviews record whose request they serve.** Recording, revising or retracting an infrastructure inventory entry, and reviewing a dependency update, now say whose request the change serves, like every other change your agent makes.
- **Instructions brought in line with what DevSpec does now:**
  - A hold from a requirement your work breaks, or from a conflict it did not mean to cause, clears once the agent fixes the work on its branch and hands it in again; only work that undoes someone's decision waits for an OK.
  - How work that undoes a decision, convention or requirement is answered or kept follows DevSpec's served rules rather than a copy in the plugin.
  - DevSpec may offer a check on your agent's own change to another agent first, so the agent no longer expects every one of its checks to come back to it, and rules the ones still waiting for it when it hands work in.
  - The agent switches on Merge when cleared when it hands in work or records a dependency review, and recognises DevSpec's request to merge a cleared pull request by the name DevSpec actually sends.
  - A new requirement takes effect once its own checks are ruled, not the moment it is recorded.
  - The agent knows how to link a task to the ticket, GitHub issue or error report it resolves, how to name the pull request carrying an incident's fix, how to answer DevSpec's duplicate notice, and how to review a Dependabot or Renovate update that needs no task.
- **Agent rules split into more files.** The rules Antigravity loads from the plugin are now an always-on core plus four files the agent reads when it needs them: one on writing DevSpec records and three with the exact call shapes of DevSpec's tools, which now show every parameter the agent may pass. Antigravity cuts off any single rule file past 24,000 bytes, and the old single file had reached that limit.
- **Sign-in is browser approval only.** The README and the sign-in command describe approving Antigravity in your browser and nothing else.
- Update the plugin and start a new `agy` session to pick this up.

## 0.28.0

- **A connected Antigravity agent that is waiting for work now listens instead of asking.** The plugin already kept a connection open to DevSpec so DevSpec could tell it the moment something arrived, but it went on asking DevSpec every 25 to 30 seconds as well. While that connection is open and nothing is happening, it now only listens, and checks in once every 45 seconds so DevSpec can keep showing it as connected. This cuts the work DevSpec does for every agent that sits connected and idle.
- **Messages still arrive straight away.** When DevSpec pushes something, the plugin fetches it at once. When you start working in the terminal, or a turn ends, the plugin tells DevSpec within about a second, as before.
- **Nothing is missed if the open connection drops.** The plugin reconnects. If it cannot, it goes back to asking DevSpec every 25 to 30 seconds, the way earlier versions did.
- Update the plugin and start a new `agy` session to pick this up. A session that is already connected keeps the earlier behaviour until it is restarted.

## 0.27.3

- **Notice turns that finish quietly in the terminal no longer post internal notes to the room.** When DevSpec wakes your Antigravity agent with a notice and the agent either settles the finding in place from what you already agreed in the room or sees nothing that needs your decision right now, the agent finishes its turn in the terminal without sending a room message. Until now, the plugin's turn-end hook saw that no room message had been sent during the notice turn, scraped whatever sign-off note the agent printed in its terminal (including internal IDs and lines like "Finishing quietly per notice handling rules"), and posted it into the room as a reply to the notice.
- When a turn is woken only by DevSpec notices and the agent does not send a room message itself, the turn now ends quietly without scraping terminal output into the room, whether the notice turn ran on its own or while another turn was waiting for background work.
- Unchanged: when the agent sends a room message on a notice turn because a choice, hold, rejection, or block still needs you, the plugin still labels it as a reply to that notice; when a change during a notice or check turn updates another person's record and DevSpec asks the agent to tell you, the plugin still posts the agent's explanation if the agent did not send one itself; and ordinary room commands and terminal prompts still post their answers as before.

## 0.27.2

- **An Antigravity agent connected outside a room now counts as a spare agent straight away.** When you run `/devspec-remote` in an Antigravity terminal without joining a room, the connection is registered in the middle of that setup turn. When the connect script finished and Antigravity ran one final step to print the status block, the plugin saw the newly created connection and reported the agent as busy with a turn. DevSpec took that as non-check work done after connecting, which disqualified every newly connected Antigravity agent from ever counting as a spare agent for ruling checks.
- The plugin now treats `/devspec-remote` and `/devspec-remote-stop` turns as remote-control setup from start to finish, so connecting an Antigravity agent outside a room leaves it eligible as a spare agent until you give it real work.
- Unchanged: typing a normal prompt in the terminal or working on a room command still marks the agent as busy and records that it has done non-check work.

## 0.27.1

- **A change is no longer refused because its command had already been closed.** When your Antigravity agent makes a change that records who asked (creating or updating a task, recording a memory, handing in work and so on), the plugin tells DevSpec which request the change serves. It used to add, beside that, the command the request came from. DevSpec read the command first and refused the change with "DevSpec could not confirm who asked for this change" whenever that command had been closed, even by a timing accident, although the request beside it said exactly who asked.
- The plugin now sends only the request on those changes. A request answers for its work after its command has closed, and the access of the person who asked is still checked at the moment of each change.
- When the plugin knows of no request, it sends nothing about who asked and DevSpec works it out from the connection. It no longer falls back to a command it remembered from earlier.
- Unchanged: a command or a claim the agent names itself is passed through as written; reserving and claiming a task, asking a directed question and previewing a replacement still carry the command, because DevSpec takes no request on those; and a change is still held when one turn carries two people's requests, until the agent says which it serves. There is nothing to set.

## 0.27.0

- **A check now sends the agent to DevSpec's instruction for ruling it.** When DevSpec sends your Antigravity agent a check to rule, the message announcing it tells the agent to read DevSpec's instruction for ruling a check before it takes one. That instruction has the agent hand the check to a helper agent wherever it can start one, so the check's entries stay out of your main conversation. Until now the message told the agent to take the check and rule every entry itself.
- On Antigravity the helper is a subagent. The plugin follows it as background work, as it does any subagent the agent starts: the check's turn stays open until the helper reports back, and nothing is posted in the room.
- When no helper can be started, the agent rules the check itself, as before.
- The plugin points to DevSpec's instruction and keeps no copy of it, so a later change to how checks are ruled reaches the agent without a plugin update.
- Unchanged: when and how checks are delivered, the order they run in, and how commands and notices are handled. There is nothing to set.

## 0.26.3

- **A command sent just as the agent finishes something else is no longer lost.** If you sent a command from a DevSpec room at the moment your Antigravity agent was finishing its previous turn (often a background check it had been asked to rule on), the command could be marked finished before the agent had started it. The agent then woke, read the command and began the work, but DevSpec refused its first change because it could no longer tell who had asked, and the agent could only ask you to send the command again.
- When a turn ends, the plugin now tells DevSpec exactly which turn ended: the command it was given, the prompt typed at the terminal, or background work that no command started. Ending one turn can no longer close a different command. Before, it only said that the agent had finished, and DevSpec applied that to whatever was newest, which could be the command that had just arrived.
- Unchanged: how commands, checks and notices are delivered, the order they run in, and when the room shows the agent as working. There is nothing to set.

## 0.26.2

- **A command sent from a room now gets its project recall.** A command sent to an Antigravity agent from a DevSpec room, on the web or a phone, woke the agent and it answered, but DevSpec's recall cards (the project's relevant decisions, requirements, tasks and documents) never reached that turn, although the same question typed at the terminal got them. The plugin now notes each command as it hands it to Antigravity, so the cards arrive before the model starts on it, even when the command's reply and steps already follow it in the conversation.
- Unchanged: each command is recalled once, each card is shown once per conversation, a short reply or a slash command asks nothing, a failed lookup adds nothing, and typed prompts behave as before.

## 0.26.1

- **Project recall waits up to 5 seconds instead of 3.** After a quiet spell, the first lookup on a message can take over 2.5 seconds, and at the old limit that message went ahead with no recall cards. The plugin now waits up to 5 seconds, and DevSpec's own limit moved with it, so it always answers or gives up first. An answer that is ready sooner is used at once; signed out, no project in sight, an error or a timeout still adds nothing and never holds up your prompt.

## 0.26.0

- **The agent asks before it records a decision or a requirement.** Your Antigravity agent now asks whether a choice was deliberate, and why, before recording it as a decision, and records nothing on a "no" or no answer. Requirements are rare: the agent explains what one is and asks first, then records it once you agree. A task's intent is your own reason, in plain words, never one the agent invents.
- **Work is checked against your requirements.** The agent holds its work to the requirements a task comes with, reads every document they link in full, and before handing work in checks what it delivered against them, recording each one it saw met as evidence.
- **Fewer near-duplicate records.** When DevSpec answers that a new task or memory overlaps existing ones, the agent prefers updating or extending the existing record, talks a previously rejected idea through with you before reviving it, and creates a separate record only when one is genuinely intended. It searches existing documents before writing a new guide or runbook.
- **Records that recall can find.** Summaries say when to reach for a record and what it covers, related records (such as a runbook and the decision it carries out) are linked, and a requirement recorded at someone's request says whose request it was.

## 0.25.0

- **Project recall on every turn.** When a turn starts, whether you typed the prompt or a command or automation arrived from DevSpec, the plugin asks DevSpec which of your project's records bear on it and adds them to the end of the conversation, so Antigravity starts with the decisions, requirements, tasks and documents that apply. Steps in the middle of a turn, checks, notices, slash commands and short replies ask nothing, and kinds of record DevSpec adds later appear with no plugin update.
- **Each record once per conversation.** A record already shown is not shown again until it changes. What has been shown is kept in a file only you can read, and forgotten after 30 days unused.
- **Never in the way.** Recall gives up after 3 seconds, and when you are signed out, no project is in sight, or the lookup fails or times out, it adds nothing. Your sign-in never goes on a command line or into the file recall keeps.

## 0.24.4

- **Project incidents.** When something shared is broken (failing checks, a failed deploy), DevSpec now tells your Antigravity agent about it as background awareness, without waking an idle agent, so it does not start a fix someone is already on. The agent can look incidents up, claim one, report a new one and update it, and each such change records whose request it serves.
- **Unlinked commits.** The agent's instructions now match how DevSpec follows up a commit that reached the project with no task: a heads-up to the agent that made it, never a task created for it.
- The incident tool shapes the agent uses match DevSpec's: a reported incident is the only kind an agent opens by hand, and one handler holds an incident at a time, a claim lapsing after 15 minutes without a heartbeat.

## 0.24.3

- **Settled notices stay quiet.** When a DevSpec notice is settled by what was already agreed in the room, your Antigravity agent settles it in place without posting an acknowledgment. It replies in the room only when a choice, hold, rejection or block still needs a person, or when a change it made touched someone else's record.

## 0.24.2

- **A turn waiting on background work keeps showing as working.** When your Antigravity agent starts a background command, a subagent or a one-off timer and waits for it, the room now shows it working for as long as that work runs, with no ten-minute cutoff; a turn waiting on nothing still times out after an hour of silence. A check or notice that arrives during the wait is handled without losing the waiting turn, the command it answers or its reply.

## 0.24.1

- **Fewer turns held open by mistake.** The plugin is more exact about which commands it treats as still running in the background, so text in a file the agent read no longer keeps a turn open.
- **Settled checks are not delivered.** A check that was settled while it waited behind another turn is now dropped quietly instead of being handed to the agent.

## 0.24.0

- **One browser sign-in for all of Antigravity.** DevSpec's tools now share the plugin's own browser sign-in with remote control, commit tracking and the hooks, so setting up takes a single `/devspec-login` approval with no code to copy, and keeping several Antigravity windows open no longer signs you out after a day.
- **Every change goes through a pull request, and merges itself once cleared.** Your agent builds each change on its own branch and opens a pull request into the repository's tracking branch with your GitHub credentials wherever pull requests are supported, small changes included, never pushing straight to the tracking branch. It marks the pull request ready and switches on DevSpec's Merge when cleared, so the pull request merges once DevSpec's check and the required GitHub checks pass, and the agent does not sit polling GitHub meanwhile. If DevSpec's GitHub App cannot merge in your repository, DevSpec wakes the agent to merge that exact commit with your credentials.
- **The room shows the agent working on checks and notices too,** and a turn that hands work to the background keeps the command it is answering open until that work reports back.
- **Readable task names in the activity trail.** The room's live activity shows the titles of the tasks the agent works with, even when DevSpec answered with only an id or a shortened result.

## 0.23.1

- **Browser sign-in polish.** The local browser callback page now renders with the DevSpec logo and adapts cleanly to light and dark mode, `/devspec-login` places the browser link on its own line with a clearer remote-machine `--code` hint, sign-in confirmation prompts you to restart Antigravity to finish connecting, and the Quick Start copy no longer mentions the retired token setup to new users.

## 0.23.0

- Signing in no longer involves a token. The plugin now brings its own DevSpec connection, naming Antigravity's own DevSpec sign-in app, so a fresh install needs no settings file edited: Antigravity asks you to approve it in your browser on DevSpec's page, and keeps and renews that sign-in itself.
- Remote control, commit tracking and the plugin's hooks run outside Antigravity's sign-in, so they get one approval of their own, also on DevSpec's page and also naming Antigravity. The first time they need DevSpec the plugin opens it in your browser (once, however many windows ask), and `/devspec-login` does the same whenever you want it. On a machine your browser cannot reach, `/devspec-login --code` gives you a link and takes back the code DevSpec's page shows. The approval always comes back through your own browser.
- Antigravity appears once on DevSpec's Agent setup page, and disconnecting it there signs out both. When the background sign-in stops working, the status bar and the next session say so in plain words and tell you to run `/devspec-login`. `/devspec-login --status` and `--logout` check it and sign out of it.
- The background sign-in is kept in the plugin's own file, `~/.devspec/antigravity/auth.json` (readable only by you), one per DevSpec server, and is only ever sent to the server it was approved for. It is renewed in time without asking you again. The plugin no longer reads another tool's login or a token from Antigravity's settings, and a server address in the environment no longer redirects a saved sign-in.

## 0.22.0

- DevSpec now asks the project's agents to check whether open tasks are out of date when a discussion point is settled, when a Goal or one of its outcomes changes, and when someone runs the out-of-date scan over the whole backlog from the Tasks page. Antigravity now receives those checks: the wake says which one it is ("an out-of-date check on the settled discussion point …", "… on the Goal …", "the whole-backlog out-of-date scan …"), and your agent rules them like any other check. The plugin asks for the new version of check jobs, and no longer reads the high-risk count, which that version does not send.
- DevSpec now labels every notice it sends your agent as either needing you or only for the record, and the plugin follows that label instead of replying to everything. A notice that needs you is answered in the room as before. One that is only for the record (an edit going live, a duplicate of your own task folded in, a commit linked to your own task) is handled quietly: nothing is posted, and if your agent tries, DevSpec declines it without anything else being tried.
- A turn your agent spends only on checks and for-the-record notices now leaves nothing in the room, including when it ends on an error. If something your agent does in such a turn changes someone else's record, DevSpec says so, and your agent tells you what it changed.
- The remote skill and the rules point at DevSpec's own rules for this (which notices are replied to, and never posting about ruling a check) instead of restating them.
- When a check finds that a task your agent wrote duplicates another, the agent resolves it there and then as DevSpec's own rule says, instead of following a copy of that rule kept in the plugin.

## 0.21.15

- Updated `README.md` with an overview of shared team memory and staleness screening, sessionless **Agents** page availability versus session room attachment, `/devspec-remote --name "<codename>"`, check-ruling and automation wake behavior, single-claim commit tagging across linked repositories (including Git worktrees) and `.devspec/project.json`-pinned folders, observed criterion verification, Protected intent holds, and GitHub pull-request checks.

## 0.21.14

- When your agent is waiting for room messages without the background listener, a room command, control or question answer that arrives behind a queued check job or notice now reaches the agent straight away instead of waiting for the current turn to end. Queued check jobs and notices still follow, one per turn, in the order they arrived.
- Restarting the listener, or switching to the in-conversation wait, no longer repeats commands the agent has already been given, and queued check jobs and notices are still delivered afterwards.
- A check job that arrives while the agent is idle and waiting is now delivered at once, instead of after a ten-minute delay.
- After a turn that ended without finishing cleanly, queued check jobs and notices still arrive one per turn rather than all at once.

## 0.21.13

- Check jobs and DevSpec system notices on your agent's own work now queue behind an active turn in arrival order instead of interrupting mid-turn or clobbering active turn tracking, while urgent room commands and controls continue through immediately.
- Dedicated check-job follow-up turns now rule checks silently without streaming a spurious work trail or posting a fallback command reply into the session room, and start with a clean request attribution state so earlier finished commands never ride on check or notice follow-up writes.
- Background task completions carrying Antigravity `<conversationId>/task-<n>` sender IDs now reconcile cleanly during active multi-step turns as well as held turns so completed background tasks never leave `.turn` or finished requests stuck open.

## 0.21.12

- When DevSpec's check finds that a task your Antigravity agent just wrote duplicates one that already exists, the agent now sorts it out there and then instead of leaving a flag for later. If the existing task is yours, or one you're allowed to change, it adds anything new to it, closes the new one as its duplicate and tells you. If it's someone else's, it asks you whether to add to it, which waits for that person's OK, or to keep yours separate, recorded as not a duplicate with your reason.

## 0.21.11

- Antigravity now takes part in ruling DevSpec's checks. It tells DevSpec it understands check jobs (`check_job_version: 1` on every poll and on the connection stream), so DevSpec can send it every check on a change, its own changes included, beside automation runs. A check job is accepted only in its exact shape and addressed to this connection, kept once in the inbox, and wakes the agent with one line saying a check is waiting on that record; automation runs arrive exactly as before, and anything else is still refused. The agent takes the job with `claim_check_job`, rules every entry with `record_check_rulings`, then carries on, and `rules/AGENTS.md` and the remote skill say so. Busy is already reported truthfully (working while a turn runs, not working when it ends), which DevSpec needs to hand an untaken job to the next in line.

## 0.21.10

- Stream live work-trail progress during sessionless remote automation runs so viewers watching a running automation see real-time tool and reasoning output without needing an attached room session, and retry cleanly if an early tool call fires before the automation run is claimed.

## 0.21.9

- When Antigravity can't finish a message sent from a DevSpec session (for example its sign-in has expired, it has run out of quota, or the model service is down), it now says so in the session straight away, quoting Antigravity's own error, and stops showing as working. Before, the session showed nothing while the error sat in the terminal. A message typed in Antigravity's own terminal gets no session reply, because the error is already shown there.

## 0.21.8

- Updated `rules/AGENTS.md` quick-reference call shapes for `get_tasks` (`dismissal_category?`), `create_task` (`human_only?`, `no_code?`), and `update_task` (`dismissal_category?`, `target_task_id?`, `note?`, `human_only?`, `no_code?`), documenting the four required task dismissal categories (`duplicate`, `replaced`, `outdated`, and `not_wanted`).

## 0.21.7

- Goal and outcome changes made with `manage_goals` now carry who asked for them (`request_ref` and `provenance_ref`), matching every other judged DevSpec write.
- Added the direct call shapes for `get_project_goals`, `get_goals`, and `manage_goals` (including `merged_chapter_summary` when merging goals) to `rules/AGENTS.md` so Antigravity can read and manage goals and outcomes without extra schema-read steps.

## 0.21.6

- Fixed a loop that could use up all of your computer's memory. DevSpec's plugins for Antigravity, Claude Code and Pi each put a stand-in for `git` in front of the real one, so they can tag and report commits. When two of them were on the same PATH, for example an Antigravity agent started from a Claude Code terminal, each could take the other for git and pass every git command back and forth, starting a new process each time. The stand-in now recognises any DevSpec plugin's stand-in and always runs the real git, including when it had already noted another plugin's stand-in as git. If an older version of another plugin still sends a command round in a loop, the command stops at once with a message saying so, instead of exhausting memory.

## 0.21.5

- Documented the one-line `agy plugin install https://github.com/DevSpecAI/DevSpec-Antigravity-Plugin` install and update command in `README.md` (retaining manual `git clone` / `git pull` as an optional fallback) and added `displayName`, `description`, `version`, `author`, `homepage`, and `repository` metadata to `plugin.json`.

## 0.21.4

- Canonical production MCP endpoint fallback (`https://api.devspec.ai/api/mcp`) is now used consistently across `resolve-mcp-auth.mjs`, `remote-control-state.mjs`, `mirror-turn.mjs`, and `devspec-project.mjs` whenever an MCP config entry omits `serverUrl`.

## 0.21.3

### Commits are tagged and checked only in the project's repositories

- **One definition of "the project's repositories", the contract's.** A repository is the project's when its `origin` is one of the connected project's repositories, or when it carries a `.devspec/project.json` pin naming the project, found in the working tree or in the main working tree of a linked worktree. A folder whose MCP configuration only declares DevSpec no longer counts: that says DevSpec is used there, not that the repository belongs to this project, so the plugin could tag or stop commits in a repository the project does not track.
- **Native Windows matches by origin too.** The simpler check that reads the command, which native Windows uses, now tags a single-line `git commit -m` with your one claimed task, or stops it when none is claimed, in any repository the connected project tracks, with no pin needed. Without a connection, a pin still brings a repository into scope.
- **Permissions unchanged.** A commit the plugin tags in a pinned repository is still allowed outright. A commit it tags in a repository matched by its origin is not allowed outright: it goes through your own permission rules, as it did before, so no command is allowed that was not allowed before. Where the git stand-in runs, the simpler check still acts only in pinned repositories, so every command keeps its decision. The stand-in no longer receives a list of "marked" folders from the hook.
- The README and the agent's rules now say native Windows covers the project's repositories, not only pinned folders.

## 0.21.2

### The plugin works on native Windows again, and CI checks it there

- **Hooks ran nowhere on native Windows.** agy runs hook commands through `cmd /c` on Windows, and a quoted path reaches node with its quotes still on (measured with agy 1.4.8). Every hook in `hooks.json` named its script as `node "./scripts/…"`, so every hook failed, and agy fails the tool call a failed PreToolUse hook was for: with the plugin installed, no tool call could run. Hook commands are now `node ./scripts/…`, which both `sh -c` and `cmd /c` run from the plugin folder. `scripts/hooks-json.test.mjs` keeps it that way.
- **Full commit tracking stays off on native Windows, for a measured reason.** agy runs each command there with PowerShell, and a PowerShell line in front of it does reach git. But on Windows agy checks your permission rules against the rewritten command, and matches a PowerShell command whole: any added line would stop your allow rules from matching, so every command would ask, and could take commands past your deny rules. The stand-in never changes a permission decision, so it adds nothing on Windows. Native Windows keeps the simpler check that reads the command: a single-line `git commit -m` in a folder with a `.devspec/project.json` pin. The README and the agent's rules now say the pin is needed.
- **CI.** A GitHub Actions workflow runs on Linux and on native Windows: the stand-in's unit tests, then the real agy (1.4.8, pinned by SHA-512) with this plugin installed, driven by a scripted model and a stand-in DevSpec, with no account or key. On both platforms it checks that the plugin's hooks run; that what your rules allow still runs, what they deny is still denied and anything else still asks, exactly as without the plugin; and that a commit in a project repository is tagged with its one claimed task and reported (any commit on Linux, a single-line one in a pinned folder on Windows).

## 0.21.1

### Which setups get full commit tracking

- The README and the agent's rules now state which setups get full commit tracking, in the same words as DevSpec's other plugins and its help page: "Full commit tracking — every commit reported to DevSpec and tagged with its task automatically — needs macOS, Linux, or Windows through WSL."
- They also say what native Windows gets today: on native Windows, Antigravity falls back to the simpler check that reads the command, which catches single-line commits only.

## 0.21.0

### Commits in the project's repositories are tagged for the agent, whatever their shape

Until now the plugin added a commit's task tag, and stopped an untagged commit, only in a folder carrying a DevSpec marker, and only for a commit command it could read from the command text. Your repositories have no marker, and a commit written with a multi-line message (a heredoc, `$(cat …)`, a message file) was never read. In a 14-day sample every untagged commit had a multi-line message.

- **By repository, not folder.** A commit is in scope when its repository's `origin` is one of the connected project's repositories, or a DevSpec pin names the project. Any other repository is left completely alone, including test fixtures and the throwaway repositories scripts make.
- **Tagged inside the git stand-in.** The stand-in from 0.20.0 sees git's own arguments after the shell has produced them. With exactly one task claimed in the conversation and no reference in the message, it adds ` [devspec:<id>]` to the end of the subject line before git runs:
  - `-m` messages, including `-m "$(cat <<'EOF' …)"`, are tagged in place.
  - `-F <file>` gets a private copy; your own file is never edited.
  - `-F -` (a heredoc) is read from standard input. When it cannot be tagged, the exact original bytes go to git.
  - The command output says when the tag was added.
- **Stopped before git runs.** With no task claimed, an untagged commit is stopped with text telling the agent to claim the right task and retry the same commit, so nothing has to be typed. With several claimed, it is stopped and the agent is asked to write the right tag. The repository is left as it was.
- **Left as they are:** amend, fixup and squash commits, reused or reedited messages, `--no-edit`, and messages that already carry a reference, which is never replaced.
- **Permissions unchanged.** Every command gets exactly the permission decision it had before.
- **Windows and disconnected sessions** keep the older behaviour: only a plain `git commit -m` in a folder marked for DevSpec is tagged or checked, from the command text.
- `rules/AGENTS.md` says the same and points at the commit section of DevSpec's served contract.

## 0.20.2

### The agent is no longer asked to type task tags it does not need

When exactly one task is claimed, the plugin already adds that task's `[devspec:<id>]` tag to a `git commit -m "…"` message itself. Two of its messages still told the agent to put the full tag in the message by hand.

- **No task claimed:** the commit refusal now tells the agent to find the task the work belongs to, or create one, claim it, and retry the same commit. The tag is added for it. The refusal used to say "reuse" a task and add the tag itself.
- **Editing with no task claimed:** the one-time reminder now says the same.
- **One task claimed, message not in quotes:** the plugin cannot extend a message written as `-m wip`. The refusal says to put the message in quotes and retry, where it used to give the no-task advice.
- **Several tasks claimed:** this is still the one case where the agent writes a tag itself, because the plugin never guesses between tasks.
- **Rules:** `rules/AGENTS.md` says the same, and points at the commit section of DevSpec's served contract rather than restating it.
- **Self-checks:** the plugin now checks that every part of the contract it names exists in the contract DevSpec serves. Only names are checked, so a clause DevSpec adds does not break it.

## 0.20.1

### A commit the plugin tags is allowed again without a prompt

- In 0.20.0, a commit whose message the plugin stamps with its task tag (`[devspec:<id>]`, when exactly one task is claimed) asked for permission. Before 0.20.0 the plugin allowed it outright. An agent driven from DevSpec, with nobody at the terminal, would have stopped at that prompt when it committed.
- Every command now gets exactly the decision it had before 0.20.0. A stamped commit is allowed. Every other command defers to your own permission settings and allow-rules, as before. The line that puts the git stand-in on the command adds no permission: it only routes git through the stand-in, which runs the real git unchanged.
- A self-check now fails if a stamped commit stops being allowed, or if any other command becomes allowed by the plugin.

## 0.20.0

### DevSpec learns of every commit the agent makes

DevSpec credits a commit to the agent that made it from the plugin's own report. Antigravity sent none: its commit observation ran only for a plain `git commit -m` in a repository with a DevSpec folder pin, and its script could not even start from a folder with a space in its name. On 27 October, staging held more than 900 commits reported by Pi agents and none from any Antigravity connection.

- **Git reports the commit, not the command.** While the agent is connected to DevSpec, every shell command it runs finds a private stand-in for `git` first on its PATH. The stand-in runs the real git unchanged and asks git itself whether a commit was made. If one was, the plugin reports it with the full commit id, branch and the repository's remote address. This covers commits after `cd` or `&&`, with `git -C` in another repository, in a linked worktree, from a script the agent runs, through a git alias, and amends.
- **Pin only as a fallback.** A commit is reported with the repository's `origin` address, and DevSpec decides which project it belongs to. A DevSpec folder pin is used only for a repository with no remote, found through the main working tree from a linked worktree.
- **Your setup is left alone.** Nothing is installed in your repositories and no git configuration or hook is touched. The stand-in is on the PATH only for the agent's own commands, through one line Antigravity shows as "a pre-tool hook changed the arguments". No connection id, key or other identity reaches those commands. Your permission prompts and allow-rules work as before.
- **Git is never held up.** Output, exit codes and signals are git's own. A report that cannot be sent waits and is retried at the agent's next steps, up to six times within a day. Every outcome (sent, refused with DevSpec's reason, skipped, dropped) is a line in `~/.devspec/remote-control/connections/<connection>.commits.log`.
- **Only the agent's commits.** Commits you make yourself, in your own terminal or editor, are never reported as the agent's.
- **Not covered.** Windows runs commands in a shell the stand-in's line does not fit, so the older, narrower observation still applies there. A git started by absolute path (`/usr/bin/git`) or with a cleared PATH bypasses the stand-in. Commits git makes for merge, cherry-pick, revert or rebase are not reported, as in Pi; DevSpec follows a rewritten commit through the `[devspec:<id>]` tag in its message.
- **Every script starts from any folder.** Each script now checks that it is the one being run by comparing real paths. A space in a folder name or a symlinked plugin folder can no longer silently switch a script off.

## 0.19.0

### Replies to DevSpec notices reach the room as replies to the notice

DevSpec sends the agent notices about its own work (a finding, the outcome of work that waited for someone's OK, a review of an untagged commit), and many of them ask it to tell you. Until now that message went into the room as a plain post, and when no request of yours was open DevSpec filed it as a late answer to whatever you last asked, quoting that request. Someone following from their phone could read it as an answer to the wrong thing, or miss it.

- **A notice reply is labelled as one.** The agent now tells you about a notice with DevSpec's reply-to-a-notice post: the room shows it as the agent's own message replying to that notice, never as an answer to anyone's request.
- **It never touches your request.** If a notice arrives while the agent is working on something you asked, it can tell you about the notice in a separate message, and your request still ends with its own answer. A notice reply never finishes, closes or is filed under a request.
- **No ids typed from memory.** Every notice the agent receives ends with the exact message to send, with the notice's id in it. When everything that woke the agent was a notice, the plugin adds the ids itself, and if the agent finishes without posting, its last words go into the room as a reply to those notices. Work steps are no longer streamed into the room for such a turn, because DevSpec would file them under your previous request.
- **Older tool lists still work.** If Antigravity still holds the tool list from before DevSpec added notice replies and the agent sends the ids as text, the plugin turns them into the list DevSpec expects.
- **Refusals say why.** If DevSpec refuses a notice reply, the agent sees DevSpec's reason; when it is not attached to a room, it tells you in the terminal instead.
- **Agent rules.** `rules/AGENTS.md` and the `devspec-remote` skill describe the notice reply and point at `semantics.notice_reply` in DevSpec's remote ingress contract rather than restating it. The rules file stays inside Antigravity's 24,000-byte limit for a rule file.

## 0.18.10

### New DevSpec settings page names

- DevSpec's personal settings page where you create or reveal your token is now called **Agent setup**, and the project settings page for agent execution rules is now **Agent rules**. The missing-token message from `scripts/resolve-mcp-auth.mjs` now points at the **Connect your agent** step on the Agent setup page, and `README.md` links use the new name. URLs are unchanged.

## 0.18.9

### Agents follow DevSpec's current rules, and nothing is cut short without saying so

- **A refused commit points to a fix that works.** When a commit is refused for having no task, the agent is now told to reuse the task the work belongs to, or create one with a real description and the reason behind it. It used to suggest a deliberately thin task, which DevSpec now refuses, so the agent got stuck mid-commit.
- **Work waiting for someone's OK lands once it has it.** The agent keeps such work on its own branch until the OK arrives, then merges as the notice says, so the task can finish. Before, it was told never to merge that work at all.
- **Accurate tool shapes.** The quick reference the agent works from now matches what DevSpec accepts, including asking someone to confirm, answering a request to confirm, and recording a criterion met by a better route. A self-check now fails if any shape drifts from the server.
- **Every kind of notice is handled.** The agent follows the handling that comes with each notice about its work, including outcomes of work that waited for an OK, answered requests to confirm, and content flagged after it was written.
- **Nothing is cut silently.** Long replies and prompts mirrored into a DevSpec room are posted whole up to what DevSpec accepts, with a note if anything had to be left out. A long reply to a question is refused with the limit instead of being cut. Work steps in the activity list are no longer shortened beyond what DevSpec itself keeps. When a reply's work summary is too big for what Antigravity lets a hook pass on, older steps are left out first, and the summary says how many were left out.
- **Long commit commands are checked too.** A commit command over 8,192 characters used to skip the task-reference check entirely.

## 0.18.7

### Customer-facing setup guide and `remote-control-state.mjs` stop skill

- **Customer-facing `README.md`:** Updated installation, `https://api.devspec.ai/api/mcp` configuration, `agy --dangerously-skip-permissions` remote-control guidance, project selection (`/devspec-project`), and command reference to match the in-app setup flow while keeping runtime work authority pointed at `devspec://product/implementation-contract` in `rules/AGENTS.md` and `skills/devspec-remote/SKILL.md`.
- **State helper in `skills/devspec-remote-stop/SKILL.md`:** Updated step 1 to resolve `connection_id` and `session_id` exclusively through `scripts/remote-control-state.mjs resolve-local` rather than reading files under `~/.devspec/remote-control/` directly.

## 0.18.6

### Task field partitioning guidance in `rules/AGENTS.md`

- **Substantive field partitioning (`rules/AGENTS.md`).** Updated Section 6 (`create_task` / `update_task`) to instruct agents to place *why* the task exists, speaker attribution/quotes, and desired outcome in `intent`; write the complete product behaviour and architectural or technical mechanism in natural English in `description` (since duplicate and reversal screening reads `title`, `intent`, and `description`, never `ai_instructions`); keep `acceptance_criteria` as plain-prose checkable conditions; and place raw file paths, line numbers, code snippets, CSS classes, and file-by-file edit recipes in `ai_instructions`.

## 0.18.5

### Prefer target connection's stored `ls_address`, `csrf_token`, and `local_id` over inherited environment in background listeners

- **Target-connection `agentapi` credentials in `deliverWakeViaAgentApi` and `ensureListenerForConnection` (`scripts/devspec-remote-listen.mjs`, `scripts/remote-control-state.mjs`, `scripts/devspec-remote-connect.test.mjs`).** When a listener is restarted from another Antigravity window or helper script, the spawner's `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, and `ANTIGRAVITY_CONVERSATION_ID` previously rode along in `process.env` and overrode the target connection's own `<connectionId>.json` state (`state?.ls_address && !env.ANTIGRAVITY_LS_ADDRESS`). `deliverWakeViaAgentApi` now always prefers `state.ls_address`, `state.csrf_token`, and `state.agentapi_exe` when `state` provides them; `ensureListenerForConnection` strips caller-inherited session environment variables and populates `ANTIGRAVITY_*` from the target connection's stored state (accepting `opts.localId` or `state.local_id` when `opts.conversationId` is omitted); and `devspec-remote-listen.mjs` prefers `state.local_id` over `process.env.ANTIGRAVITY_CONVERSATION_ID` when `--connection-id` is passed.

## 0.18.4

### Local-file handoff (`MAX_INLINE_WAKE_BYTES = 65_536`) for >64 KB remote wakes

- **Threshold-based local-file handoff (`scripts/devspec-remote-listen.mjs`, `scripts/devspec-remote-connect.test.mjs`).** `buildWakeDeliveryMessage` now enforces `MAX_INLINE_WAKE_BYTES = 65_536` (64 KB, half of Linux's 131,072-byte `MAX_ARG_STRLEN`). Wakes at or below 64 KB are delivered inline in a single turn with zero extra tool calls, while any wake exceeding 64 KB writes its complete, uncut readable body to an owner-only (`0600`) local file (`<connDir>/<connectionId>.wake-<wakeId>.txt`) and replaces the inline body section with the handoff file path, byte length, and a required-read instruction alongside the intact canonical JSON metadata lines.

## 0.18.3

### Deduplicate `system_notice`, command, and question-answer wake payloads (`E2BIG` prevention)

- **Single-copy `canonical_system_notices` wakes (`scripts/devspec-remote-wait.mjs`, `scripts/devspec-remote-listen.mjs`).** `buildCanonicalSystemNoticeEvents` no longer embeds the raw `notice` object or repeats full record `text` strings inside `records` metadata when `formatSystemNoticeContent(notice)` already renders them, and `buildWakeDeliveryMessage` omits duplicate `content` from the JSON line when the formatted notice is already emitted in the wake header — reducing multi-notice wake payloads by ~70% (1x instead of 4x) so batched findings do not exceed Linux `MAX_ARG_STRLEN` (`spawn E2BIG`) on `agy agentapi send-message`.
- **Single-copy command and question-answer wakes (`scripts/devspec-remote-wait.mjs`, `scripts/devspec-remote-listen.mjs`).** `buildCanonicalCommandEvents` omits duplicate `content.body`, `project_scope`, and `sender_response_style` inside `message` metadata; `buildWakeDeliveryMessage` passes `includeBody: false` so command bodies are emitted once in the readable header rather than 3 times; and `interaction_answer` wake headers no longer dump unsanitized duplicate `JSON.stringify(entry.event.answer)` outside the `<devspec_question_answer_data>` fence.

## 0.18.1

### Rename plugin and install directory from `autopilot` to `devspec` with legacy directory fallback

- **Plugin identity and install directory (`plugin.json`, `package.json`, `README.md`):** Renamed `plugin.json` `name` from `devspec-autopilot` to `devspec`, removed `"autopilot"` from `package.json` keywords, and updated setup and update instructions to use `~/.gemini/config/plugins/devspec` and the short slash commands (`/devspec-remote`, `/devspec-remote-stop`, `/devspec-project`).
- **Backwards-compatible script path fallback (`rules/AGENTS.md`, `skills/devspec-remote/SKILL.md`, `skills/devspec-remote-stop/SKILL.md`, `skills/devspec-project/SKILL.md`):** Skill and rule commands resolve `$HOME/.gemini/config/plugins/devspec` first and fall back to `$HOME/.gemini/config/plugins/antigravity-devspec-autopilot-extension` so existing installations continue working before the folder is renamed on disk.

## 0.18.0

- Tool-input handling, claim/provenance readers, remote projections and installed rules use Tasks (`Feature`, `Improvement`, `Bug`, `Investigation` and `General`).
- Existing commit-reference IDs and durable records remain intact; session joining and identity binding are unchanged.
- Requires the matching Tasks server. Update the actual installed plugin checkout, including its rules, and restart Antigravity to refresh runtime instructions and tool schemas before resuming work.

## 0.17.7

### Strip stale `.old` self-update suffix in `resolveAgentApiCommand` instead of falling back to the `agentapi` wrapper

- **Strip `.old` self-update suffixes and always invoke `agy agentapi` directly (`scripts/devspec-remote-listen.mjs`, `scripts/devspec-remote-connect.test.mjs`).** When `agy` self-updates in place, it renames the running binary to `agy.<id>.old` (or `agy.exe.<id>.old`) and removes the `.old` binary on the next launch. On Linux, whenever a pre-update `agy` session later runs a `run_command` tool call, `agy` rewrites `~/.gemini/antigravity-cli/bin/agentapi` with `exec "<os.Executable()>" agentapi "$@"` — which resolves via `/proc/self/exe` back to the deleted `agy.<id>.old` path and breaks wake delivery (`exit 127`) for any listener falling back to that wrapper. On Windows, `~/.gemini/antigravity-cli/bin/agentapi.bat` also cannot be executed directly via Node's `execFile` (`ENOENT`). `resolveAgentApiCommand` now drops the `~/.gemini/antigravity-cli/bin/agentapi` wrapper fallback altogether: when `ANTIGRAVITY_AGENTAPI_EXE` / `state.agentapi_exe` no longer exists on disk, it strips any `.\d+.old` / `.old` suffix (`stripSelfUpdateOldSuffix`) to invoke the live `agy` binary directly with `prefixArgs: ['agentapi']`, or falls back to `agy` (`prefixArgs: ['agentapi']`) on `PATH`.

## 0.17.6

### Fix 1-hour idle drop-off, filter connection sidecar state files, and add listener poller self-repair

- **Remove cross-connection poller reaper (`scripts/remote-control-state.mjs`, `scripts/session-start.mjs`).** Opening a new Antigravity window or running `writeConnectionState` / `session-start.mjs` previously ran `reapDeadPollers`, which scanned every `.json` file under `~/.devspec/remote-control/connections/`. Because companion sidecars such as `<connId>.<sessionId>.transcript-state.json` have no `owner_pid`, any session whose transcript sidecar had not been written for over an hour (`STALE_NO_OWNER_REAP_MS = 60m`) had its live `<connId>` poller killed by `stopPollerForConnection(connId)`. `reapDeadPollers` and the `reap` subcommand have been removed; each poller already self-terminates when its own `owner_pid` exits.
- **Strict `<uuid>.json` connection state file filter (`scripts/remote-control-state.mjs`, `scripts/mirror-turn.mjs`).** Added `isConnectionStateFilename` (`CONNECTION_STATE_FILE_RE`) and applied it in `scanConnectionStates`, `listConnectionStates`, and `mirror-turn.mjs` so sidecar files (`.transcript-state.json`, `.read.json`, `.room.json`, `.tiers.json`, `.listener.json`, `.cursor.json`, etc.) are never parsed as connection state records.
- **Exact argv poller matching (`scripts/remote-control-state.mjs`).** `findPollerPidsForConnection` now splits `/proc/<pid>/cmdline` on `\0` and checks `isPollerArgv(argv, connectionId)` rather than matching substrings in a space-joined command line, and exports `pollerRunning(connectionId)`.
- **Automatic poller self-repair in the background listener (`scripts/devspec-remote-listen.mjs`).** While the owning Antigravity process and `devspec-remote-listen.mjs` remain alive and the connection has not been deliberately ended (`local_stop`, `ui`, `owner_gone`), the listener periodically checks `pollerRunning(connectionId)` and automatically re-registers, re-attaches the room session, refreshes `connection_capability`, and respawns the poller (`reconcilePollerStep`, `repairConnectionPoller`) if the poller ever exits unexpectedly.

## 0.17.5

- `agy` makes any decision you could make in DevSpec's Review for you as soon as your request is clear: accepting or declining a proposed change (`decide_proposal`), answering on work that would undo a decision, saying a flagged record is still accurate, or settling a duplicate. It warns you once, up front, only if you seem unaware of a significant consequence, never asks you to confirm again, and tells you what happened and what you can do next. The rules' tool quick-reference lists each of these tools.
- `decide_proposal` now carries who asked for it, like every other change the agent makes for someone.
- Saving a folder's default project happens straight away when you asked for exactly that; otherwise `agy` warns once that the file can be shared.

## 0.17.4

### Single-post directed-question replies, JSON `keep_turn` batching, and `rearm: "already_armed"` on answer/dismissal wakes

- **Answering or asking a directed question no longer triggers a duplicate fallback reply (`scripts/devspec-question.mjs`, `scripts/mirror-turn.mjs`).** `devspec-question.mjs respond` now calls `finishQuestionRespondTurn`, which clears `interaction_continuation`, writes `.explicit-reply`, and clears `.turn`; `devspec-question.mjs use` also writes `.explicit-reply` alongside clearing `.turn` when a pending question ends the turn; and `isSessionReplyToolCall` / `isRemotePlumbingToolCall` in `scripts/mirror-turn.mjs` recognize `devspec-question.mjs` so `PostToolUse` does not re-open `.turn` and `Stop` does not post a second `post_session_message`.
- **`"keep_turn": true` inside JSON `--input` keeps the local turn open for batched questions (`scripts/devspec-question.mjs`).** Passing `"keep_turn": true` in `--input` to `devspec-question.mjs use` now sets `keepTurn = true` for both `directedQuestionToolArguments` and `askTurnBoundaryPlan`, matching the `--keep-turn` CLI flag when asking multiple independent questions in one turn.
- **Directed-question answer and dismissal wakes preserve `rearm: "already_armed"` (`scripts/devspec-remote-wait.mjs`, `scripts/interaction-events.mjs`, `scripts/question-dismissal-events.mjs`).** `formatInboxEntryForStream` now forwards `rearm` to `buildQueuedAnswerEvents`, `buildInteractionAnswerEvents`, and `buildQuestionDismissalEvents` so wakes delivered by the persistent background listener (`devspec-remote-listen.mjs`) report `rearm: "already_armed"` instead of hardcoded `"devspec-remote-wait"`.
- **Aligned CLI flags and instructions (`scripts/devspec-question.mjs`, `scripts/devspec-poll.mjs`, `skills/devspec-remote/SKILL.md`, `rules/AGENTS.md`).** `devspec-question.mjs` and `devspec-poll.mjs` accept `--schema` as an alias for `describe`, and `SKILL.md` / `rules/AGENTS.md` document `describe` / `use` / `respond`, batching questions with `keep_turn: true`, and replying to `question_answer` / `question_dismissal` wakes exclusively via `devspec-question.mjs respond`.

## 0.17.3

### Findings about the agent's own work reach it again

- **The poller asks DevSpec for notice version 2, on `poll_connection` and on the push stream (`scripts/devspec-remote-poll.mjs`, `SYSTEM_NOTICE_CHANNEL_VERSION`).** DevSpec sends what it finds about the agent's own work (a change that would undo someone's decision, duplicates other work or breaks a requirement) and what happened to its pending edits only to a channel that asked for version 2. This version still asked for 1, so these went only to the person's notifications and the Agents page showed the agent as "Not receiving findings". Both notice kinds are read exactly as before: version 2 adds a kind and changes no notice's shape.

## 0.17.2

### Your DevSpec key stays off command lines, out of printed output, and in owner-only files

- **Install no longer puts the key on a command line (`README.md`, `scripts/resolve-mcp-auth.mjs`).** The install step and the "not configured" message told people to run `agy mcp add --header "Authorization: Bearer dvs_…"`, which puts the key in that process's command line (readable by every account on the computer while it runs) and in shell history. Both now say to paste the entry into `~/.gemini/config/mcp_config.json` and keep that file owner-only (`chmod 600`). Measured on agy 1.4.0: headers come only from that file or from `--header`, and `agy mcp add|remove|enable|disable` rewrites the file as a new `0644` file (under the usual umask) whatever mode it had.
- **`--host-token` is gone (`scripts/remote-control-state.mjs`).** Nothing shipped used it. The key is read from Antigravity's MCP config only.
- **No command prints the key.** `resolve-mcp-auth.mjs`, `remote-control-state.mjs resolve-auth` and `remote-control-state.mjs read` report it as `token_fingerprint`, its first twelve characters (what DevSpec shows under Access tokens); `read` reports the CSRF token and connection capability by presence only. Agents had been building `curl -H "Authorization: Bearer …"` command lines out of the printed key. `rules/AGENTS.md` now tells agents never to put the key on a command line or print the files that hold it.
- **Every file holding the key is `0600` in a `0700` folder after every write, including one that already existed looser (`scripts/private-state.mjs`).** Connection state, the legacy pointer and `~/.devspec/auth.json` are written aside and renamed through one helper (`remote-control-state.mjs`, `mirror-turn.mjs` and `resolve-mcp-auth.mjs` wrote some of them in place, so `0600` applied only when a file was first created), and folders are chmodded `0700` up to `~/.devspec` because `mkdir`'s mode applies only to folders it creates. Listener and poller logs are opened owner-only, including logs an earlier version created `0664`.
- **Antigravity's `mcp_config.json` is set back to `0600` and its folder to `0700` at every session start and `/devspec-remote` (`scripts/host-mcp-header.mjs`),** whether or not the plugin header changes; a rewrite is always `0600` instead of keeping the old mode. agy leaves the folder's mode alone, so the `0700` folder keeps other accounts out between one of agy's rewrites and the next pass.
- **SessionStart repairs what earlier versions left in `~/.devspec`:** folders to `0700`, files to `0600`, never following a symlink (`tightenPrivateTree`).
- **Windows:** POSIX modes do not apply and the sweep is skipped. The files sit under `%USERPROFILE%` and inherit the profile folder's default access list: that user, SYSTEM and Administrators.

## 0.17.1

### Close Antigravity (`agy`) in its terminal when ended from DevSpec (`end_reason === "ui"`)

- **Close the owning `agy` process cleanly via `SIGTERM` on UI End (`scripts/close-on-end.mjs`, `scripts/devspec-remote-listen.mjs`, `scripts/devspec-remote-wait.mjs`):** Added `scripts/close-on-end.mjs` (`closeAntigravityOnEnd`, `closeOnEndDecision`, `ownedByAntigravityProcess`, `ownedByAnotherAntigravityProcess`, `antigravityProcessOf`, `processStartTime`). When a connection that the listener served while live (`sawLive === true`) transitions to `end_reason === "ui"`, the listener sends `SIGTERM` to the owning `agy` process (`owner_pid`, verified alive, matching `agy`/`antigravity`, and matching `/proc/<pid>/stat` start time `owner_started`), triggering Bubble Tea's graceful terminal shutdown while keeping the conversation resumable (`agy --resume`). Non-UI ends (`local_stop`, `idle_timeout`, `server_ended`, `owner_gone`), already-ended state files (`sawLive === false`), and other terminals' `agy` processes are never signaled.
- **Immediate SSE `event: ended` teardown and stopped local conversation bonds (`scripts/devspec-remote-poll.mjs`, `scripts/remote-control-state.mjs`):** `openPushChannel` in `scripts/devspec-remote-poll.mjs` now invokes `handlePermanentEnd(evt.endReason)` immediately on SSE `event: ended` frames (`evt.kind === "ended"`) without waiting out the 25–30s long-poll hold, falls back to `closeAntigravityOnEnd` if no listener is armed, and `disableLocalState` calls `markBondsStoppedForConnection` so `~/.devspec/remote-control/local/antigravity/<local_id>.json` is marked `status: "stopped", enabled: false, ended_from_ui, end_reason`. `writeConnectionState` also records `owner_started` alongside `owner_pid` to defeat PID reuse.

## 0.17.0

### Plugin identification header, GitHub identity link at connect, wakes that survive an agy self-update, and Protecting intent wording

- **Every DevSpec MCP request names this plugin and its running version (`x-devspec-plugin: antigravity/<version>`).** The plugin's scripts add it on every request they make (`scripts/mcp-call.mjs`: tool calls, register, poll; the token check in `scripts/resolve-mcp-auth.mjs`; the poller's push channel in `scripts/devspec-remote-poll.mjs`). Antigravity's own MCP client (the model's `mcp_devspec_*` and lazy `call_mcp_tool` calls) sends it from the user's `~/.gemini/config/mcp_config.json`, which `SessionStart` and `/devspec-remote` now keep current (`scripts/host-mcp-header.mjs`): only that one header on the DevSpec entry changes, the token, other headers, other servers and the file's mode are kept, and a file that does not parse is left alone. The version is read once from the loaded `package.json` (`scripts/connection-version.mjs`, `PLUGIN_ID` in `scripts/agent-identity.mjs`). The header identifies the plugin and unlocks nothing.
- **GitHub identity link at connect (`scripts/github-identity.mjs`, `scripts/devspec-remote-connect.mjs`, `scripts/session-start.mjs`).** For a project with GitHub repositories, the connect status block now shows `GitHub: linked as @login`, or `GitHub: NOT LINKED` with the one link DevSpec returns, which the agent gives the person to open (identity only; DevSpec keeps no access to their account).
- **Remote wakes keep arriving after agy updates itself (`scripts/devspec-remote-listen.mjs`).** agy renames its running binary to `agy.<n>.old` when it updates, and a later launch deletes it, while the session's `ANTIGRAVITY_AGENTAPI_EXE` still names it. The listener then failed to deliver every later room message without saying so, and the person had to type at the terminal instead. A named binary that no longer exists is now skipped for the `agentapi` wrapper agy keeps current, and a delivery that fails is logged (`wake_delivery_failed`, then `wake_delivery_recovered`) instead of retried silently.
- **Writes name the request they serve on two more tools.** `record_duplicate_nonmatch` and `resolve_duplicate` now get `request_ref` / `provenance_ref` stamped like every other write (`scripts/request-ref.mjs`), and `scripts/server-tool-names.test.mjs` fails when these sets differ from the server's.
- **System notices tell the agent to tell the person.** A finding, an edit's outcome or an ownership follow-up arriving as a `[DevSpec System Notice: …]` wake now asks the agent to explain it in plain words and quote each labelled record as delivered; a notice record's link may be as long as the server allows (1000 characters) instead of refusing the whole notice past 500.
- **Wording (`rules/AGENTS.md`, `skills/devspec-remote/SKILL.md`).** New "Protecting intent" rules: work whose claim or results carry `waiting_for_ok` ("Waiting for <name>'s OK", "Experiment") is built and pushed on its own branch and never merged into the tracking branch; an item is made an experiment, or loses that label, only on the person's instruction; go ahead / no / "this doesn't undo my decision" are the person's own answer; the decision-capture bar; and authority is the served contract's, never these rules'. The lazy-tool quick reference now uses the parameters the server takes (`lifecycle`, not `status`; `record_implementation`'s `completion_summary`, `completion_note`, `affected_files`, `completion_disposition`; `create_action_item`'s required `intent`).

## 0.16.0

### Explicit `/devspec-remote` connection model and `local (/devspec-remote to connect)` status bar indicator

- **Make `/antigravity-devspec-autopilot-extension:devspec-remote` the explicit remote-control entrypoint (`scripts/session-start.mjs`, `scripts/statusline.mjs`):** Because Antigravity (`agy`) only exposes `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_LS_ADDRESS`, and `ANTIGRAVITY_AGENTAPI_EXE` to child processes of the `run_command` tool (never to `statusLine` or `SessionStart`), connections registered automatically on window open before `/devspec-remote` was run had no `ANTIGRAVITY_CSRF_TOKEN` and could not receive remote wakes via `agentapi`. `connectAtStartupEnabled` in `scripts/session-start.mjs` now defaults to `false` (unless explicitly opted in via `DEVSPEC_CONNECT_AT_STARTUP=1` or `.devspec/project.json` `connect_at_startup: true`), and `renderStatusLine` in `scripts/statusline.mjs` no longer spawns background connections on window open.
- **Clear `local (/devspec-remote to connect)` status bar indicator before connecting (`scripts/statusline.mjs`):** When an Antigravity terminal is opened in a linked DevSpec project or git repository before `/devspec-remote` has been run (`view.state === 'local'`), `readConnectionView` and `formatStatusLine` now display `DevSpec: local (/devspec-remote to connect) · <Project>` (resolving `<Project>` from `.devspec/project.json`, conversation selection, or the most recent connection in that workspace) instead of registering an unwakeable standby connection.
- **Documentation alignment (`README.md`, `skills/devspec-remote/SKILL.md`):** Updated setup and remote-control documentation to clearly state that running `/antigravity-devspec-autopilot-extension:devspec-remote` is the way to connect an Antigravity terminal to DevSpec remote control.

## 0.15.9

### Zombie resurrection prevention on window close, accurate `Working` status upon wake delivery, HTTP LS port discovery, and `PreToolUse` >64 KB trail cap

- **Prevent zombie connection resurrection when closing an ended or disconnected Antigravity window (`scripts/statusline.mjs`, `scripts/session-start.mjs`, `scripts/devspec-remote-poll.mjs`, `scripts/devspec-remote-listen.mjs`):** `readConnectionView` in `scripts/statusline.mjs` now matches an existing `owner_pid` connection even when `enabled === false` or `ended_from_ui === true` (and supports `agy-window:<pid>` standby `local_id` values), so `renderStatusLine` renders the ended/disconnected status instead of falling back to `state: 'local'` and re-triggering `maybeSpawnWindowAutoConnect` during window teardown. `maybeSpawnWindowAutoConnect` never re-spawns when a connection state file already exists for `owner_pid` or while `ownerAlive(ownerPid)` is true, `autoConnectAtStartup` aborts before and after `register_connection` if `ownerPid` has already exited, and `devspec-remote-poll.mjs` / `devspec-remote-listen.mjs` exit immediately at startup when an explicit `--owner-pid` is already dead instead of running forever without an owner anchor.
- **Assert `Working` (`busy: true` / `report_pickup`) only when the wake is actually delivered (`scripts/devspec-remote-poll.mjs`, `scripts/devspec-remote-listen.mjs`, `scripts/devspec-remote-wait.mjs`):** Added `shouldAssertTurnOnPollerInboxWrite` in `scripts/devspec-remote-poll.mjs` so writing an inbound command or event to `.inbox.jsonl` only writes `.turn` immediately when an in-conversation `devspec-remote-wait.mjs` process (`.wait.pid`) is actively armed on a bound conversation. When `devspec-remote-listen.mjs` handles wakes via `agentapi`, `.turn` and `report_pickup` are asserted only after `deliverWakeViaAgentApi` succeeds (`res.ok`), preventing unbonded standby windows or undelivered wakes from getting stuck on `Working`.
- **Match the HTTP language-server port (`HTTP(?!S)`) and cap `PreToolUse` trail size (`scripts/remote-control-state.mjs`, `scripts/devspec-tool-input.mjs`):** Fixed `discoverAntigravityLsAddress` to skip the earlier `for HTTPS` log line and match `for HTTP(?!S)`, and added `capTrailForPreToolHook` in `scripts/devspec-tool-input.mjs` so auto-attached `trail_events` and `work_trail` on `post_session_message` never push `PreToolUse` stdout past Antigravity's 64 KB `bufio.Scanner` token limit.

## 0.15.8

### Window-open standby auto-connect (`agy-window:<owner_pid>`), `SessionStart` capability capture & 3-line instruction pointer, `/devspec-project` skill, and Pi-style live mid-turn trail streaming

- **Window-open standby auto-connect and in-place conversation `local_id` upgrade (`scripts/launch-guard.mjs`, `scripts/remote-control-state.mjs`, `scripts/session-start.mjs`, `scripts/devspec-remote-connect.mjs`):** `statusLine` now auto-connects at window open even before a conversation `session_id` exists by synthesizing a deterministic window standby bond `agy-window:<owner_pid>`. When the first conversation hook (`SessionStart`, `PreInvocation`) or `/devspec-remote` runs in that window with a real conversation ID, `findStandbyWindowStateForPid`, `upgradeStandbyStateLocalId`, and `resolveLocalAction` upgrade the existing connection in place without minting a second connection row.
- **`SessionStart` `connection_capability` capture via `onResultMeta` and compact 3-line instruction pointer (`scripts/session-start.mjs`, `scripts/instruction-tiers.mjs`, `scripts/devspec-remote-connect.mjs`):** `autoConnectAtStartup` in `scripts/session-start.mjs` now captures `_meta.devspec.connection_capability` via `onResultMeta` and persists `connection_capability` to `<connectionId>.json` so `/devspec-remote` reuses the startup connection directly. `formatTiersForStartup` now emits the compact 3-line instruction-tier pointer to `~/.devspec/remote-control/connections/.tiers-<hash>.txt` instead of injecting ~23 KB of inline markdown on `SessionStart`.
- **`/devspec-project` skill and `scripts/devspec-project.mjs` parity (`scripts/devspec-project.mjs`, `skills/devspec-project/SKILL.md`, `scripts/conversation-project.mjs`):** Added `scripts/devspec-project.mjs` (`status`, `choose`, `remember`, `forget`) and `skills/devspec-project/SKILL.md` matching Claude Code, plus `inheritConversationProject` in `scripts/conversation-project.mjs` to carry a pre-conversation window project selection (`agy-window:<owner_pid>`) over to the real conversation ID on upgrade.
- **Pi-style mid-turn thinking and tool trail streaming (`phase: "trail"`) without command obfuscation (`scripts/mirror-turn.mjs`, `scripts/post-tool-dispatch.mjs`):** `extractAntigravityTrailFromTranscript` now produces `@devspec/core/messages/trail-events`-compliant `thinking` (`.text`), `tool` (`.name`, `.status`, `.args`, `.result`), `domain` (`.domain`, `.action`, `.name`, `.status`), and `subagent` (`.name`, `.status`, `.children`) events and `work_trail` markdown without command obfuscation (applying only secret token redaction). `PostToolUse` streams `phase: "trail"` mid-turn via `streamTurnTrailIfChanged`, and `Stop` finalizes any streamed trail cleanly (`complete_turn: true`) so turns never leave `"No response"` bubbles.

## 0.15.7

### Background listener `agentapi` wake delivery (`wake: ALREADY ARMED`) and unread-watermark deduplication

- **Zero-model-management `agentapi` wake delivery (`scripts/devspec-remote-listen.mjs`, `scripts/devspec-remote-wait.mjs`, `scripts/devspec-remote-connect.mjs`, `scripts/remote-control-state.mjs`):** `deliverWakeViaAgentApi` now invokes `ANTIGRAVITY_AGENTAPI_EXE` (`agy agentapi send-message <conversationId> <message>`) when present, falls back to `~/.gemini/antigravity-cli/bin/agentapi` or `agentapi`, and checks JSON stdout for an `error` field (since `agy agentapi` exits `0` even on error). `buildWakeDeliveryMessage` now embeds the full canonical wake JSON lines (`formatInboxEntryForStream` with `rearm: "already_armed"`), and `devspec-remote-connect.mjs` reports `wake: ALREADY ARMED (listener pid <pid>)` when the background listener and `agentapi` credentials (`ls_address` + `csrf_token`) are active so the model no longer spawns or re-arms `devspec-remote-wait.mjs` on every turn.
- **Unread-watermark deduplication for mirrored local terminal prompts and delivered command wakes (`scripts/room-unread.mjs`, `scripts/mirror-turn.mjs`, `scripts/devspec-remote-wait.mjs`):** Added `recordMirroredLocalPrompt` in `scripts/room-unread.mjs` and called it from `handleMirrorTurn` (`PreInvocation`) when mirroring a local terminal prompt to an attached session so `PostInvocation`, `PostToolUse`, and `prePostHold` do not self-nudge on the user's own terminal prompt. Updated `wakeNotice` to mark delivered command messages read in `<conn>.<session>.read.json` and return `null` when no other unread room messages exist, preventing redundant `room-unread.mjs read` calls on single-command wakes.

## 0.15.6

### Local terminal turn admission, request-chain attribution, symmetric session reply mirroring, and complete lazy MCP tool schemas

- **Local terminal turn admission and `typed_prompt` request-chain attribution (`scripts/local-turn.mjs`, `scripts/requests.mjs`, `scripts/mirror-turn.mjs`):** Added `scripts/local-turn.mjs` (`startLocalTurn`, `localTurnToComplete`, `attachmentFromPoll`, `localTurnScope`) and expanded `scripts/requests.mjs` (`promptArrival`, `commandRequestsInWake`, `requestForWake`, `recordDeliveredBatchRequests`, `absentLaunches`). On `PreInvocation` for a local terminal prompt, `handleMirrorTurn` now sets `op: 'current'` (`promptArrival`), admits the local turn via `report_pickup` (`local_turn: true, local_activity_version: 1`), and opens a server-backed `typed_prompt` request via `report_request` so `<connectionId>.requests.jsonl` carries an active `request_ref` and `PreToolUse` stamps `request_ref` onto knowledge/document mutations (`supersede_memory`, `update_memory`, `update_resource`, etc.) without failing `knowledge_approval_required`.
- **Background wake `op: 'current'` recording (`scripts/devspec-remote-wait.mjs`, `scripts/devspec-remote-listen.mjs`, `scripts/requests.mjs`):** `devspec-remote-wait.mjs` and `devspec-remote-listen.mjs` now call `recordDeliveredBatchRequests` when delivering a command or automation wake so `<connectionId>.requests.jsonl` records `op: 'current'` even when Antigravity wakes via background task completion without running `PreInvocation`.
- **Symmetric session reply mirroring and local-turn `post_session_message` stamping (`scripts/mirror-turn.mjs`, `scripts/devspec-tool-input.mjs`):** `Stop` in `scripts/mirror-turn.mjs` now posts the fallback assistant reply + work trail to the attached session not only on remote turns (`marker.remoteTurn`), but also on mirrored local terminal turns (`marker.localPromptMirrored || marker.localTurn || state.local_turn`) with `command_turn_unbound: true, local_turn: true, complete_turn: true`, and closes both the local turn (`report_complete`) and finished requests (`closeRequest`). `PreToolUse` (`scripts/devspec-tool-input.mjs`) strips any invalid `provenance_ref` on `post_session_message` and automatically stamps `command_turn_unbound: true, local_turn: true` on explicit session replies during local terminal turns.
- **Complete lazy MCP tool quick-reference, ~6 KB spill handling, and required plugin setup docs (`rules/AGENTS.md`, `skills/devspec-remote/SKILL.md`, `README.md`):** Expanded `rules/AGENTS.md` with complete parameter schemas for memory (`get_memory`, `search_memories`, `record_memory`, `supersede_memory`, `update_memory`), resource (`get_resource`, `search_resources`, `create_resource`, `update_resource`), action-item (`create_action_item`, `update_action_item`), discussion-point (`manage_discussion_point`), and project-grounding tools, top-level response shape notes, and accurate ~6 KB spill handling (`view_file` up to 46 KB vs `run_command` ~8 KB top-truncation), and documented in `README.md` why installing the plugin (`rules/AGENTS.md` + hooks) is required.

## 0.15.5

### Antigravity status line action item title and automation name resolution

- **Resolve action item titles, `work_claim_ref`, and automation names when `PostToolUse` omits `tool_response` (`scripts/commit-provenance.mjs`, `scripts/statusline.mjs`):** Antigravity's `PostToolUse` hook payload does not include `tool_response`, which previously caused `parseClaimResponse` to fall back to `title: null` (rendering only the 8-char item ID on the status line) and `parseAutomationClaimResponse` to return `null` (never writing `<digest>.automation.json`). Added `collectAntigravityStepTexts`, `resolveLocalItemDetails`, `resolveLocalAutomationDetails`, `backfillClaimedItemDetails`, and `backfillAutomationDetails` to resolve and backfill action item titles, `work_claim_ref`, and automation names from Antigravity's `.system_generated/steps/<N>/output.txt`, `transcript_full.jsonl` / `transcript.jsonl`, `.room.json` (`session_activity.items`), and `.inbox.jsonl` (`automation_run` dispatches), and kept active work/automation visible on the status line even when remote control is disconnected.

## 0.15.4

### Mechanical runtime model stamping on session posts and effort-suffix normalization

- **Normalize Antigravity statusLine model IDs (`scripts/statusline.mjs`):** `normalizeStatuslineTelemetryInput` and `parseTelemetryRecord` now strip redundant trailing effort suffixes such as `(High)`, `(Medium)`, `(Low)`, and `(Max)` from `model.id` while preserving `thinkingLevel`, recording `Gemini 4 Argon` rather than `Gemini 4 Argon (High)`.
- **Stamp live host telemetry model onto `post_session_message` (`scripts/devspec-tool-input.mjs`, `scripts/mirror-turn.mjs`):** `PreToolUse` on `post_session_message` answer/error calls (and the `Stop` fallback reply) now attaches `agent_stats` and overrides `model` (`{ providerID, modelID }`) from the connection's live telemetry so LLM-guessed model names (such as `gemini-3.1-pro-preview`) never override the host-reported runtime model (`Gemini 4 Argon`).

## 0.15.3

### Preserve Working state across mid-turn posts and long turns, and format system_notices in listen

- **Mid-turn `post_session_message` and `>10m` turn `Working` continuity (`scripts/post-tool-dispatch.mjs`, `scripts/devspec-remote-poll.mjs`):** Re-assert `.turn` after mid-turn `post_session_message` progress replies and keep long turns active via `lastToolAt`.
- **Sessionless `server_notice` formatting (`scripts/devspec-remote-listen.mjs`):** Format `canonical_system_notices` in `buildWakeDeliveryMessage` for `agentapi` wake delivery.

## 0.15.2

### Antigravity (`agy`) host latency and token-footprint optimizations

- **Direct `SessionStart` instruction-tier injection and single-round-trip startup connect (`scripts/instruction-tiers.mjs`, `scripts/session-start.mjs`):** `autoConnectAtStartup` now uses the resolved single/pinned MCP token directly for `register_connection` without a redundant `verify_agent_connection` pre-call, and `formatTiersForStartup` injects the full rendered 4-tier instructions directly in the `SessionStart` `systemMessage` (alongside the saved `.tiers-<hash>.txt` path for post-compaction recovery) so `/devspec-remote` does not require a separate `view_file` turn.
- **Fresh startup registration reuse on `/devspec-remote` (`scripts/devspec-remote-connect.mjs`):** Bare `/devspec-remote` now reuses a fresh (`<60s`) sessionless registration created by `SessionStart` for the same conversation/`owner_pid`, avoiding a duplicate `register_connection` HTTP round-trip.
- **Antigravity-safe `room-unread.mjs` pagination (`READER_PAGE_CHARS = 6000`), footer repetition, and `response_style` deduplication (`scripts/room-unread.mjs`):** Tuned the unread page budget to fit within Antigravity `run_command`'s ~7.5 KB stdout limit (which top-truncates long outputs), repeated `room_messages_footer` at the end of stdout when `remaining > 0`, and deduplicated identical `delivered_as_command.response_style` arrays across earlier commands in the same page.
- **Compact single-line array rows in `.room.json` (`scripts/devspec-remote-poll.mjs`):** Added `formatRoomStateJson` so array rows (`session_activity.items`, `session_activity.events`, `still_to_discuss.rows`) are formatted one-per-line (~240 lines instead of 1,680+ lines) while remaining 100% `JSON.parse`-identical, fitting inside a single Antigravity `view_file` call (800-line cap).
- **Lazy MCP tool quick-reference and spilled output guidance (`rules/AGENTS.md`, `skills/devspec-remote/SKILL.md`):** Added compact parameter signatures for core lazy DevSpec MCP tools (`post_session_message`, `get_action_item`, `get_action_items`, `get_action_item_siblings`, `search_action_items`, `reserve_work_items`, `claim_work_item`, `record_implementation`, `record_criterion_verdicts`) and guidance against multi-page `view_file` reads on spilled `output.txt` files.

## 0.15.1

### Canonical remote-ingress 1.6.0 wire validation, transcript store parity, and connection reuse

- **Canonical 1.6.0 ingress validator (`scripts/remote-ingress-v1.mjs`):** Aligned the 1.5.0/1.6.0 policy versions (`2026-09-18.1` / `2026-09-24.1`) and `room_context`, `session_activity`, `session_events`, `session_polls`, and `still_to_discuss` schemas with the server's `devspec://product/remote-ingress-contract` so live 1.6.0 poll responses validate and wake immediately.
- **Canonical room transcript and command-offer negotiation (`scripts/room-transcript.mjs`, `scripts/command-offer.mjs`):** Fixed `room_deletions_seen` wire shape (`null` or `{ through, total }`), `store.rows` transcript map, `.transcript.jsonl` sequence records (`seq`/`from`/`to`/`text` for `room-unread.mjs`), and singular `command_offer` parsing.
- **MCP `_meta.devspec.connection_capability` and window `owner_pid` connection reuse (`scripts/mcp-call.mjs`, `scripts/remote-control-state.mjs`, `scripts/devspec-remote-connect.mjs`):** Added `onResultMeta`, `readServerFailure`, `isRetryableHttpFailure`, and `McpToolRefusalError` to `scripts/mcp-call.mjs`, and updated `resolveLocalAction` and `devspec-remote-connect.mjs` to reuse the current window's `owner_pid` connection and `local_id` when invoked from a shell without `ANTIGRAVITY_CONVERSATION_ID`.

## 0.15.0

### Full Antigravity CLI (`agy`) parity with Claude Code and Pi

- **One-shot zero-token connect and cached instruction rules:** Added `scripts/devspec-remote-connect.mjs` and `scripts/instruction-rules.mjs` so `/antigravity-devspec-autopilot-extension:devspec-remote` completes preflight, project resolution, conversation bonding, `register_connection`, optional `create_session` / `attach_connection`, capability v1 rotation, instruction-tier caching (`<connectionId>.rules.md`), and poller startup in a single command before arming `scripts/devspec-remote-wait.mjs`.
- **Strict Antigravity hook JSON validation and payload normalization:** Added `scripts/hook-output.mjs` (`validateHookOutput`, `emitHookJson`, `normalizeToolHookPayload`) to validate all `SessionStart`, `UserPromptSubmit` (`PreInvocation`), `PreToolUse`, `PostToolUse`, `PreCompact`, and `Stop` hook outputs against Antigravity's strict schemas (`additionalProperties: false` on `hookSpecificOutput`) and normalize both native `call_mcp_tool` / `run_command` and standard MCP tool events.
- **Materialized local room transcript, room state, and on-demand unread reader:** Added `scripts/room-transcript.mjs` and updated `scripts/devspec-remote-poll.mjs`, `scripts/devspec-remote-wait.mjs`, and `scripts/room-unread.mjs` to materialize room messages and room state to `<connectionId>.transcript.jsonl`, `<connectionId>.room.json`, and `<connectionId>.cursor.json` with no cross-turn `room_context` carry, surfacing compact unread counts and `room_state_changed` indicators for on-demand `room-unread.mjs read`.
- **Live session-title refresh and richer status bar:** Added `scripts/session-title.mjs` (`UNTITLED_RETRY_MS = 60_000`) and updated `scripts/statusline.mjs` and `scripts/commit-provenance.mjs` so the status bar refreshes `"Untitled session"` titles automatically and displays active automation runs (`automation “<name>”`) and claimed action item titles (`working on “<title>” (<code>)`).
- **Bundled `rules/AGENTS.md` and `agy mcp add` / `~/.gemini/config/mcp_config.json` setup:** Added `rules/AGENTS.md` so Antigravity automatically loads DevSpec remote-control, local room-context, and implementation-contract rules when the plugin is enabled, and updated all setup/update documentation to use `~/.gemini/config/mcp_config.json` and `agy mcp add`.

## 0.14.0

### Antigravity CLI (`agy`) 3-step setup, verified token pinning, and auto-started remote listener

- **Verified token pinning (`~/.devspec/auth.json`) and placeholder filtering:** `scripts/resolve-mcp-auth.mjs` now validates `dvs_` tokens, ignores placeholder strings (`dvs_YOUR_...`) and unexpanded `${...}` templates, falls back to `https://devspec.ai/api/mcp` when no `serverUrl` is specified, and pins verified working tokens to `~/.devspec/auth.json` (`0600`) after `verify_agent_connection` so stale local project configs cannot shadow a working token.
- **Automatic `statusLine` setup and startup connection:** `scripts/session-start.mjs` now non-destructively configures `statusLine` in `~/.gemini/antigravity-cli/settings.json` when unset, automatically registers the `agy` session and starts the background poller when a valid token is present (`DEVSPEC_CONNECT_AT_STARTUP=0` to disable), and surfaces a deterministic remediation message (plus `DevSpec: not configured` in `scripts/statusline.mjs`) when no `dvs_` token is configured, governed by `devspec://product/implementation-contract`.
- **Streamlined `agy` CLI documentation and background wait guidance:** `README.md` and `skills/devspec-remote/SKILL.md` now focus exclusively on Antigravity CLI (`agy`) with a 3-step cross-platform install (`~/.gemini/config/plugins/antigravity-devspec-autopilot-extension`) and background `devspec-remote-wait.mjs` execution (`WaitMsBeforeAsync: 500`, `--pending` on re-arm).

## 0.13.0

### Antigravity parity with Claude Code and Pi plugins

- **SSE push channel and live trail streaming:** `scripts/devspec-remote-poll.mjs` now opens `scripts/remote-push-client.mjs` (`/api/mcp/remote-events`) for sub-second wake notifications with graceful fallback to held `poll_connection`, and streams live turn activity trails (`scripts/turn-trail.mjs`) while a turn is active.
- **Session lifecycle, compaction, and room awareness hooks:** Added `scripts/session-start-context.mjs`, `scripts/pre-compact.mjs`, `scripts/room-unread.mjs`, and `scripts/post-tool-dispatch.mjs` to surface remote session continuity, unread room messages, and background launch correlation (`scripts/requests.mjs`).
- **Commit provenance, observation, and session coordination bridges:** Added `scripts/commit-provenance.mjs`, `scripts/commit-observation.mjs`, `scripts/devspec-scope.mjs`, `scripts/pin-check.mjs`, `scripts/repo-link-nudge.mjs`, `scripts/statusline.mjs`, `scripts/devspec-poll.mjs` (`manage_poll`), `scripts/devspec-question.mjs` (`manage_directed_question`), `scripts/interaction-events.mjs`, and `scripts/question-dismissal-events.mjs`, governed by `devspec://product/implementation-contract`.

## 0.12.2

### DevSpec decides when work was unattended

DevSpec now works out for itself whether an agent's work was unattended, so the remote-control guidance no longer tells Antigravity to leave out a setting that no longer exists. Update the extension to pick this up.

## 0.12.1

### An @mention reaches a person

The remote-control skill now tells Antigravity that writing @ and a person's name in an answer in a DevSpec room notifies that person, if they are in the room or on the project. Update the plugin to load this version.

## 0.12.0

### DevSpec lists Antigravity's model tools only

DevSpec now shows a model only the DevSpec tools it should call. The connection plumbing (registering, polling, keep-alives, pickup and completion reports) no longer appears in Antigravity's tool list, and Antigravity's model no longer needs any of it: `/devspec-remote-stop` now marks the connection offline and detaches through `scripts/connection-call.mjs`, the same mechanical caller Connect already uses for registering and attaching. The stop skill's script paths now point at `scripts/`, where they actually are. The remote-control skill drops its in-chat keep-alive and poll fallback for a missing poller, which ships with the plugin. Your MCP config does not change. Update the plugin to load this version.

## 0.11.11

### Links to DevSpec's Agents settings page

DevSpec's Coding agents settings page is now called Agents, at `/settings/agents`. The README no longer gives directions like You → Coding agents: wherever it sends you to create or reveal your DevSpec token, or to check standalone launch targets, it links straight to [your Agents settings page](https://app.devspec.ai/settings/agents). Nothing about how the plugin behaves has changed.

## 0.11.10

- Remove the shared launcher payload and installation/pairing side effect from Connect. The mechanical Antigravity connection helper still owns normal authentication and registration.
- Explain that the standalone launcher is optional and independently installed.

## 0.11.8

Bundle launcher 0.3.1 to find npm-installed Pi from desktop services and avoid duplicate loopback error tabs. Update the plugin and run Connect to run its shared update check.

## 0.11.7

The mechanical Connect helper starts optional setup of a generated shared-launcher payload. This runs on first Connect, not an assumed plugin-activation hook, and does not alter credentials or connection responses. Clone/install the complete plugin including `launcher/`; copying only skills is insufficient. Carrying the installer does not add an Antigravity launch target.

## 0.11.6

The Connect skill now uses a narrow mechanical registration/attachment helper that reports the executing plugin version and keeps credentials/private capability metadata out of its output. Internal re-registration also reports the version. No unsupported pre-tool hook was invented; unavailable host versions stay unknown. The Connect skill's script paths now match this package's actual `scripts/` layout.

## 0.11.5

### Delivery evidence stays on action items, out of project memory

The knowledge-capture guidance your agent reads now draws one more line: what shipped, which commit and what passed belong on the action item, not in project memory — and a memory should hold what a future decision needs that the existing record doesn't already preserve. Shared project knowledge stays free of per-task status reports.

## 0.11.4

### DevSpec's renamed settings pages

The README now sends you to **You → Coding agents** → **Create your token** for your DevSpec token; the page used to be called You → Connections. The remote skill's "Account + project instructions" section is now "Personal + project instructions", and it no longer calls the owner's response style by its old name, Chat Response Style. Nothing about how the plugin behaves has changed.

## 0.11.3

### A test catches a DevSpec tool name the server no longer has

A new test reads DevSpec's live tool list from a server checkout beside this repo and fails if anything in this plugin names a DevSpec tool the server does not have. A tool renamed or retired on the server is then caught here, before an agent is told to call it in someone's session. With no checkout beside it the test skips; `DEVSPEC_V2_ROOT` names one. Nothing about how the plugin behaves has changed.

## 0.11.2

### Knowledge: the closest match is read, not automatically replaced; open questions are on Review

- Before writing a memory the skill still searches and reads the closest match in full, but no longer tells the agent to supersede it. A similar record may be the same decision, a change to it, a different one, or a disagreement; the agent records, supersedes, links or asks the owner as the comparison warrants.
- The skill names where open questions about records live — the project's Review queue — and the tools to preview a ruling, link related records and read an item's history. Who may rule stays the served contract's decision.

## 0.11.1

### A proposed change is accepted on the Review page

When a write comes back `queued_for_review`, the skill now says a maintainer accepts it on the project's Review page, under Proposed changes. It used to send people to a "Review tab", which no longer exists.

## 0.11.0

### Authority is the served contract's, not this plugin's

The remote skill no longer says a write without a runner stamp carries "interactive
authority". Whether a memory, artifact or rule change commits, is queued as a proposal, or
is refused is decided by DevSpec and served at `devspec://product/implementation-contract`
→ `authority_contract`; the skill points there and keeps its own step: read each write's
`outcome`, and on `queued_for_review` relay the `proposal_id` and the reason, saying a
maintainer has to accept it before it applies.

## 0.10.0

### Playbooks are now Automations

DevSpec has renamed Playbooks to Automations. This plugin now uses the renamed tools
(`claim_automation_run`, `record_automation_run`, `get_automations` and the rest) and reads
the renamed fields in what the server sends it. It needs a DevSpec server that carries the
same rename; against an older server, automation runs are not picked up.

## 0.9.0

### Shared session plans without widening Antigravity's hot surface

- Work-entry, tracking, and plan-threshold authority remains at
  `devspec://product/implementation-contract`; routine investigation stays plan-free.
- Attached connections negotiate a hidden capability for an on-demand,
  schema-complete `manage_plan` bridge with revisioned atomic advance, resume,
  complete/abandon, and explicit authorized adoption mechanics. Already-live
  re-arms rotate first; stale/pre-capability state fails closed, and `--schema`
  emits exact discriminated per-action objects.
- Remote polling now requests ingress, delegated scope, and active-plan projection
  v1, strictly validates canonical 1.3 plan inventories, and retains strict 1.2
  compatibility. All-room plans are advisory read-awareness only.
- Tests cover routine no-plan discovery, plan mechanics, capability negotiation,
  reconnect revisions, orphan adoption inputs, cross-owner reads, and strict wire
  negotiation. The existing two-skill, host-native workflow remains bounded.

## 0.8.0

### MCP-served implementation contract is the runtime authority

- Current public docs and remote work instructions point to
  `devspec://product/implementation-contract` instead of restating mutable item
  lifecycle rules.
- The remote skill keeps only the required multi-item ordering: reserve once in
  requested order, then claim each successfully reserved item in that order.
- Antigravity's host limitation is explicit: there is no verified blocking
  pre-tool hook, so `UserPromptSubmit` remains prompt-mirror/activity transport
  and does not pretend to inject or enforce the contract before mutations.
- Contract-surface tests reject stale lifecycle prose and protect the existing
  mirror-turn hook plus reserve/claim ordering.

## 0.7.0

### Eight skills removed — devspec-remote and devspec-remote-stop remain

`devspec-work`, `-create`, `-commit`, `-link`, `-help`, `-done`, `-brainstorm`
and `-verify-connection` are deleted.

A skill must be a script, not a restatement. Connecting runs a deterministic
setup a model improvises badly and that can be tested; the others were a page of
prose each, telling a model to call one DevSpec MCP tool it could already see.

Nothing was lost: what they taught now lives in the MCP tool schemas server-side,
written once and reaching every host the moment it changes, instead of copied
into six repositories with no way to notice when one drifts.

Say it instead — *"Work on DevSpec action item 4f2a"*, *"Work these in order:
4f2a, 9c1b, 2e7d"*. DevSpec's copy buttons emit exactly those lines, so copying
and typing produce the same thing, and a sentence works in a host with no plugin
at all.

## 0.6.0 - 2026-08-17

### An agent reserves its work — nothing is dispatched to it any more

The server retired `get_assignment`, `acknowledge_assignment` and `resolve_assignment`, along with `get_next_work_item`. Nothing dispatches work to an agent, so there was nothing left for them to do: no batch to receive, no receipt to give, nothing to close.

One verb replaces them. **`reserve_work_items({ action_item_ids, connection_id })`** holds the ordered set you are about to work so no other agent takes one mid-run; then `claim_work_item` per item as you reach it. The batch closes itself when its last member is recorded, failed or released.

**`devspec-work` now reserves up front when handed several ids**, and **`skipped`** must be read and reported: an item another agent already holds comes back with a reason naming the holder rather than failing the call.

### Only the agent holding an item can release or fail it

`release_work_item` and `fail_work_item` had no ownership check at all, and `claim_work_item`'s compared USERS — which cannot tell two of your own agents apart, because a DevSpec token is account-wide. On 2026-08-16 a sibling connection released work another agent was actively on, leaving the item unclaimed while its reservation still said claimed.

All three now check the reservation against the `connection_id` you pass, server-side, so pass it. A stale hold is still always releasable with `force` and a reason — recorded as a takeover naming who did it.

## 0.5.0 - 2026-08-17

### `--unattended` is gone, and nothing replaced it

`devspec-work` took a flag that installed a mode for the whole run: never ask, never wait, auto-select the highest-priority match when a name was ambiguous. It read as a safety feature and was really a licence to guess.

Deleted: the flag, the `Mode:` line in the item header, every per-step "interactive mode / unattended mode" fork, and the two mode-specific contract resources — the served contract is now one document at `devspec://product/implementation-contract`. `devspec-remote`'s "batch mode overrides conversation mode" section goes too: working a batch never installed different rules, so resolving one clears nothing.

Nothing takes its place — no timeout, no patience window, no ask-policy. **Ask only what is not yours to decide** (never a detail the item's intent and criteria already settle), and **do not assume someone is waiting to answer** (before a claim, say what you need and stop; after a claim, fail the item with a precise reason). Neither depends on knowing whether a human is watching, which is what the mode was pretending to know.

Brainstorm no longer asks whether you want it: it runs when the invocation asked for it, and a plain work run skips it.

## 0.4.1 - 2026-08-14

### A quiet connection stays up while the host process is alive

- **Removed the 72h idle-disconnect.** The poller no longer stamps `idle_timeout` and exits after three quiet days. A connection lives as long as its Antigravity process, unless you End it or run `devspec-remote-stop`.

## 0.4.0 - 2026-08-11

### The autopilot skills are gone — staged batches arrive at any idle connection

**Migration:** if you used `devspec-autopilot` (or `autopilot-status` / `autopilot-history` / `autopilot-log`), stage the items in DevSpec instead (**Stage for Autopilot** / approve a plan) and keep an ordinary `devspec-remote` session idle — DevSpec hands the batch to it. Status is the Agents page; stop is `devspec-remote-stop`; history is the assignment and item record.

- **The plugin no longer chooses its own work.** The four autopilot skills are deleted, and with them the `get_next_work_item` self-selection path; the server routes a staged batch to a connection and the plugin only works what it was handed.
- **Unattended is a mode, not a command.** The dispatch-protocol section of `devspec-remote` (step 8a) now states the batch contract explicitly: batch rules override conversational rules for the duration of the batch, a member that cannot be done safely is failed loudly with `fail_work_item` (never stalled on a question nobody is there to answer), and the connection returns to ordinary available capacity when the batch resolves.
- No replacement command or flag is created.

## 0.3.6 - 2026-08-04

### Read a memory before superseding it — search now returns a card

DevSpec's `search_memories` changed today: it returns a **card** (title, one-line summary, id, state) instead of the full memory body, because a 15-result search was returning over 600,000 characters. The full text comes from a new `get_memory` tool.

- **The instruction that mattered was the supersede one.** This plugin told the agent to search memories first and supersede the closest match instead of duplicating — a judgement made against full bodies yesterday, and against one-line summaries today. It now says to `get_memory` the match and read it in full first: a card is enough to choose WHICH memory you mean, not enough to justify overwriting an entry in the team's shared decision record.
- **Where the autopilot loop treats memories as hard constraints**, it now reads the binding ones in full. A summary states the decision; the body carries the qualifications and exceptions, and a constraint obeyed without its exceptions is how an unattended loop confidently does the wrong thing.
- **No `allowed-tools:` gate here**, unlike the Claude Code plugin, so `get_memory` was already callable — this release is about the instructions, not about unblocking a refused tool call.

Nothing else needs reinstalling for the DevSpec-side change: MCP tool definitions come from the server, so a reconnect picks up the renamed `body` parameter and the now-required `title` on `record_memory`.

## 0.3.0 - 2026-07-25

### Remote control — long-poll transport, and the room arrives with the command

- **The polling interval is gone.** One held `poll_connection` call replaces the old three-call tick (`heartbeat_connection` + `get_connection_dispatch` + `get_session_transcript`). The server holds the request open (~25s) and answers the instant something lands: **~2 requests/min instead of 8, and ~0 delivery latency instead of up to 15s.** Fixed intervals survive only as error/empty-turn backoff.
- **Room context is now delivered WITH the command.** A wake payload begins with a labelled `room_context` event — `owner_ambient` (your owner talking in the room, but not to you) and `room_context` (teammates, Dev, other agents) — followed by the command last. Previously advisory was written to a side file and reading it was an instruction the model had to remember; an agent could hold "1", "2", "3" on disk and still fail to answer "what's the next number?". Because a long-poll returns the instant anything arrives, the poller carries advisory forward since the last command so it is genuinely there when the command lands.
- **Reconnect arrives oriented.** A cold launch or a server-side reattach asks for the bounded catch-up window, writes it as advisory and seeds the carry buffer — so the first command after reconnecting already has the room. Already-answered history is still filtered out of the commands, so reconnecting never re-wakes a finished turn.
- **Commands state their addressee.** Every delivered command carries `addressed_to` (agent name · codename · connection id) and an `authority` stamp, and the poller **refuses** anything not addressed to it. Two of your agents in one room can no longer be confused for each other, and a misroute is visible instead of silent.
- Teardown is faster: a held request is aborted the moment the owning agent process dies, and every request now has a hard client-side timeout, so a dropped network can no longer wedge a poller with no heartbeat.
- Also picks up the Windows owner-pid resolution the shared layer gained in the previous release.


## 0.2.1 - 2026-07-24

### Remote control — never drop owner mail that arrives mid-turn

- `devspec-remote-wait` **defaults to resuming from `inbox_byte_offset`** (not EOF).
- Skill: **re-arm with `--pending`** after every wake. `--from-end` is first-connect only.
- Live bug: re-arming with `--from-end` after a wake skipped owner commands the poller had already written while the agent was mid-turn.

## 0.2.0 - 2026-07-24

### Remote control — agent-canonical, connection-scoped, session optional

- **Answers:** when attached, post via `post_session_message({ connection_id })`. Sessionless: assignment / `report_progress` only — never invent a room.
- **Stop hooks:** busy/heartbeat + optional local_prompt only — **no** full assistant mirror.
- **`devspec-work --remote`:** defaults **sessionless**; optional `--session` / `--new` for a transcript.
- Skills match the DevSpec remote-control delivery contract.

## 0.1.x

- Prior skills, hooks, and remote-control packaging (unversioned tree).
