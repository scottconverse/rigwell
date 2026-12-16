import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromiumStatus } from "./helpers.ts";

const { pw, reason } = chromiumStatus("model pull headless acceptance");
(reason ? test.skip : test)("model setup has a pull/update control and refreshes the model list", async () => {
  let browser: any, web: ReturnType<typeof Bun.serve> | undefined;
  try {
    const require = createRequire(join(import.meta.dir, "../../desktop/package.json"));
    const bundle = await Bun.build({
      entrypoints: [join(import.meta.dir, "../../desktop/renderer/test-fixtures/model-pull.tsx")],
      target: "browser",
      plugins: [{
        name: "desktop-react",
        setup(b) {
          b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, (args) => ({ path: require.resolve(args.path) }));
        },
      }],
    });
    expect(bundle.success).toBe(true);
    const js = await bundle.outputs[0]!.text();
    web = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/app.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
        return new Response('<div id="root"></div><script type="module" src="/app.js"></script>', { headers: { "content-type": "text/html" } });
      },
    });
    browser = await pw.chromium.launch({ headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${web.port}`);
    await page.getByText("fake-model:old-cloud").waitFor();
    const serverCard = page.locator("article.msk-server");
    expect(await serverCard.getByRole("button", { name: "Use this one", exact: true }).count()).toBe(1);
    expect(await serverCard.getByRole("button", { name: "Update", exact: true }).count()).toBe(1);
    await page.getByLabel("Model name and tag").fill("fake-model:new-cloud");
    await page.getByRole("button", { name: "Pull / update" }).click();
    await page.getByText("fake-model:new-cloud is ready. The model list was refreshed.").waitFor();
    await page.getByText("fake-model:new-cloud", { exact: true }).waitFor();
    expect(await page.getByLabel("Model name and tag").isEnabled()).toBe(true);
    expect(await page.getByLabel("Model name and tag").inputValue()).toBe("");
  } finally {
    await browser?.close();
    web?.stop(true);
  }
}, 20_000);
