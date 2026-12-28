// What the published page runs.

import { createLink, tabPageId } from "../../link/browser/index.ts";
import { begin } from "./begin.ts";
import { randomId } from "./frames.ts";
import { startValues } from "./handover.ts";
import { KEY } from "./storage.ts";

const values = startValues();
// Without storage the page is a new one after each reload; the call works all the same.
const page = await tabPageId(KEY + "page").catch(() => randomId("pg"));
begin(createLink({ page }), values);
