// Starts a project from a plain description: a home for it on GitHub and a project in Blasto Core that uses it.
// Each finished step is saved, so a repeated request continues instead of making a second copy.
import { ask, holds, plain, verdict } from "../blasto/facts.mjs";

const tries = 5;
// The rules know plain letters only. Everything else becomes a hyphen there.
const slugOf = title => plain("projectSlug", title.normalize("NFKD").replace(/\p{M}/gu, ""));
const nameOf = full => String(full).split("/")[1]?.toLowerCase() ?? "";
const near = (slug, names) => names.filter(name => name.startsWith(slug)).slice(0, 250);
const freeName = (slug, names) => ask("freeName", { slug, taken: near(slug, names) });

/** call reads and writes Core, load and save keep the open start of one account, fail names an error. */
export function createStart({ call, load, save, fail }) {
  const running = new Map();

  async function begin({ user, token, scope, surface }, body, fallback) {
    const { email } = user;
    const previous = load(email);
    let step = previous?.attempt === body.attempt ? previous : { attempt: body.attempt };
    const keep = async change => {
      step = { ...step, ...change };
      await save(email, step);
    };
    const core = (path, options) => call(token, path, { surface, ...options });
    const account = body.account_id ? { account_id: body.account_id } : {};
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
    const query = new URLSearchParams({ project: scope, q: slug, ...account });
    for (let turn = 0; !step.repo; turn++) {
      const listed = (await core("github/repos?" + query)).map(row => row.full_name);
      // A lost answer can mean that GitHub made it. The name was free a moment ago, so this one is ours.
      const made = step.trying && listed.find(full => nameOf(full) === step.trying);
      if (made) {
        await keep({ repo: made, created: true, trying: undefined });
        break;
      }
      const name = freeName(slug, [...listed.map(nameOf), ...(step.taken ?? [])]);
      if (!name || turn === tries) throw fail("name_taken");
      const given = approval("repo");
      await keep({ trying: name, at: "repo" });
      try {
        const made = await core("github/repos?project=" + encodeURIComponent(scope), { method: "POST", body: {
          ...verdict("githubRepoCreate", { private: body.private }), name, description: step.title, project: scope, ...account, ...given,
          ...(body.org && { org: body.org }) } });
        await keep({ repo: made.full_name, created: true, trying: undefined });
      } catch (error) {
        const outcome = plain("startFailure", error.code ?? "");
        if (outcome === "lost") throw error;
        await keep({ trying: undefined, ...(outcome === "taken" && { taken: [...(step.taken ?? []), name] }) });
        if (outcome === "stop") throw error;
      }
    }

    const ids = projects.map(row => row.id.toLowerCase());
    for (let turn = 0; ; turn++) {
      const mine = projects.find(row => row.id === step.project && row.primary_repo === step.repo);
      if (mine) break;
      const id = freeName(slug, ids);
      if (!id || turn === tries) throw fail("conflict");
      const given = approval("project");
      await keep({ project: id, at: "project" });
      try {
        await core("projects", { method: "POST", body: { id, name: step.title, repos: [step.repo], primary_repo: step.repo, ...given } });
        break;
      } catch (error) {
        if (plain("startFailure", error.code ?? "") !== "taken") throw error;
        ids.push(id);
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
