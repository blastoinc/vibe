// Pure functions over plain JSON project trees. Each edit returns a new tree.
// A project is { id, name, subprojects, assets, references }. Project IDs and
// asset IDs are each unique across the tree. references lists the IDs of assets
// stored on other projects in the same tree.
import { checkId, exact, requireThat } from "./context.mjs";

const assetTypes = ["image", "audio", "video", "file"];
const invalidProject = "Use projects with only an id, name, subprojects, assets and references, and unique IDs.";
const invalidAsset = "Use assets with only an id, name, type, mime, size, path and optional metadata, and unique IDs.";
const invalidReference = "Reference an existing asset once, from a project that does not store it.";
const unknownProject = "Use a project ID from this tree.";
const unknownAsset = "Use an asset ID from this project.";

export const matches = (value, pattern) => typeof value === "string" && pattern.test(value);
const checkName = name => requireThat(matches(name, /^(?=.*\S)\P{Cc}{1,100}$/u), "Use a name of up to 100 characters.");

function checkAsset(asset) {
  const { metadata = {}, ...fields } = asset ?? {};
  exact(fields, ["id", "name", "type", "mime", "size", "path"], invalidAsset);
  const { id, name, type, mime, size, path } = fields;
  checkId(id);
  checkName(name);
  requireThat(assetTypes.includes(type), "Use a listed asset type.");
  requireThat(matches(mime, /^[a-z0-9][a-z0-9.+-]{0,62}\/[a-z0-9][a-z0-9.+-]{0,62}$/), "Use a lowercase MIME type.");
  requireThat(Number.isSafeInteger(size) && size >= 0, "Use a whole number of bytes.");
  requireThat(matches(path, /^(?![a-z]:)[^\\\p{Cc}]{1,255}$/iu) &&
    path.split("/").every(part => !["", ".", ".."].includes(part)), "Use a relative path inside the project.");
  requireThat(metadata && [Object.prototype, null].includes(Object.getPrototypeOf(metadata)) &&
    Object.values(metadata).every(value => typeof value === "string") &&
    JSON.stringify(metadata).length <= 2048, "Use metadata with string values, up to 2048 characters of JSON.");
}

export const flatten = project => [project, ...project.subprojects.flatMap(flatten)];

function checkTree(root) {
  const projectIds = new Set();
  const assetIds = new Set();
  function visit(project) {
    exact(project, ["id", "name", "subprojects", "assets", "references"], invalidProject);
    const { id, name, subprojects, assets, references } = project;
    checkId(id);
    checkName(name);
    // A cycle repeats an ID, so this also stops the walk.
    requireThat(!projectIds.has(id) && [subprojects, assets, references].every(Array.isArray), invalidProject);
    projectIds.add(id);
    for (const asset of assets) {
      checkAsset(asset);
      requireThat(!assetIds.has(asset.id), invalidAsset);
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
