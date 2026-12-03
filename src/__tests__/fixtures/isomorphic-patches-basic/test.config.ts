import type { Options } from "../../..";

// Needs a Marko with patch support, which vite's marko dependency predates: until
// a release bumps it, this fails with the error `isomorphic-patches-unsupported-runtime` expects.
export const ssr = true;
export const options: Options = { patches: true };
export const steps = [
  () => {
    browser.window.document.querySelector<HTMLElement>("#clickable")!.click();
  },
  async () => {
    await applyPatch("/!");
  },
  () => {
    browser.window.document.querySelector<HTMLElement>("#clickable")!.click();
  },
  // Another site's `<script src>` gets no patch; a request with neither header
  // (a static build's crawl) gets the patch holding nothing.
  async () => {
    const script = await browser.window.fetch("/!", {
      headers: { "sec-fetch-dest": "script" },
    });
    if (script.status !== 404) {
      throw new Error(`A \`<script src>\` got a ${script.status}.`);
    }
    const crawl = await browser.window.fetch("/!");
    if (!/javascript/.test(crawl.headers.get("content-type")!)) {
      throw new Error(`A request with neither header got a ${crawl.status}.`);
    }
  },
];

// Requests the page's patch as a navigation does and applies it. The document
// and the patch's first line name the server's build: a dev server's id, or
// the browser build's hash, which replaced the placeholder (`marko!pb`) the
// server chunk was written with.
async function applyPatch(url: string) {
  const { window } = browser;
  const [headers, apply] = (window as any).requestPatch(
    new window.AbortController().signal,
  );
  const build = headers["x-marko-patch"].split(";")[0];
  if (!/^[\w-]{8}$/.test(build)) {
    throw new Error(`The document names the build ${JSON.stringify(build)}.`);
  }
  const res = await window.fetch(url, { headers });
  const [line] = (await res.clone().text()).split("\n", 1);
  if (line !== build) {
    throw new Error(`The patch names the build ${JSON.stringify(line)}.`);
  }
  await new Promise((resolve, reject) =>
    apply(
      res,
      () => {},
      () => {},
      resolve,
      () => reject(new Error("The patch did not apply.")),
    ),
  );
}
