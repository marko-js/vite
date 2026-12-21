# Loading

```html
<aside>
  Native aside
</aside>
<span>
  Greeting from index
</span>
```

# HMR 0 (Reload)
src/marko.json: created with "{ \"<aside>\": { \"template\": \"./asides/fancy.marko\" } }\n"

Transformed:
- client: src/template.client-entry.marko
- ssr: src/asides/fancy.marko
- ssr: src/tags/greeting/index.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-<aside>
  Native aside
</aside>
+<p>
  Fancy aside
</p>

```

# HMR 1 (Reload)
src/marko.json: "fancy" → "plain"

Transformed:
- client: src/template.client-entry.marko
- ssr: src/asides/fancy.marko
- ssr: src/asides/plain.marko
- ssr: src/tags/greeting/index.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-  Fancy aside
+  Plain aside

```

# HMR 2 (Reload)
src/marko.json: removed

Transformed:
- client: src/template.client-entry.marko
- ssr: src/asides/fancy.marko
- ssr: src/asides/plain.marko
- ssr: src/tags/greeting/index.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-<p>
  Plain aside
</p>
+<aside>
  Native aside
</aside>

```

# HMR 3 (Reload)
src/tags/greeting/marko-tag.json: created with "{ \"template\": \"./alt.marko\" }\n"

Transformed:
- client: src/template.client-entry.marko
- ssr: src/asides/fancy.marko
- ssr: src/asides/plain.marko
- ssr: src/tags/greeting/alt.marko
- ssr: src/tags/greeting/index.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-  Greeting from index
+  Greeting from alt

```

# HMR 4 (Reload)
src/tags/greeting/marko-tag.json: "alt" → "other"

Transformed:
- client: src/template.client-entry.marko
- ssr: src/asides/fancy.marko
- ssr: src/asides/plain.marko
- ssr: src/tags/greeting/alt.marko
- ssr: src/tags/greeting/index.marko
- ssr: src/tags/greeting/other.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-  Greeting from alt
+  Greeting from other

```

# HMR 5 (Reload)
src/tags/greeting/marko-tag.json: removed

Transformed:
- client: src/template.client-entry.marko
- ssr: src/asides/fancy.marko
- ssr: src/asides/plain.marko
- ssr: src/tags/greeting/alt.marko
- ssr: src/tags/greeting/index.marko
- ssr: src/tags/greeting/other.marko
- ssr: src/tags/layout.marko
- ssr: src/template.marko
- ssr: src/template.server-entry.marko

```diff
-  Greeting from other
+  Greeting from index

```

