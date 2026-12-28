// Put in when the page is built (see build.ts): the version from the manifest of the plugin, and
// whether this is the preview at a second address beside the page that is in use.
declare const __VERSION__: string;
declare const __PREVIEW__: boolean;
export const VERSION: string = __VERSION__;
export const PREVIEW: boolean = __PREVIEW__;
