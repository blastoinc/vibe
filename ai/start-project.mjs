// Starts a project from a plain description: a home for it on GitHub and a project in Blasto Core that uses it.
// Each finished step is saved, so a repeated request continues instead of making a second copy.
import { ask, catalog, holds, plain, verdict } from "../blasto/facts.mjs";

// The rules know plain letters only. Everything else becomes a hyphen there.
const slugOf = title => plain("projectSlug", title.normalize("NFKD").replace(/\p{M}/gu, ""));
const nameOf = full => String(full).split("/")[1]?.toLowerCase() ?? "";
/** The starts of one account after a step, newest last. */
const withStart = (starts = [], step) => [...starts.filter(row => row.attempt !== step.attempt), step].slice(-catalog("startsKept"));

/** call reads and writes Core, load answers with the starts of one account, save changes them, fail names an error. */
export function createStart({ call, load, save, fail }) {
  const running = new Map();

  async function begin({ user, token, scope, account, surface }, body, fallback) {
    const { email } = user;
    const own = row => row.attempt === body.attempt;
    let step = load(email)?.find(own) ?? { attempt: body.attempt };
    const keep = async change => {
      step = { ...step, ...change };
      await save(email, starts => withStart(starts, step));
    };
    const core = (path, options) => call(token, path, { surface, ...options });
    // An approval belongs to the step that asked for it.
    const approval = at => body.approval_id && step.at === at ? { approval_id: body.approval_id } : {};
    if (step.done) return step.done;
    // A new name counts until the project has its home. After that, both keep the same one.
    if (!step.repo) {
      const title = ask("projectTitle", { idea: body.idea, name: body.name, fallback });
      if (title !== step.title) await keep({ title, trying: undefined, taken: [] });
    }

    const { projects } = await core("projects?project=" + encodeURIComponent(scope));
    const slug = slugOf(step.title);

    if (body.repo) {
      if (!holds("repositoryName", { value: body.repo })) throw fail("invalid_request");
      if (step.repo !== body.repo) await keep({ repo: body.repo, created: false });
    }
    const query = new URLSearchParams({ project: scope, q: slug, account_id: account });
    const ids = projects.map(row => row.id.toLowerCase());
    // The rules decide each step. This loop only does what they say and saves what came of it.
    for (let tries = 0; ; ) {
      const listed = step.repo ? ids : (await core("github/repos?" + query)).map(row => row.full_name);
      const near = names => names.filter(name => name.startsWith(slug)).slice(0, 250);
      const next = verdict("startStep", { slug, tries, repo: step.repo, trying: step.trying, taken: step.repo ? [] : near(step.taken ?? []),
        listed: near(step.repo ? listed : listed.map(nameOf)), others: (load(email) ?? []).filter(row => !own(row) && row.repo).map(row => nameOf(row.repo)),
        home: projects.find(row => row.id === step.project)?.primary_repo });
      if (next.do === "finish") break;
      if (next.do === "refuse") throw fail(next.code);
      if (next.do === "adopt") {
        await keep({ repo: listed.find(full => nameOf(full) === next.name), created: true, trying: undefined });
        tries = 0;
        continue;
      }
      tries++;
      const given = approval(next.do);
      await keep({ at: next.do, ...(next.do === "project" ? { project: next.name } : { trying: next.name }) });
      try {
        if (next.do === "project") {
          await core("projects", { method: "POST", body: { id: next.name, name: step.title, repos: [step.repo], primary_repo: step.repo, ...given } });
          break;
        }
        const made = await core("github/repos?project=" + encodeURIComponent(scope), { method: "POST", body: {
          ...verdict("githubRepoCreate", { private: body.private }), name: next.name, description: step.title, project: scope, account_id: account, ...given,
          ...(body.org && { org: body.org }) } });
        await keep({ repo: made.full_name, created: true, trying: undefined });
        tries = 0;
      } catch (error) {
        const outcome = plain("startFailure", error.code ?? "");
        if (outcome === "taken" && next.do === "project") ids.push(next.name);
        else if (outcome !== "lost" && next.do === "repository") {
          await keep({ trying: undefined, ...(outcome === "taken" && { taken: [...(step.taken ?? []), next.name] }) });
        }
        if (outcome !== "taken") throw error;
      }
    }
    const done = { project: step.project, name: step.title, repo: step.repo, created: step.created };
    await keep({ done });
    return done;
  }

  /** Two requests for the same start share one run. */
  return (context, body, fallback) => {
    const key = context.user.email + "\n" + body.attempt;
    if (!running.has(key)) running.set(key, begin(context, body, fallback).finally(() => running.delete(key)));
    return running.get(key);
  };
}
