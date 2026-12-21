# Loading

```html
<p>
  Package tag
</p>
<aside>
  Native element
</aside>
```

# HMR 0 (Restarted)
node_modules/test-package/tags/aside.marko: created with "<!-- use tags -->\n<span>Installed tag</span>\n"

```diff
-<aside>
  Native element
</aside>+<span>
  Installed tag
</span>
```

# HMR 1 (Restarted)
pnpm-lock.yaml: "version: 1.0.0" → "version: 1.1.0"

(no change)

