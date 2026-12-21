# Loading

```html
<div>
  Color: rgb(0, 0, 0)
</div>
```

# HMR 0 (Reload)
src/template.style.css: created with "div { color: blue }\n"

Transformed:
- client: src/template.client-entry.marko
- client: src/template.style.css
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-  Color: rgb(0, 0, 0)
+  Color: rgb(0, 0, 255)

```

# HMR 1 (Reload)
src/template.style.css: removed

Transformed:
- client: src/template.client-entry.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-  Color: rgb(0, 0, 255)
+  Color: rgb(0, 0, 0)

```

