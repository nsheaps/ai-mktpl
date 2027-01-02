/** Which kinds of addresses are in a description, such as "host srflx": these four words only,
 *  because it comes from the other side and this goes into the log and the debug window. Without
 *  "srflx" only the own network can reach it. */
export const kinds = (sdp = "") =>
  [...new Set([...sdp.matchAll(/ typ (host|srflx|prflx|relay)\b/g)].map(([, kind]) => kind))]
    .sort()
    .join(" ");
