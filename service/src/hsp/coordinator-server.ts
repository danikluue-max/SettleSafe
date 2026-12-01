/** Runnable entry for the local Coordinator stub: `npm run coordinator`. */
import { main } from './coordinator.js';

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
