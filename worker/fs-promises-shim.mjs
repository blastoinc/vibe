import shim from "./fs-shim.mjs";
export async function readFile(p, opts) { return shim.readFileSync(p, opts); }
export default { readFile };
