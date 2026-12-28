// Started by the hub. Finds its packages, then runs the link. It never fetches anything.
import { CANT_START, usePackages } from "./packages";

// One line, which the hub passes on. Before anything else loads a package: Bun would fetch it.
const why = await usePackages();
if (why !== undefined) {
  console.error(why);
  process.exit(CANT_START);
}
// For whoever wants to know that before a new version is switched on. Nothing is started.
if (process.argv.includes("--check")) process.exit(0);

try {
  const { run } = await import("./run");
  run();
} catch (error) {
  console.error("agent-comms link: could not start.", error);
  process.exit(1);
}
