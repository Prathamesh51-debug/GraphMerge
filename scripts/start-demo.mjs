import { setupRelate } from "./setup-relate.mjs";

try {
  if (!process.argv[3] && !process.env.RELATE_BIN) process.env.RELATE_BIN = await setupRelate();
  await import("../src/server.mjs");
} catch (error) {
  console.error(error.message);
  if (!process.env.RELATE_BIN && !process.argv[3]) {
    console.error("Retry with access to GitHub releases, or set RELATE_BIN to your installed Relate executable.");
  }
  process.exitCode = 1;
}
