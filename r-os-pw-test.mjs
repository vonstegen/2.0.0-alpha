// Playwright-based End-to-End test for the Augmentor shortcut controller.
// Uses Playwright's bundled Chromium (which honors --load-extension) to load
// the unpacked extension, navigate to a Wikipedia page, and verify the
// keydown listener fires + the inline panel is created.
import { chromium } from "playwright";
import { setTimeout as wait } from "node:timers/promises";
import path from "node:path";

const EXTENSION_PATH = "/Users/andrewjochl/Developer/Projects/resonant-alpha/browser-first/resonantos-side-panel-extension";

console.log("=== 1. Launch Chromium with the extension loaded ===");
const userDataDir = "/tmp/r-os-pw-profile";
// Use the chromium-1223 build that's already cached
const chromePath = "/Users/andrewjochl/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
console.log("  chromium path:", chromePath);

const context = await chromium.launchPersistentContext(userDataDir, {
  headless: false,
  executablePath: chromePath,
  args: [
    `--disable-extensions-except=${EXTENSION_PATH}`,
    `--load-extension=${EXTENSION_PATH}`,
    "--no-first-run",
    "--no-default-browser-check"
  ],
  viewport: { width: 1280, height: 800 }
});

console.log("=== 2. List service workers / extensions ===");
const sw = context.serviceWorkers();
console.log("  initial service workers:", sw.length);
for (const w of sw) {
  console.log("    ", w.url());
}

console.log("=== 3. Open a Wikipedia page (matches manifest http*/https*) ===");
const page = await context.newPage();
await page.goto("https://en.wikipedia.org/wiki/Keyboard_shortcut");
console.log("  page loaded:", page.url());
await wait(3000); // let content scripts run

console.log("=== 4. Check the content script injected the module ===");
// Switch eval context to the extension's isolated world via CDP.
const client = await context.newCDPSession(page);
await client.send("Runtime.enable");
const { executionContextId } = await client.send("Runtime.executionContextCreated", {}).catch(() => ({}));

// Use Target.attachToTarget to get the isolated world for the content script
const target = await client.send("Target.getTargets");
const targets = target.targetInfos || [];
const pageTarget = targets.find(t => t.type === "page" && t.url.includes("en.wikipedia.org"));
console.log("  found page target:", !!pageTarget);

const runInIsolatedWorld = async (expression) => {
  // Get the isolated world context for the page target.
  const { targetInfos } = await client.send("Target.getTargets");
  const t = targetInfos.find(t => t.type === "page" && t.url.includes("en.wikipedia.org"));
  if (!t) throw new Error("page target not found");
  const { sessionId } = await client.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
  // Runtime evaluation in the isolated world for the target's session
  const result = await client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    contextId: undefined, // use the main world since the page target session is the main world
  }, sessionId);
  return result.result?.value;
};

const moduleInPage = await page.evaluate(() => typeof window.ResonantOSAugmentorShortcutController);
console.log("  typeof in page main world (expected 'undefined'):", moduleInPage);

console.log("=== 5. Check for the inline panel button DOM (works from main world, shared DOM) ===");
const hasButton = await page.evaluate(() => !!document.getElementById("resonantos-inline-button"));
console.log("  inline button before Alt+A:", hasButton);

console.log("=== 6. Dispatch Option+A via real keyboard (macOS US: key=å, code=KeyA) ===");
await page.keyboard.down("Alt");
await page.keyboard.press("a"); // Playwright will use 'a' as the key arg
await page.keyboard.up("Alt");
await wait(800);

const afterPress = await page.evaluate(() => ({
  button: document.getElementById("resonantos-inline-button")?.style.display,
  panel: document.getElementById("resonantos-inline-assistant")?.style.display,
  result: document.querySelector(".ros-inline-result")?.textContent?.slice(0, 200)
}));
console.log("  after Option+A:", JSON.stringify(afterPress, null, 2));

console.log("=== 7. Try dispatching with code=KeyA via CDP Input.dispatchKeyEvent ===");
await client.send("Input.dispatchKeyEvent", {
  type: "keyDown",
  key: "å",
  code: "KeyA",
  modifiers: 2, // Alt
  text: ""
});
await client.send("Input.dispatchKeyEvent", {
  type: "keyUp",
  key: "å",
  code: "KeyA",
  modifiers: 2
});
await wait(800);

const afterCDP = await page.evaluate(() => ({
  button: document.getElementById("resonantos-inline-button")?.style.display,
  panel: document.getElementById("resonantos-inline-assistant")?.style.display,
  result: document.querySelector(".ros-inline-result")?.textContent?.slice(0, 200)
}));
console.log("  after CDP Option+A:", JSON.stringify(afterCDP, null, 2));

console.log("=== 8. Find the content script's isolated world ===");
const { executionContexts } = await client.send("Runtime.executionContextCreated", { context: { id: 0 } }).catch(() => ({ executionContexts: [] }));
// Get all execution contexts by enabling Runtime + listening
const ctxs = [];
client.on("Runtime.executionContextCreated", (params) => {
  ctxs.push(params.context);
});
await client.send("Runtime.enable");
await wait(500);
const isolatedCtxs = ctxs.filter(c => c.auxData?.isDefault === false || c.name?.includes("Extension") || c.auxData?.frameId);
console.log("  total execution contexts:", ctxs.length);
for (const c of ctxs) {
  console.log(`    id=${c.id} name=${c.name} isDefault=${c.auxData?.isDefault} origin=${c.origin?.slice(0, 60)}`);
}

// Try evaluating the module presence in each context
for (const c of ctxs) {
  try {
    const r = await client.send("Runtime.evaluate", {
      expression: "typeof ResonantOSAugmentorShortcutController",
      contextId: c.id,
      returnByValue: true
    });
    if (r.result?.value && r.result.value !== "undefined") {
      console.log(`  ✓ Found module in context ${c.id} (name=${c.name}): ${r.result.value}`);
    }
  } catch (e) {
    // ignore
  }
}

console.log("\n=== Done ===");
await context.close();
