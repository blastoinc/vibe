// Steering and queued messages of coding sessions. blasto/chat.blasto owns the rules.
// Blasto Core starts every turn from its prompt and clears the earlier activity, so the output of an
// interrupted turn is saved here before Core may start again. Nothing in this module removes a turn.
import { digest } from "./accounts.mjs";
import { mentioned, moreRepos, words } from "./attachments.mjs";
import { allows, ask, catalog, verdict } from "../blasto/facts.mjs";
import { nextTags, sessionTurns } from "../blasto/coding-jobs.mjs";
import { activityStep } from "../website/public/vibe/activity.mjs";

const { attempts, every, said: maxSaid, result: maxResult, race, keep } = catalog("chatPolicy");
const kept = keep.split(" ");
export const queueInterval = every;

const keyOf = (scope, id) => scope + "/" + id;
const step = (mode, status, archived) => ask("chatStep", { mode, status, archived: !!archived });

// One row per session in the coding-details document: its jobs in order, the user's own words for each
// follow-up job, and the turns that ended or were interrupted.
function sessionOf(rows, scope, id) {
  const prefix = "chat/" + scope + "/";
  const key = Object.keys(rows).find(name => name.startsWith(prefix) && rows[name].jobs.includes(id)) ?? prefix + id;
  return { key, row: rows[key] ?? { jobs: [id], texts: {}, turns: [] } };
}
const messagesOf = (row, job) => [row.texts[job.task_id] ?? job.prompt, ...(job.additions ?? []).map(item => item.text)].filter(Boolean);
const lastTurn = (row, id) => row.turns.findLast(turn => turn.task_id === id && turn.status !== "finished");

// What one turn adds to the background of the next one. chat.blasto decides. The cuts only keep a question small enough for it.
function turnFacts(messages, { report, events = [], question } = {}, room) {
  const lines = values => values.map(value => String(value ?? "").trim()).filter(Boolean).slice(-maxSaid).reverse();
  const said = events.filter(event => activityStep(event) === "writing").map(event => event.summary);
  return verdict("chatTurn", { room, user: lines(messages.map(words)).map(text => text.slice(-maxResult)),
    report: String(report ?? "").trim().slice(0, maxResult), said: lines([...said, question]).map(text => text.slice(0, maxResult)) });
}

// A steering message whose confirmation was lost is already part of the job.
const delivered = (job, item) => item.additions !== undefined &&
  (job.additions ?? []).slice(item.additions).some(row => row.text === item.text);

/** Drops one job that the user deleted from the saved rows. Answers whether anything changed. */
export function forgetTurns(rows, scope, id) {
  const { key, row } = sessionOf(rows, scope, id);
  if (!rows[key]) return false;
  const { [id]: text, ...texts } = row.texts;
  const jobs = row.jobs.filter(name => name !== id);
  if (jobs.length) rows[key] = { jobs, texts, turns: row.turns.filter(turn => turn.task_id !== id) };
  else delete rows[key];
  return true;
}

