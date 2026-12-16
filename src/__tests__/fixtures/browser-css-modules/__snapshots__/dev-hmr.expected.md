# Loading

```html
<div
  class="_tip_19tgz_1"
>
  App
</div>
<div
  class="_tip_19tgz_1"
>
  Linked package
</div>
```

# HMR 0 (No Reload)
src/linked.marko: "color: red" → "color: tan"

(no change)

# HMR 1 (Reload)
src/marko.json: created with "{}"

(no change)

# HMR 2 (Reload)
src/index.js: "\"linked\"" → "\"./linked.marko\""

```diff
-  class="_tip_19tgz_1"
+  class="_tip_eozpf_1"

```

# HMR 3 (Reload)
src/linked.marko: "color: tan" → "color: blue"

```diff
-  class="_tip_eozpf_1"
+  class="_tip_4pup2_1"

```

# HMR 4 (Reload)
src/index.js: "\"./linked.marko\"" → "\"linked\""

(no change)

# HMR 5 (Reload)
src/linked.marko: "color: blue" → "color: green"

```diff
-  class="_tip_4pup2_1"
+  class="_tip_1rjyv_1"

```

# HMR 6 (Reload)
src/marko.json: "{}" → "{ }"

```diff
-  class="_tip_1rjyv_1"
+  class="_tip_19tgz_1"

```

