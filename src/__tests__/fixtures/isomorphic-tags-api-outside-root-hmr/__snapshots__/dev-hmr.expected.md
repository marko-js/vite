# Loading

```html
<p>
  Shared tag
</p>
<aside>
  Native element
</aside>
```

# HMR 0 (Reload)
../../outside-root-tags/aside.marko: created with "<!-- use tags -->\n<span>Custom tag</span>\n"

Transformed:
- client: src/template.client-entry.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-<aside>
  Native element
</aside>+<span>
  Custom tag
</span>
```

# HMR 1 (Reload)
../../outside-root-tags/aside.marko: removed

Transformed:
- client: src/template.client-entry.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-<span>
  Custom tag
</span>+<aside>
  Native element
</aside>
```

