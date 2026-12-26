// Pure functions over plain JSON project trees. Each edit returns a new tree.
// A project is { id, name, subprojects, assets, references }. Project IDs and
// asset IDs are each unique across the tree. references lists the IDs of assets
// stored on other projects in the same tree. blasto/projects.blasto owns the field rules.
import { ask } from "../blasto/facts.mjs";
import { invoke } from "../blasto/blasto-runtime.mjs";
import { requireThat } from "./context.mjs";

// Active-project capacity lives in blasto/projects.blasto. A limit of 0 is unlimited.
export function activeProjectLimit(maxProjects, active) {
  return JSON.parse(invoke("activeProjectLimit", JSON.stringify({
    max_projects: Number(maxProjects) || 0, active: Number(active) || 0,
  })));
}

const invalidReference = "Reference an existing asset once, from a project that does not store it.";
const unknownProject = "Use a project ID from this tree.";
const unknownAsset = "Use an asset ID from this project.";

// Throws the first problem a rule reports.
export function accept(op, evidence) {
  const problem = ask(op, evidence);
  requireThat(!problem, problem);
}

function checkAsset(asset, seen) {
  const { metadata = {}, ...fields } = asset ?? {};
  const plain = metadata && [Object.prototype, null].includes(Object.getPrototypeOf(metadata));
  accept("assetProblem", { asset: fields, seen: seen.has(fields.id), metadata: {
    strings: !!plain && Object.values(metadata).every(value => typeof value === "string"),
    length: plain ? JSON.stringify(metadata).length : 0,
  } });
}

// Lists cross the bridge by length only. Each entry is checked on its own.
const outline = value => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, Array.isArray(item) ? [] : item])) : value;

export const flatten = project => [project, ...project.subprojects.flatMap(flatten)];

function checkTree(root) {
  const projectIds = new Set();
  const assetIds = new Set();
  function visit(project) {
    // A cycle repeats an ID, so this also stops the walk.
    accept("projectProblem", { project: outline(project), seen: projectIds.has(project?.id) });
    const { id, subprojects, assets } = project;
    projectIds.add(id);
    for (const asset of assets) {
      checkAsset(asset, assetIds);
      assetIds.add(asset.id);
    }
    for (const child of subprojects) visit(child);
  }
  visit(root);
  for (const { assets, references } of flatten(root)) {
    requireThat(new Set(references).size === references.length &&
      [...references].every(id => assetIds.has(id) && !assets.some(asset => asset.id === id)), invalidReference);
  }
  return root;
}

function edit(root, id, change) {
  findProject(root, id);
  const visit = project => project.id === id
    ? { ...project, ...change(project) }
    : { ...project, subprojects: project.subprojects.map(visit) };
  return visit(root);
}

// Removing stored assets also drops every reference to them.
function dropReferences(root) {
  const stored = new Set(flatten(root).flatMap(project => project.assets.map(asset => asset.id)));
  const visit = project => ({
    ...project,
    subprojects: project.subprojects.map(visit),
    references: project.references.filter(id => stored.has(id)),
  });
  return visit(root);
}

export function findProject(root, id) {
  const project = flatten(checkTree(root)).find(row => row.id === id);
  requireThat(project, unknownProject);
  return project;
}

export function listSubprojects(root, parentId) {
  return [...findProject(root, parentId).subprojects];
}

export function addSubproject(root, parentId, subproject) {
  return checkTree(edit(root, parentId, ({ subprojects }) => ({ subprojects: [...subprojects, subproject] })));
}

// Removes the whole subtree and its assets. The root cannot be removed.
export function removeSubproject(root, id) {
  const parent = flatten(checkTree(root)).find(row => row.subprojects.some(child => child.id === id));
  requireThat(parent, unknownProject);
  return dropReferences(edit(root, parent.id, ({ subprojects }) =>
    ({ subprojects: subprojects.filter(child => child.id !== id) })));
}

// Stored assets first, then referenced ones.
export function listAssets(root, projectId) {
  const { assets, references } = findProject(root, projectId);
  const all = flatten(root).flatMap(project => project.assets);
  return [...assets, ...references.map(id => all.find(asset => asset.id === id))];
}

export function addAsset(root, projectId, asset) {
  return checkTree(edit(root, projectId, ({ assets }) => ({ assets: [...assets, asset] })));
}

export function removeAsset(root, projectId, assetId) {
  return dropReferences(edit(root, projectId, ({ assets }) => {
    requireThat(assets.some(asset => asset.id === assetId), unknownAsset);
    return { assets: assets.filter(asset => asset.id !== assetId) };
  }));
}

export function attachAsset(root, projectId, assetId) {
  return checkTree(edit(root, projectId, ({ references }) => ({ references: [...references, assetId] })));
}

export function detachAsset(root, projectId, assetId) {
  return edit(root, projectId, ({ references }) => {
    requireThat(references.includes(assetId), unknownAsset);
    return { references: references.filter(id => id !== assetId) };
  });
}
