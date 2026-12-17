import { chromium, errors } from "playwright";
import * as fs from "fs";

interface ImageData {
  images: string[];
}

const PEXELS_FEATURED_UPLOADS_URL_ENV = "PEXELS_FEATURED_UPLOADS_URL";

function getPexelsFeaturedUploadsUrl(): string {
  const pexelsUrl = process.env[PEXELS_FEATURED_UPLOADS_URL_ENV]?.trim();

  if (!pexelsUrl) {
    throw new Error(
      `${PEXELS_FEATURED_UPLOADS_URL_ENV} environment variable is required`,
    );
  }

  return pexelsUrl;
}

async function getImageLinksPlaywright(url: string): Promise<string[]> {
  let browser = null;
  let context = null;
  let page = null;

  // Set environment variable to use system Chromium in Lambda
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/ms-playwright/chromium-*/chrome-linux/chrome';

  try {
    console.log("Environment:", {
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      NODE_ENV: process.env.NODE_ENV,
    });

    console.log("Launching browser...");
    const launchStart = Date.now();
    browser = await chromium.launch({
      headless: true,
      timeout: 8000,
      args: [
        "--disable-gpu",
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-software-rasterizer",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--metrics-recording-only",
        "--mute-audio",
        "--no-first-run",
        "--safebrowsing-disable-auto-update",
        "--disable-component-update",
        "--disable-default-apps",
        "--no-zygote",
        "--disable-accelerated-2d-canvas",
        "--disable-webgl",
      ],
    });
    const launchDuration = Date.now() - launchStart;
    console.log(`Browser launched successfully in ${launchDuration}ms`);

    if (!browser.isConnected()) {
      throw new Error("Browser disconnected after launch");
    }

    console.log("Creating browser context...");
    context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
    });
    console.log("Browser context created successfully");

    console.log("Creating new page...");
    try {
      page = await context.newPage();
      console.log("New page created successfully");
    } catch (pageError) {
      console.error("Failed to create new page");
      console.error(`Browser connected: ${browser.isConnected()}`);
      throw pageError;
    }

    // Leave time for browser cleanup, S3 and CloudFront in the 60s Lambda.
    const deadline = launchStart + 45000;
    const remaining = (limit: number) => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw new Error("Pexels scrape deadline exceeded");
      return Math.min(limit, ms);
    };
    const photos = page.locator(
      'article img[src^="https://images.pexels.com/photos/"]',
    );
    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: remaining(10000),
      });
      if (!response?.ok()) {
        throw new Error(`Pexels navigation failed: HTTP ${response?.status()}`);
      }
      try {
        await photos.first().waitFor({
          state: "attached",
          timeout: remaining(8000),
        });
        break;
      } catch (error) {
        if (attempt === 2 || !(error instanceof errors.TimeoutError)) {
          throw error;
        }
        console.warn("Empty Pexels collection; retrying navigation once");
      }
    }

    const more = page.getByRole("button", { name: /load more/i }).first();
    for (let click = 0; click < 5; click++) {
      const count = await photos.count();
      try {
        await more.waitFor({ state: "visible", timeout: remaining(3000) });
      } catch (error) {
        if (error instanceof errors.TimeoutError) break;
        throw error;
      }
      await more.click({ timeout: remaining(4000) });
      await photos.nth(count).waitFor({
        state: "attached",
        timeout: remaining(6000),
      });
    }

    return await photos.evaluateAll((images) => [
      ...new Set(images.map((img) => img.getAttribute("src")!.split("?")[0])),
    ]);
  } catch (error) {
    console.error(`An error occurred: ${error}`);
    if (error instanceof Error) {
      console.error(`Error stack: ${error.stack}`);
    }
    throw error;
  } finally {
    console.log("Cleaning up resources...");
    try {
      if (page) {
        await page.close();
        console.log("Page closed");
      }
      if (context) {
        await context.close();
        console.log("Context closed");
      }
      if (browser) {
        await browser.close();
        console.log("Browser closed");
      }
    } catch (cleanupError) {
      console.error(`Error during cleanup: ${cleanupError}`);
    }
  }
}

function saveLinksToJson(links: string[], filename: string): void {
  try {
    const data: ImageData = {
      images: links,
    };

    fs.writeFileSync(filename, JSON.stringify(data, null, 4));
    console.log(`Image links saved to ${filename}`);
  } catch (error) {
    console.error(`Error saving links to JSON: ${error}`);
  }
}

async function main(): Promise<void> {
  const pexelsUrl = getPexelsFeaturedUploadsUrl();
  const links = await getImageLinksPlaywright(pexelsUrl);

  if (links && links.length > 0) {
    console.log("\nFound the following image links:");
    console.log(JSON.stringify(links, null, 4));
    console.log(`\nTotal image links found: ${links.length}`);

    if (process.argv.length > 2) {
      const outputFilename = process.argv[2];
      saveLinksToJson(links, outputFilename);
    }
  } else {
    console.log("\nNo image links were found.");
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

export { getImageLinksPlaywright, getPexelsFeaturedUploadsUrl, saveLinksToJson };
