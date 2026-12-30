import { cleanupSyntheticData } from "./helpers";

export default async function globalTeardown(): Promise<void> {
  try {
    const result = await cleanupSyntheticData();
    if (result.ok) {
      console.log(`[e2e teardown] synthetic cleanup ok (${result.status}): ${result.body.trim()}`);
    } else {
      console.warn(
        `[e2e teardown] synthetic cleanup returned ${result.status}: ${result.body.trim()}`
      );
    }
  } catch (err) {
    console.warn(`[e2e teardown] synthetic cleanup skipped: ${String(err)}`);
  }
}
