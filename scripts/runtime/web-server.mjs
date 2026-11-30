import { startWeb } from "./web-application.mjs";

// PM2 imports this entry from its fork wrapper. Loading it must start the listener.
startWeb().catch(error => {
  console.error("[web] " + error.message);
  process.exitCode = 1;
});