export function createChat({ files, account, saveAccount, details, saveDetails, fits, archived, call, prepare, saveJob, refresh, fail, time, report }) {
  const queueOf = (email, scope, id) => account(email).queue?.[keyOf(scope, id)] ?? [];

  const setQueue = (email, scope, id, change) => saveAccount(email, previous => {
    const { [keyOf(scope, id)]: items = [], ...queue } = previous.queue ?? {};
    const next = change(items);
    return { queue: next.length ? { ...queue, [keyOf(scope, id)]: next } : queue };
  });

  const without = item => items => items.filter(row => row.id !== item.id);
  const replace = (item, change) => items => items.map(row => row.id === item.id ? { ...row, ...change } : row);

  // Messages move between jobs of a session, so each account and project sends one at a time.
  const tails = new Map();
  function inOrder({ user, scope }, task) {
    const name = user.email + "\n" + scope;
    const next = (tails.get(name) ?? Promise.resolve()).then(task, task);
    tails.set(name, next);
    const done = () => { if (tails.get(name) === next) tails.delete(name); };
    next.then(done, done);
    return next;
  }

  // Files named in these messages, newest first, for the agent. The caller records where they were posted.
  const filesOf = (email, scope, row, texts) => files?.readable(email, row.jobs.map(id => keyOf(scope, id)), texts) ?? [];
  // The same files for people, without any that this account may not open.
  const refs = (email, scope, row, text) => mentioned(text).length ? files?.refs(email, row.jobs.map(id => keyOf(scope, id)), [text]) ?? [] : [];
  const withRefs = (item, found) => found.length ? { ...item, attachments: found } : item;

  const query = scope => "?project=" + encodeURIComponent(scope);
  const read = ({ token, scope }, id) => call(token, "jobs/" + id + query(scope));
  const post = ({ token, scope, surface, approval_id }, path, body = {}) => call(token, path + query(scope),
    { method: "POST", body: { ...body, ...(approval_id && { approval_id }) }, surface });

  // The user's own setting in Blasto Core. Without an answer the message queues, which never interrupts a reply.
  const preferred = ({ token }) => call(token, "profile/chat", { timeout: 5000 }).then(data => data.chat_send_mode, () => undefined);

  // Saves what a job showed so far. The same output is saved once, also when a steer is tried again.
  function saveTurn(email, scope, job, status, next) {
    return saveDetails(email, rows => {
      const id = job.task_id;
      const { key, row } = sessionOf(rows, scope, id);
      if (next && row.jobs.includes(next.id)) return false;
      const messages = messagesOf(row, job), last = lastTurn(row, id);
      const turn = { task_id: id, status, at: time(), count: messages.length, messages: messages.slice(last?.count ?? 0) };
      if (status !== "finished") {
        const events = job.events ?? [], question = job.human_question?.question;
        if (!events.length && !job.report && !question) return false;
        const output = { events, report: job.report, question };
        turn.version = digest(JSON.stringify(output));
        if (last?.version === turn.version && last.count === turn.count) return false;
        // Raw tool data goes first when the output is too large. Every message and step stays.
        Object.assign(turn, fits(output) ? output : { ...output, trimmed: true, events: events.map(({ data, ...event }) => event) });
      }
      rows[key] = { ...(next?.recovered && { recovered: next.id }), jobs: next ? [...row.jobs, next.id] : row.jobs,
        texts: next ? { ...row.texts, [next.id]: next.text } : row.texts, turns: [...row.turns, turn] };
    });
  }

  // The conversation so far, oldest first, with the reply to the last messages apart.
  function conversation(rows, scope, before, messages, job) {
    const last = turnFacts(messages, job), turns = [{ user: last.user }];
    let { room } = last;
    for (const turn of before.toReversed()) {
      const saved = turn.status === "finished" ? rows["jobs/" + keyOf(scope, turn.task_id)]?.data : turn;
      const next = turnFacts(turn.messages, saved, room);
      if (!next.fits) break;
      turns.unshift({ user: next.user, reply: next.reply });
      room = next.room;
    }
    return { turns, result: last.reply };
  }

  // Core cannot continue a finished job. The next turn is a new job with the same settings, linked to the session.
  // Its ID is the message ID, so Core refuses a second copy when a confirmation was lost.
  async function followUp(context, job, item) {
    const { user: { email }, scope } = context;
    const rows = details(email), { row } = sessionOf(rows, scope, job.task_id);
    // A turn that was interrupted keeps its replies apart from those of the job after it went on.
    const before = row.turns.filter(turn => turn.task_id !== job.task_id || turn.status !== "finished");
    const messages = messagesOf(row, job).slice(lastTurn(row, job.task_id)?.count ?? 0);
    const earlier = [...before.flatMap(turn => turn.messages), ...messages];
    const { context: background } = verdict("chatContext", { ...conversation(rows, scope, before, messages, job),
      branch: job.branch, pull: job.pr || job.pr_url });
    const task = { ...Object.fromEntries(kept.filter(name => job[name] !== undefined && job[name] !== null).map(name => [name, job[name]])),
      id: item.id, prompt: item.text + "\n\n" + background,
      continue_from: job.task_id }; // Core hands over the unfinished changes of a failed job, and ignores this for others.
    const more = moreRepos(job.prompt);
    if (more.length) task.repos = [job.repo, ...more];
    await prepare(context, task);
    const own = filesOf(email, scope, row, [item.text]), older = filesOf(email, scope, row, earlier.toReversed());
    // Only the first files fit. Those of recent messages come before the rest, such as files of answers.
    const all = [...new Set([...own, ...older, ...(files?.posted(row.jobs.map(id => keyOf(scope, id))) ?? [])])];
    if (all.length) task.prompt += await files.contents(all);
    try { await post(context, "tasks/submit", task); }
    catch (error) {
      if (error.code !== "conflict") throw error;
      await read(context, item.id);
    }
    // Core has the job now, so it joins the session first. A refused file save then cannot leave it as a thread of its own.
    await saveJob(context, job);
    await saveTurn(email, scope, job, "finished", item);
    if (own.length) await files.shareSent(own, keyOf(scope, item.id));
    await saveAccount(email, previous => {
      const { [keyOf(scope, job.task_id)]: items = [], ...queue } = previous.queue ?? {};
      const rest = items.filter(row => row.id !== item.id);
      const names = nextTags(previous.tags[keyOf(scope, item.id)], previous.tags[keyOf(scope, job.task_id)]);
      return { queue: rest.length ? { ...queue, [keyOf(scope, item.id)]: rest } : queue,
        ...(names.length && { tags: { ...previous.tags, [keyOf(scope, item.id)]: names } }) };
    });
    await refresh(context).catch(report);
    return { result: "sent", task_id: item.id };
  }

  // Saved before Core may accept the job, so another try finds the same message ID. A refusal takes it back.
  async function steerNext(context, job, item) {
    const { user: { email }, scope } = context, id = job.task_id, queue = queueOf(email, scope, id);
    await setQueue(email, scope, id, items => [{ ...item, mode: "steer" }, ...without(item)(items)]);
    try { return await followUp(context, job, item); }
    catch (error) {
      if (!allows("chatUncertain", error.code ?? "unavailable")) {
        await setQueue(email, scope, id, items => items.length ? queue : items).catch(report);
      }
      throw error;
    }
  }

  async function steer(context, id, item) {
    const { user: { email }, scope } = context;
    let ended = "stopped";
    for (let attempt = 1; ; attempt++) {
      let job = await read(context, id);
      const own = filesOf(email, scope, { jobs: [id] }, [item.text]);
      if (delivered(job, item)) {
        if (own.length) await files.share(own, keyOf(scope, id));
        return { result: "steered", task_id: id };
      }
      item.additions ??= job.additions?.length ?? 0;
      const action = step("steer", job.status, archived(email, scope, id));
      if (action === "hold") throw fail("conflict");
      if (action === "follow_up") return steerNext(context, job, item);
      try {
        if (action === "interrupt") {
          ended = "interrupted";
          await post(context, "jobs/" + id + "/stop");
          // Read after the stop, so output that arrived in between is saved too.
          job = await read(context, id);
        }
        if (action !== "append") await saveTurn(email, scope, job, ended);
        const text = own.length ? item.text + await files.contents(own) : item.text;
        const add = async () => {
          // Core adds the message as it resumes, so no worker takes the job without it. An older Core ignores the text.
          if (action !== "append" && (await post(context, "jobs/" + id + "/resume", { text })).appended) return;
          await post(context, "jobs/" + id + "/append", { text });
        };
        await (own.length ? files.deliver(own, keyOf(scope, id), add, () => read(context, id)) : add());
        return { result: "steered", task_id: id };
      } catch (error) {
        // The turn ended, or a worker took the job again before the message was added.
        if (!race.includes(error.code) || attempt >= attempts && error.code !== "conflict") throw error;
        if (attempt >= attempts) return { result: "queued", task_id: id };
      }
    }
  }

  // Steers with a message that is already saved in the queue.
  async function steerSaved(context, id, item) {
    const { user: { email }, scope } = context;
    const { failed, ...next } = item;
    try {
      const sent = await steer(context, id, next);
      if (sent.result === "steered") await setQueue(email, scope, id, without(item));
      if (sent.result === "queued") await setQueue(email, scope, id, items => [next, ...without(item)(items)]);
      return sent;
    } catch (error) {
      await setQueue(email, scope, id, replace(item, { additions: next.additions })).catch(report);
      throw error;
    }
  }

  // The same steering message again, after its first try stayed unconfirmed. The queue may have sent it meanwhile.
  function unconfirmed({ user: { email }, scope }, id, text) {
    const item = queueOf(email, scope, id).find(row => row.mode === "steer" && row.text === text);
    if (item) return { item };
    const { row: { jobs, texts, recovered } } = sessionOf(details(email), scope, id);
    return recovered && jobs[jobs.indexOf(id) + 1] === recovered && texts[recovered] === text && { sent: recovered };
  }
  function steerAgain(context, id, text) {
    const found = unconfirmed(context, id, text);
    return found && (found.item ? steerSaved(context, id, found.item) : { result: "sent", task_id: found.sent });
  }
  // How a message without a mode is sent. Trying an unconfirmed steering message again must find its first job,
  // also when the setting changed or cannot be read now.
  const defaultMode = async (context, id, text) =>
    unconfirmed(context, id, String(text).trim()) ? "steer" : await preferred(context);

  // Sends the first queued message of a job whose turn ended.
  async function advance(context, id) {
    const { user: { email }, scope } = context;
    const [item] = queueOf(email, scope, id);
    if (!item || item.failed) return;
    try {
      const job = await read(context, id);
      if (delivered(job, item)) {
        const own = filesOf(email, scope, { jobs: [id] }, [item.text]);
        if (own.length) await files.share(own, keyOf(scope, id));
        return await setQueue(email, scope, id, without(item));
      }
      if (step(item.mode ?? "queue", job.status, archived(email, scope, id)) === "follow_up") {
        return await followUp(context, job, { ...item, recovered: item.mode === "steer" });
      }
    } catch (error) {
      const code = error.code ?? "unavailable";
      if (allows("chatRetry", code)) return report(error);
      await setQueue(email, scope, id, replace(item, { failed: code }));
    }
  }

  // Jobs with a queued message that can still be sent without the user. A held turn may continue in another client.
  function pending(email, scope) {
    const { queue = {}, records } = account(email);
    return Object.keys(queue).map(key => key.split("/")).flatMap(([name, id]) => {
      const [{ failed, mode = "queue" }] = queue[keyOf(name, id)];
      if (scope !== undefined && name !== scope || failed) return [];
      const next = step(mode, records["jobs/" + keyOf(name, id)]?.status ?? "waiting", archived(email, name, id));
      return next === "hold" ? [] : [{ scope: name, id, ready: next === "follow_up" }];
    });
  }

  // Called after each fresh list of jobs. One pass per account and project is enough.
  const passing = new Set();
  async function sendReady(context) {
    const name = context.user.email + "\n" + context.scope;
    if (passing.has(name)) return;
    passing.add(name);
    try {
      for (const { id, ready } of pending(context.user.email, context.scope)) {
        if (ready) await inOrder(context, () => advance(context, id));
      }
    } catch (error) { report(error); } finally { passing.delete(name); }
  }

  const shown = (email, scope, id) => queueOf(email, scope, id).map(({ id: name, text, added_at, failed = null }) =>
    withRefs({ id: name, text: words(text), added_at, failed }, refs(email, scope, { jobs: [id] }, text)));

  async function serve(context, { action, id, item: name }, body) {
    const { user: { email }, scope } = context;
    const result = await inOrder(context, async () => {
      if (action === "send") {
        const mode = ask("chatMode", { mode: body.mode,
          preference: body.mode === undefined ? await defaultMode(context, id, body.text) : undefined });
        const problem = mode ? ask("chatMessage", { text: body.text, mode, queued: queueOf(email, scope, id).map(row => row.id) }) : "invalid_request";
        if (problem) throw fail(problem);
        const item = { id: crypto.randomUUID(), text: body.text.trim(), added_at: time() };
        if (mode === "steer") {
          const again = await steerAgain(context, id, item.text);
          if (again) return again;
          const sent = await steer(context, id, item);
          if (sent.result === "queued") await setQueue(email, scope, id, items => [item, ...items]);
          return sent;
        }
        await setQueue(email, scope, id, items => [...items, item]);
        if (pending(email, scope).some(row => row.id === id && row.ready)) return await advance(context, id) ?? { result: "queued", task_id: id };
        return { result: "queued", task_id: id };
      }
      const item = queueOf(email, scope, id).find(row => row.id === name);
      if (!item) throw fail("not_found");
      if (action === "remove") {
        await setQueue(email, scope, id, without(item));
        return { result: "removed", task_id: id };
      }
      return steerSaved(context, id, item);
    });
    return { ...result, chat_queue: shown(email, scope, result.task_id) };
  }

  /** Saves the output of a paused or stopped turn before Core starts it again. */
  async function beforeResume(context, id) {
    const job = await read(context, id);
    if (step("steer", job.status, false) === "resume") await saveTurn(context.user.email, context.scope, job, "stopped");
  }

  // Every pull request of the session, oldest first. When two turns share one, the newer turn knows its status.
  function pullsOf(turns) {
    const pulls = new Map();
    for (const { pr, pr_url, pr_unlinked, pr_title, merge_status, status } of turns) {
      if (!pr && !pr_url) continue;
      const pull = verdict("chatPull", { pr, pr_url, pr_unlinked, merge_status, status }), key = pull.url.toLowerCase();
      if (key) pulls.set(key, { ...pulls.get(key), url: pull.url, ...(pr_title && { title: pr_title }),
        ...(pull.merge_status && { merge_status: pull.merge_status }) });
    }
    return [...pulls.values()];
  }

  // Every job of a session is a turn of it, so a list can show them as one. coding.blasto decides which ones count.
  function groupOf(email, scope, row) {
    const { records, ledger } = account(email);
    const { jobs, title, newest } = sessionTurns(row.jobs.map(id => {
      const key = "jobs/" + keyOf(scope, id), record = records[key];
      return { id, gone: !record || ledger[key]?.missing_since || record.review?.trashed, title: words(record?.title ?? ""), prompt: words(record?.prompt ?? "") };
    }));
    return jobs.length ? { newest, group: { chat_jobs: jobs, chat_title: title } } : {};
  }

  /** Adds to listed jobs which ones form a session. The newest one also gets every pull request of the session. */
  function list(email, scope, jobs) {
    const prefix = "chat/" + scope + "/", found = new Map(), rows = details(email), { records } = account(email);
    for (const name of Object.keys(rows)) {
      if (!name.startsWith(prefix) || rows[name].jobs.length < 2) continue;
      const session = groupOf(email, scope, rows[name]);
      for (const id of session.group?.chat_jobs ?? []) found.set(id, session);
    }
    return jobs.map(job => {
      const { newest, group } = found.get(job.task_id) ?? {};
      const prs = newest === job.task_id ? pullsOf(group.chat_jobs.map(id => records["jobs/" + keyOf(scope, id)])) : [];
      return { ...job, ...group, ...(prs.length && { prs }) };
    });
  }

  /** What the page needs to show the whole session around one job. */
  function view(email, scope, job) {
    const id = job.task_id, rows = details(email), { records } = account(email);
    const { row } = sessionOf(rows, scope, id);
    const index = row.jobs.indexOf(id), earlier = row.jobs.slice(0, index);
    const filesIn = texts => texts.map(text => refs(email, scope, row, text));
    const people = ({ messages, ...turn }) => {
      const attachments = filesIn(messages);
      return { ...turn, messages: messages.map(words), ...(attachments.some(list => list.length) && { attachments }) };
    };
    const messages = messagesOf(row, job).slice(lastTurn(row, id)?.count ?? 0), attachments = filesIn(messages);
    const finished = turn => {
      const key = "jobs/" + keyOf(scope, turn.task_id), data = rows[key]?.data;
      return { ...turn, error: records[key]?.error ?? null, ...(data ?? { trimmed: true }) };
    };
    const { newest, group } = groupOf(email, scope, row);
    const prs = pullsOf(row.jobs.map(name => name === id ? job : records["jobs/" + keyOf(scope, name)] ?? {}));
    return {
      chat_history: row.turns.filter(turn => earlier.includes(turn.task_id) || turn.task_id === id && turn.status !== "finished")
        .map(({ count, version, ...turn }) => people(turn.status === "finished" ? finished(turn) : turn)),
      chat_messages: messages.map(words),
      ...(attachments.some(list => list.length) && { chat_attachments: attachments }),
      chat_queue: shown(email, scope, id),
      chat_next: row.jobs[index + 1] ?? null,
      ...group,
      // The session is archived with its newest turn, so an earlier one shows that too.
      ...(newest && newest !== id && { archived_at: archived(email, scope, newest) }),
      ...(prs.length && { prs }),
    };
  }

  return { serve, list, view, beforeResume, sendReady, pending };
}
