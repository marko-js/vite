// Stands in for a Marko translator from before patches, as far as the plugin's
// check reads one: its `html` runtime entry is `html`, not `html/patch`.
exports.getRuntimeEntryFiles = (output) => [`@marko/runtime-tags/${output}`];
