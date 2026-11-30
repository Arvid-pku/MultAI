# Manual test on the real sites (about ten minutes)

The automated tests in `tests/` run against stub pages. These steps check
version 0.2.1 on the real provider sites in your own Chrome. For each step that
fails, send back the step number, the site, what you saw, and (where asked) the
cockpit console output: open the cockpit, press F12, Console tab, copy the
lines that start with `[multai]`.

1. **Load.** In `chrome://extensions`, click the reload icon on MultAI (or Load
   unpacked), then click the MultAI toolbar icon.
   Expected: the cockpit opens; the version on the extensions page is 0.2.1.
   If not: a screenshot of the extensions page with any error shown.

2. **Sign in.** The cockpit opens on **Answers**, with one numbered column
   per selected model under the headline. Turn on all seven chips under the
   text box. For each model marked "needs sign-in", click its **Open site**,
   sign in in that tile, then click **Back to Answers**.
   Expected: each model's column (and its chip) shows a filled dot and
   "ready" within about 20 seconds of its site loading; signed-out sites show
   "needs sign-in" with Open site.
   If not: which models stay on "loading", "needs sign-in" or "no response".

3. **First question.** Click **Answers**. Type
   `How do I reverse a list in Python? Show a short code example and a small table.`
   and press Cmd/Ctrl+Enter.
   Right after pressing the keys, type `abc` without clicking anything.
   Expected: a round appears at once with seven columns (four visible, a strip
   says "Showing 1–4 of 7"); each column goes from "waiting" to "writing" with
   text growing, then "finished" with a time and a word count. `abc` appears
   in the cockpit text box (not in any site), and every site received the
   full prompt (check in Sites).
   If not: for each site, the state it ends in and the note text in its
   column; where `abc` went; which site received an empty or partial prompt.

4. **Formatting.** Look at the finished answers.
   Expected: code is in a grey code block, tables are tables, lists are lists
   (except Gemini, which is read as plain text); the text matches what the
   site itself shows in the Sites view.
   If not: the site, and whether the column shows the previous answer, a
   partial answer, or text from the page that is not the answer.

5. **Follow-up and a long answer.** Delete `abc`. In ChatGPT or another site
   with a reasoning model, choose that model in the Sites view, then ask in
   Answers: `Think carefully, then explain in about 800 words how Python lists
   are stored in memory.`
   Expected: a second round below the first; the first round does not change;
   every column shows the new answer, not round 1's. The reasoning model's
   column stays "writing" through its pauses and, when finished, ends with
   the same last sentence as the site shows (compare in Sites). Long columns
   stay at the start of the answer while it is written (only the word count
   grows); each scrolls on its own with the model name pinned at the top,
   "More below" and the actions at the bottom, and the whole round fits the
   window. If a column looks cut off, **Read again** (the round-arrow button
   at the right of the column's actions) fixes it.
   If not: the site, whether the column was cut off (and where), and whether
   Read again fixed it.

6. **Columns.** Click **Next** in the strip, then **Read alone** on one answer,
   then **Back to all answers**. Press Alt(Option)+2.
   Expected: the columns are numbered 1 to 7 and the strip names them the
   same way; Next shows the other three answers; Read alone shows one answer
   at reading width; Alt+2 opens the answer numbered 2 alone; Esc goes back.
   If not: a screenshot.

7. **Judge.** In round 1, click **Ask one model to judge**, untick all but two
   answers, choose a judge that is ready, add a sentence to the prompt, click
   **Send to judge**.
   Expected: a "Verdict by …" block appears in round 1 and fills in live; in
   the Sites view the judge site shows the edited prompt as sent.
   If not: the judge site, the verdict block's state and note.

8. **Copy and quote.** Click **Copy** on one answer and paste into a text
   editor; click **Quote** on another.
   Expected: the pasted text is the answer (Markdown where the site has a copy
   button); Quote puts "<Model> said:" and the quoted answer in the text box.
   If not: the site and what was pasted.

9. **Open the site.** Click **Open site** on one answer.
   Expected: the Sites view opens showing only that site, the same
   conversation, not reloaded. **Show all sites** brings back the tiles.
   If not: whether the site reloaded or lost the conversation.

10. **Temporary chat.** Click **Temporary chat**, wait for the chips to be
    ready, ask a short question.
    Expected: the top bar says questions are not saved; the round says
    "temporary, not saved"; afterwards it does not appear in **Past questions**.
    If not: the sites that did not switch to their temporary mode.

11. **Past questions.** Reload the cockpit tab. Click **Past questions**,
    search for a word that appears only in one answer, open the result,
    then **Delete** it.
    Expected: the earlier rounds are listed; search finds the round; it opens
    in the same column layout; Delete removes it.
    If not: a screenshot of the panel.

12. **Failure shown plainly.** In the Sites view, sign out of one site (or
    open its settings so the chat input is covered), then ask a question in
    Answers.
    Expected: that column says the site is not signed in (or that no answer
    appeared within 30 seconds) and offers **Open the site**; the other
    columns finish normally.
    If not: the column's state, its note, and the `[multai]` console lines.
