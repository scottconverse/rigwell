import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromiumStatus } from "./helpers.ts";

const { pw, reason } = chromiumStatus("composer footer headless acceptance");
(reason ? test.skip : test)("composer footer explains and changes model, reasoning, mode, autonomy and dictation", async () => {
  let browser: any, web: ReturnType<typeof Bun.serve> | undefined;
  try {
    const require = createRequire(join(import.meta.dir, "../../desktop/package.json"));
    const bundle = await Bun.build({
      entrypoints: [join(import.meta.dir, "../../desktop/renderer/test-fixtures/composer-footer.tsx")],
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
    const css = await Bun.file(join(import.meta.dir, "../../desktop/renderer/styles.css")).text();
    web = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/app.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
        return new Response(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`, { headers: { "content-type": "text/html" } });
      },
    });
    browser = await pw.chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 980, height: 620 } });
    page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${web.port}`);

    // Every footer control has a stable accessible name, and the menu chips show their value.
    await page.getByRole("button", { name: "Model: Auto", exact: true }).waitFor();
    const reasoning = page.getByRole("button", { name: "Reasoning High", exact: true });
    expect(await reasoning.getAttribute("title")).toContain("Deepest thinking");
    expect(await page.getByRole("button", { name: "Mode Normal", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Autonomy Medium", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Skills", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Attach files", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Dictate", exact: true }).count()).toBe(1);

    // The whole footer stays on one row at the home composer's 720 px width.
    const bar = await page.locator(".composer .chips").boundingBox();
    expect(bar!.height).toBeLessThan(40);

    // The reasoning menu says what each level does and applies the choice.
    await reasoning.click();
    const reasoningMenu = page.getByRole("menu", { name: "Reasoning" });
    await reasoningMenu.waitFor();
    await page.getByRole("menuitemradio", { name: /^Low A little thinking/ }).click();
    await page.getByRole("button", { name: "Reasoning Low", exact: true }).waitFor();
    expect(await page.getByRole("menu", { name: "Reasoning" }).count()).toBe(0);

    // Autonomy offers Off in the menu and sends the change. On a short window the menu flips above the chip.
    await page.getByRole("button", { name: "Autonomy Medium", exact: true }).click();
    const menuBox = await page.getByRole("menu", { name: "Autonomy" }).boundingBox();
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(620);
    await page.getByRole("menuitemradio", { name: /^Off Ask before every/ }).click();
    await page.getByRole("button", { name: "Autonomy Off", exact: true }).waitFor();

    // Mode hints are visible in the menu, and picking Spec changes the chip.
    await page.getByRole("button", { name: "Mode Normal", exact: true }).click();
    await page.getByText("Research and plan before changing files").waitFor();
    await page.getByRole("menuitemradio", { name: /^Spec Research/ }).click();
    await page.getByRole("button", { name: "Mode Spec", exact: true }).waitFor();

    // Keyboard shortcuts keep working after the footer rewrite (they are handled by the editor).
    await page.getByRole("textbox", { name: "Message" }).click();
    await page.keyboard.press("Control+Alt+KeyR");
    await page.getByRole("button", { name: "Reasoning Medium", exact: true }).waitFor();
    await page.keyboard.press("Control+KeyL");
    await page.getByRole("button", { name: "Autonomy Low", exact: true }).waitFor();
    await page.keyboard.press("Control+Alt+KeyM");
    await page.getByRole("button", { name: "Mode Normal", exact: true }).waitFor();

    // Send stays accessible and the editor still accepts text.
    const send = page.getByRole("button", { name: "Send", exact: true });
    expect(await send.isDisabled()).toBe(true);
    await page.getByRole("textbox", { name: "Message" }).fill("hello footer");
    expect(await send.isEnabled()).toBe(true);
    await send.click();
    expect(await page.locator("#sent").textContent()).toBe("hello footer");

    // A long model name ellipsizes inside the same row instead of wrapping the footer.
    await page.goto(`http://127.0.0.1:${web.port}/?model=fake-long`);
    await page.getByRole("button", { name: "Model: Fake Long Model Name 1234 local", exact: true }).waitFor();
    const longBar = await page.locator(".composer .chips").boundingBox();
    expect(longBar!.height).toBeLessThan(40);
    const value = page.locator(".model-chip .chip-value");
    expect(await value.evaluate((el: HTMLElement) => el.scrollWidth > el.clientWidth)).toBe(true);
    // The model name gives up the width; the reasoning value must stay readable.
    const reasoningValue = page.getByRole("button", { name: "Reasoning High", exact: true }).locator(".chip-value");
    expect(await reasoningValue.evaluate((el: HTMLElement) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

    // A narrow composer drops the chip labels and keeps every control, and Send, inside the box. The model group
    // once shrank to zero here and painted over its neighbour, which also pushed Send out of the composer.
    await page.addStyleTag({ content: ".home-inner { width: 420px; max-width: none; }" });
    await page.waitForTimeout(100);
    expect(await page.locator(".composer .chip-label").first().evaluate((el: HTMLElement) => getComputedStyle(el).display)).toBe("none");
    const narrow = await page.evaluate(() => {
      const box = (el: Element) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
      const composer = box(document.querySelector(".composer")!);
      const controls = [...document.querySelectorAll(".composer .chips .chip, .composer .chips .send")].map(box);
      return { composer, controls, model: box(document.querySelector(".model-chip")!) };
    });
    expect(narrow.model.w).toBeGreaterThan(50);
    expect(narrow.controls.every((c: { l: number; r: number }) => c.l >= narrow.composer.l && c.r <= narrow.composer.r)).toBe(true);
    for (let i = 0; i < narrow.controls.length; i++) for (let j = i + 1; j < narrow.controls.length; j++) {
      const a = narrow.controls[i], b = narrow.controls[j];
      const overlapX = Math.min(a.r, b.r) - Math.max(a.l, b.l);
      const overlapY = Math.min(a.b, b.b) - Math.max(a.t, b.t);
      expect(overlapX > 1 && overlapY > 1).toBe(false);
    }

    // Opening the picker asks for a fresh model list, and a disabled entry explains why it cannot be picked.
    await page.goto(`http://127.0.0.1:${web.port}/?state=unavailable`);
    await page.getByRole("button", { name: "Model: Auto", exact: true }).click();
    const broken = page.getByRole("option", { name: /Fake Broken/ });
    await broken.waitFor();
    expect(await broken.isDisabled()).toBe(true);
    expect(await broken.getAttribute("title")).toBe("command is missing");
    expect(await broken.textContent()).toContain("(unavailable)");
    expect(await page.locator("#opened").textContent()).toBe("1");
  } finally {
    await browser?.close();
    web?.stop(true);
  }
}, 30_000);
