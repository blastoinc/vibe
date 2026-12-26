// Runtime bridge for Blasto workspace project archive policy. Policy lives in workspaces.blasto.
import { invoke } from "./blasto-runtime.mjs";

const text = value => typeof value === "string" ? value : "";

function facts({ role, method, section, archived, includeArchived } = {}) {
  return {
    role: text(role),
    method: text(method),
    section: text(section),
    archived: archived === true,
    includeArchived: includeArchived === true,
  };
}

export function projectLifecycle(input) {
  return JSON.parse(invoke("projectLifecycle", JSON.stringify(facts(input))));
}

export function projectListed(archived, includeArchived = false) {
  return invoke("projectListed", JSON.stringify(facts({ archived, includeArchived }))) === "true";
}

export function activeProjectLimit(maxProjects, active) {
  return JSON.parse(invoke("activeProjectLimit", JSON.stringify({
    max_projects: Number(maxProjects) || 0, active: Number(active) || 0,
  })));
}

const batchSize = 500;

// The caller's role in each project, or "", and whether lists show it. No workspace means any workspace of the owner.
export function projectAccess(projects, user, workspace, includeArchived = false) {
  const rows = projects.map(project => ({
    owner: project.owner_user_id === user, here: !workspace || project.workspace_id === workspace,
    share: text(project.shares.find(share => share.user_id === user)?.role),
    archived: !!project.archived_at, includeArchived,
  }));
  const access = [];
  for (let index = 0; index < rows.length; index += batchSize) {
    access.push(...JSON.parse(invoke("projectAccess", JSON.stringify(rows.slice(index, index + batchSize)))));
  }
  return access;
}
