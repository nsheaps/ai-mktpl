// The page that the program itself serves on this computer. It needs no package.
import { localLink } from "./local-link.ts";
import { run } from "./page.ts";

run(localLink);
