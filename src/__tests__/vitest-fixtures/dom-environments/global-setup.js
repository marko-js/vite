import assert from "node:assert/strict";

export default async function setup(project) {
  const { default: Counter } = await project.import("/counter.marko");
  assert.match(String(await Counter.render({})), /<button>/);
}
