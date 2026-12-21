# Loading

```html
<aside>
  Native element
</aside>
```

# HMR 0 (Reload)
src/tags/aside.marko: created with "<span>Custom tag</span>\n"

```diff
-<aside>
  Native element
</aside>+<span>
  Custom tag
</span>
```

# HMR 1 (Reload)
src/tags/aside.marko: removed

```diff
-<span>
  Custom tag
</span>+<aside>
  Native element
</aside>
```

